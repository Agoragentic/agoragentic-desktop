"use strict";

const crypto = require("node:crypto");

const DEFAULT_GOAL =
  "Look over open work in this workspace, list what is unfinished, and suggest the next safe step.";
const DEFAULT_CADENCE_MS = 30 * 60 * 1000;
const MAX_CADENCE_MS = 24 * 60 * 60 * 1000;
const LEASE_MS = 10 * 60 * 1000;
const MAX_RETRIES = 2;

const clone = (value) => JSON.parse(JSON.stringify(value));
const stamp = (clock) => new Date(clock.now()).toISOString();
const hash = (value) =>
  crypto.createHash("sha256").update(String(value)).digest("hex");
const id = (prefix, seed = crypto.randomUUID()) =>
  `${prefix}_${hash(seed).slice(0, 24)}`;

function ensure(state) {
  if (!state.autopilot || typeof state.autopilot !== "object")
    state.autopilot = {};
  const a = state.autopilot;
  if (typeof a.goal !== "string" || !a.goal.trim()) a.goal = DEFAULT_GOAL;
  if (!Number.isFinite(a.cadenceMs)) a.cadenceMs = DEFAULT_CADENCE_MS;
  if (!Array.isArray(a.receipts)) a.receipts = [];
  if (!Array.isArray(a.events)) a.events = [];
  if (typeof a.running !== "boolean") a.running = false;
  if (typeof a.paused !== "boolean") a.paused = false;
  if (typeof a.everEnabled !== "boolean") a.everEnabled = false;
  return a;
}

function createAutopilot({
  getState,
  updateState,
  steps = {},
  clock = {},
  // Scheduled runs ask first (power saving): { ok } or { ok: false, reason } to skip until the next cadence.
  shouldRun = () => ({ ok: true }),
} = {}) {
  if (typeof getState !== "function" || typeof updateState !== "function")
    throw new TypeError("getState and updateState are required");
  const time = {
    now: clock.now || Date.now,
    setTimeout: clock.setTimeout || setTimeout,
    clearTimeout: clock.clearTimeout || clearTimeout,
  };
  let timer = null;
  let active = null;
  let closed = false;

  function read() {
    return ensure(clone(getState() || {}));
  }
  function transaction(mutator) {
    return updateState((state) => mutator(ensure(state)));
  }
  function event(type, data = {}) {
    return transaction((a) => {
      a.events.unshift({
        id: id("event", `${type}:${time.now()}:${a.events.length}`),
        type,
        at: stamp(time),
        ...data,
      });
      a.events = a.events.slice(0, 100);
      return a.events[0];
    });
  }
  function clearTimer() {
    if (timer !== null) {
      time.clearTimeout(timer);
      timer = null;
    }
  }
  function schedule(delay = 0) {
    clearTimer();
    const a = read();
    if (closed || !a.running) return;
    timer = time.setTimeout(
      () => {
        timer = null;
        void runNow({scheduled:true}).catch(error=>event("error",{message:String(error.message).slice(0,200)}));
      },
      Math.max(0, delay),
    );
    if (typeof timer?.unref === "function") timer.unref();
  }
  function recoverLease(onStartup = false) {
    const a = read();
    if (
      !active &&
      a.lease &&
      (onStartup || Number(a.lease.expiresAt) <= time.now())
    ) {
      transaction((next) => {
        const receipt = next.receipts.find(
          (item) => item.id === next.lease?.receiptId,
        );
        if (receipt && receipt.status === "running") {
          receipt.status = "interrupted";
          receipt.finishedAt = stamp(time);
          receipt.error =
            "Lease expired or its app process ended before completion.";
          for (const step of receipt.steps || [])
            if (step.status === "running") step.status = "interrupted";
        }
        next.lease = null;
        next.current = null;
        return next;
      });
    }
  }
  recoverLease(true);
  if (read().running)
    schedule(Math.max(0, Number(read().nextRunAt || time.now()) - time.now()));

  async function runNow(options = {}) {
    recoverLease();
    if (active)
      return {
        accepted: false,
        reason: "run already active",
        receiptId: active.receiptId,
      };
    const a = read();
    // A direct operator run is an explicit opt-in and remains available while
    // the cadence is stopped.  `running` gates only scheduled work; this keeps
    // a stopped scheduler useful for one-off local verification.
    if (closed || (options.scheduled && !a.running))
      return { accepted: false, reason: "autopilot is stopped" };
    if (options.scheduled) {
      const gate = shouldRun() || { ok: true };
      if (!gate.ok) {
        transaction((next) => { next.lastSkip = { at: stamp(time), reason: gate.reason }; next.nextRunAt = time.now() + next.cadenceMs; return next; });
        schedule(a.cadenceMs);
        return { accepted: false, reason: gate.reason };
      }
    }
    const names =
      Array.isArray(a.steps) && a.steps.length ? a.steps : Object.keys(steps);
    const usable = names.filter((name) => typeof steps[name] === "function");
    if (!usable.length)
      { if(a.running)schedule(a.cadenceMs); return { accepted: false, reason: "no local workflow steps configured" }; }
    const runId = id("run");
    const lease = id("lease", runId);
    const receipt = {
      id: runId,
      receiptKey: crypto.randomUUID(),
      status: "running",
      scheduled: Boolean(options.scheduled),
      goal: options.goal || a.goal,
      startedAt: stamp(time),
      finishedAt: null,
      steps: usable.map((name) => ({ name, status: "pending", attempts: 0 })),
      partial: false,
      error: null,
    };
    transaction((next) => {
      next.lease = {
        id: lease,
        receiptId: runId,
        startedAt: time.now(),
        expiresAt: time.now() + LEASE_MS,
      };
      next.current = runId;
      next.receipts.unshift(receipt);
      next.receipts = next.receipts.slice(0, 100);
      next.nextRunAt = time.now() + next.cadenceMs;
      return next;
    });
    active = { receiptId: runId, controller: new AbortController() };
    const context = {
      goal: receipt.goal,
      scheduled: receipt.scheduled,
      signal: active.controller.signal,
      receiptKey: receipt.receiptKey,
      getState,
      now: () => time.now(),
    };
    try {
      for (const step of receipt.steps) {
        if (active.controller.signal.aborted)
          throw (
            active.controller.signal.reason || new Error("Autopilot stopped.")
          );
        let lastError = null;
        for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt += 1) {
          step.attempts = attempt;
          transaction((next) => {
            const r = next.receipts.find((item) => item.id === runId);
            Object.assign(
              r.steps.find((item) => item.name === step.name),
              { status: "running", attempts: attempt },
            );
            return next;
          });
          try {
            const result = await steps[step.name]({
              ...context,
              step: step.name,
              attempt,
            });
            step.status = "completed";
            step.result = clone(result ?? { ok: true });
            transaction((next) => {
              const r = next.receipts.find((item) => item.id === runId);
              Object.assign(
                r.steps.find((item) => item.name === step.name),
                step,
              );
              return next;
            });
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            // Cancellation is operator intent, not a transient workflow
            // failure. Never retry an aborted step (or run user code again).
            if (active?.controller.signal.aborted) throw error;
            if (attempt <= MAX_RETRIES) continue;
          }
        }
        if (lastError) throw lastError;
      }
      transaction((next) => {
        const r = next.receipts.find((item) => item.id === runId);
        r.status = "completed";
        r.finishedAt = stamp(time);
        r.partial = r.steps.some(
          (s) =>
            s.result?.errors?.length ||
            s.result?.repositories?.some((p) => p.error) ||
            s.result?.grants?.some((g) => g.status === "failed"),
        );
        next.lease = null;
        next.current = null;
        return next;
      });
    } catch (error) {
      transaction((next) => {
        const r = next.receipts.find((item) => item.id === runId);
        r.status = active?.controller.signal.aborted ? "stopped" : "failed";
        r.finishedAt = stamp(time);
        r.partial = r.steps.some((item) => item.status === "completed");
        r.error = String(error?.message || error).slice(0, 400);
        const failed = r.steps.find((s) => s.status === "running");
        if (failed) {
          failed.status = r.status;
          failed.error = r.error;
        }
        next.lease = null;
        next.current = null;
        return next;
      });
    } finally {
      active = null;
      const latest = read();
      if (!closed && latest.running) {
        const delay = latest.pendingWake ? 3000 : latest.cadenceMs;
        transaction(value => { value.pendingWake = false; value.nextRunAt = time.now() + delay; });
        schedule(delay);
      }
    }
    return clone(read().receipts.find((item) => item.id === runId));
  }

  const autopilot = async function autopilot(action, payload = {}) {
    if (action === "snapshot") {
      recoverLease();
      return clone(read());
    }
    if (action === "configure") {
      const goal =
        typeof payload.goal === "string" && payload.goal.trim()
          ? payload.goal.trim().slice(0, 2000)
          : read().goal;
      const cadenceMs = Math.min(
        MAX_CADENCE_MS,
        Math.max(60 * 1000, Number(payload.cadenceMs || read().cadenceMs)),
      );
      const running =
        payload.running === undefined
          ? read().running
          : Boolean(payload.running);
      transaction((a) => {
        a.goal = goal;
        a.cadenceMs = cadenceMs;
        a.running = running;
        a.paused = !running;
        a.steps = Array.isArray(payload.steps)
          ? payload.steps.slice(0, 20)
          : a.steps;
        a.nextRunAt = running ? time.now() : null;
        return a;
      });
      if (running && !closed) schedule(0);
      else clearTimer();
      return clone(read());
    }
    if (action === "runNow")
      return runNow({ allowStopped: payload.allowStopped === true, goal: typeof payload.goal==="string" ? payload.goal.trim().slice(0,1000) : undefined });
    if (action === "stop") {
      clearTimer();
      if (active) active.controller.abort(new Error("Stopped by operator."));
      transaction((a) => {
        a.running = false;
        a.paused = true;
        a.pendingWake = false;
        a.nextRunAt = null;
        return a;
      });
      return clone(read());
    }
    if (action === "start") {
      transaction((a) => {
        a.running = true;
        a.paused = false;
        a.nextRunAt = time.now();
        return a;
      });
      schedule(0);
      return clone(read());
    }
    throw new Error(`Unknown autopilot action: ${String(action)}`);
  };
  autopilot.wake = (reason) => {
    const current = read();
    if (closed || !current.running || current.paused) return;
    const due = time.now() + 3000;
    transaction(value => {
      value.lastWake = {reason:String(reason).slice(0,100),at:stamp(time)};
      if (active) value.pendingWake = true;
      else value.nextRunAt = due;
    });
    if (!active) schedule(3000);
  };
  autopilot.close = async () => {
    closed = true;
    clearTimer();
    active?.controller.abort(new Error("Desktop closed."));
    return clone(read());
  };
  autopilot.enableAfterSetup = async () => {
    closed = false;
    const snapshot = transaction((a) => {
      const first = !a.everEnabled;
      a.enabled = true;
      a.everEnabled = true;
      if (first && !a.paused) {
        a.running = true;
        a.nextRunAt = time.now();
      }
      return a;
    });
    if (snapshot.running)
      schedule(
        Math.max(0, Number(snapshot.nextRunAt || time.now()) - time.now()),
      );
    return clone(read());
  };
  return autopilot;
}

module.exports = { createAutopilot, DEFAULT_GOAL, DEFAULT_CADENCE_MS };
