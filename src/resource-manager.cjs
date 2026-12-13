"use strict";

// Main-process resource policy. This module observes snapshots supplied by the
// main process; it never reads renderer state, changes another process, or
// interrupts work that has already started. Callers must provide model memory
// requirements before applying a fallback recommendation.

const DEFAULT_POLICY = Object.freeze({
  sampleIntervalMs: 5000,
  readTimeoutMs: 1500,
  maxSampleAgeMs: 15000,
  idleAfterMs: 5 * 60 * 1000,
  constrainedRatio: 0.20,
  criticalRatio: 0.10,
  recoverRatio: 0.30,
  recoveryDwellMs: 30000,
  reserveMiB: 1536,
});

function finite(value) {
  if (value === null || value === undefined || value === "") return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function memoryRatios(snapshot) {
  const ratios = [];
  const ramTotal = finite(snapshot?.ramMiB);
  const ramFree = finite(snapshot?.availableRamMiB);
  if (ramTotal !== null && ramTotal > 0 && ramFree !== null && ramFree >= 0 && ramFree <= ramTotal) ratios.push({ kind: "ram", freeMiB: ramFree, totalMiB: ramTotal, ratio: ramFree / ramTotal });
  for (const device of snapshot?.vulkanDevices || []) {
    const total = finite(device?.memoryMiB), free = finite(device?.freeMiB);
    if (total !== null && total > 0 && free !== null && free >= 0 && free <= total) ratios.push({ kind: "gpu", name: device.name || "GPU", freeMiB: free, totalMiB: total, ratio: free / total });
  }
  const gpu = snapshot?.gpuDevice;
  const gpuTotal = finite(gpu?.memoryMiB), gpuFree = finite(gpu?.freeMiB);
  if (gpuTotal !== null && gpuTotal > 0 && gpuFree !== null && gpuFree >= 0 && gpuFree <= gpuTotal && !ratios.some((x) => x.kind === "gpu" && x.name === (gpu.name || "GPU")))
    ratios.push({ kind: "gpu", name: gpu.name || "GPU", freeMiB: gpuFree, totalMiB: gpuTotal, ratio: gpuFree / gpuTotal });
  return ratios;
}

function freshMemoryRatios(snapshot, now, policy) {
  const ratios = memoryRatios(snapshot);
  return ratios.filter((ratio) => {
    const at = finite(snapshot?.[ratio.kind === "gpu" ? "gpuCapturedAt" : "ramCapturedAt"] ?? snapshot?.capturedAt);
    return at !== null && now >= at && now - at <= policy.maxSampleAgeMs;
  });
}

function classifySnapshot(snapshot, { now = Date.now, policy = DEFAULT_POLICY } = {}) {
  const capturedAt = finite(snapshot?.capturedAt);
  if (!capturedAt || now() - capturedAt > policy.maxSampleAgeMs || now() < capturedAt)
    return { level: "unknown", reason: "fresh main-process memory data is unavailable", ratios: [] };
  const ratios = freshMemoryRatios(snapshot, now(), policy);
  if (!ratios.length) return { level: "unknown", reason: "no bounded memory headroom was reported", ratios };
  const lowest = ratios.reduce((a, b) => (a.ratio <= b.ratio ? a : b));
  const level = lowest.ratio <= policy.criticalRatio ? "critical" : lowest.ratio <= policy.constrainedRatio ? "constrained" : "normal";
  return { level, reason: `${lowest.kind} headroom is ${(lowest.ratio * 100).toFixed(1)}%`, ratios };
}

function fitsRequirement(snapshot, requiredMiB, reserveMiB, targetKind = "all") {
  const required = finite(requiredMiB);
  if (required === null || required < 0) return false;
  const ratios = memoryRatios(snapshot).filter((x) => targetKind === "all" || x.kind === targetKind);
  if (!ratios.length) return false;
  return ratios.every((x) => x.freeMiB - reserveMiB >= required);
}

function createResourceManager({ readSnapshot, now = () => Date.now(), policy: overrides = {}, onState } = {}) {
  if (typeof readSnapshot !== "function") throw new TypeError("readSnapshot is required");
  const policy = { ...DEFAULT_POLICY, ...overrides };
  let state = { level: "unknown", reason: "not sampled", capturedAt: null, recoverySince: null, sample: null };
  let timer = null;
  let refreshPromise = null;
  let unloadPromise = null;
  let reader = null;
  let stopped = false;
  const admissionWaiters = new Set();
  const work = new Map();
  const resources = new Map();
  const targetStates = new Map();
  let observedGpuMemory = false;

  function publish(next) {
    state = next;
    if (memoryRatios(state.sample).some(x => x.kind === "gpu")) observedGpuMemory = true;
    // Preserve pressure history even when no caller is currently asking for a
    // particular target. A first background request must not skip recovery.
    targetLevel("ram");
    targetLevel("gpu");
    // UI/status observers are advisory. A renderer callback must never turn a
    // valid telemetry refresh into an unknown sample or a rejected timer.
    try { onState?.(snapshot()); } catch { /* observer failures are isolated */ }
  }

  function freshState() {
    return !!state.sample && state.capturedAt !== null && now() >= state.capturedAt && now() - state.capturedAt <= policy.maxSampleAgeMs;
  }

  function transition(sample, raw) {
    const capturedAt = finite(sample?.capturedAt);
    if (capturedAt === null) {
      publish({ level: "unknown", reason: raw.reason, capturedAt: null, recoverySince: null, sample: null });
      return snapshot();
    }
    if (state.capturedAt !== null && capturedAt <= state.capturedAt) return snapshot();
    let level = raw.level, recoverySince = null;
    const belowRecovery = raw.ratios.some((x) => x.ratio < policy.recoverRatio);
    if ((state.level === "critical" || state.level === "constrained") && raw.level === "normal") {
      recoverySince = belowRecovery ? null : (state.recoverySince ?? now());
      if (belowRecovery || now() - recoverySince < policy.recoveryDwellMs) level = "constrained";
    }
    publish({ level, reason: raw.reason, capturedAt, recoverySince, sample });
    return snapshot();
  }

  function readBounded() {
    if (reader) return reader.result;
    const controller = new AbortController();
    const entry = { controller, result: null };
    let settled = false;
    let timeout;
    const underlying = Promise.resolve().then(() => readSnapshot({ signal: controller.signal }));
    entry.result = new Promise((resolve, reject) => {
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        fn(value);
      };
      underlying.then((value) => finish(resolve, value), (error) => finish(reject, error)).finally(() => {
        if (reader === entry) reader = null;
      });
      timeout = setTimeout(() => {
        controller.abort();
        finish(reject, new Error("resource snapshot timed out"));
      }, policy.readTimeoutMs);
    });
    reader = entry;
    return entry.result;
  }

  async function refresh() {
    if (stopped) return snapshot();
    if (refreshPromise) return refreshPromise;
    refreshPromise = (async () => {
      try {
        const sample = await readBounded();
        const raw = classifySnapshot(sample, { now, policy });
        return transition(sample, raw);
      } catch (error) {
        publish({ level: "unknown", reason: "fresh main-process memory data is unavailable", capturedAt: null, recoverySince: null, sample: null, error: String(error?.message || "resource snapshot failed").slice(0, 120) });
        return snapshot();
      }
    })().finally(() => { refreshPromise = null; });
    return refreshPromise;
  }

  function snapshot() {
    return {
      level: freshState() ? state.level : "unknown",
      reason: freshState() ? state.reason : "fresh main-process memory data is unavailable",
      capturedAt: state.capturedAt,
      checking: !!refreshPromise,
      work: { foreground: [...work.values()].filter((x) => x.kind === "foreground" && x.active).length, background: [...work.values()].filter((x) => x.kind === "background" && x.active).length },
    };
  }

  function targetLevel(targetKind = "all") {
    if (targetKind === "server") {
      // External servers can run on CPU-only and unified-memory systems.
      // Once GPU memory is reported, missing or stale readings must wait.
      return targetLevel(observedGpuMemory ? "all" : "ram");
    }
    if (targetKind === "all") {
      if (!freshState()) return "unknown";
      // An unknown backend is conservative: RAM evidence alone cannot prove
      // that a GPU-backed model will fit. CPU callers use the explicit `ram`
      // target instead.
      const ratios = freshMemoryRatios(state.sample, now(), policy);
      if (!ratios.some((x) => x.kind === "gpu") || !ratios.some((x) => x.kind === "ram")) return "unknown";
      return state.level;
    }
    if (!freshState()) return "unknown";
    const ratios = freshMemoryRatios(state.sample, now(), policy).filter((x) => targetKind === "ram" ? x.kind === "ram" : targetKind === "gpu" ? x.kind === "gpu" : true);
    if (!ratios.length) return "unknown";
    const lowest = ratios.reduce((a, b) => (a.ratio <= b.ratio ? a : b));
    const rawLevel = lowest.ratio <= policy.criticalRatio ? "critical" : lowest.ratio <= policy.constrainedRatio ? "constrained" : "normal";
    const capturedAt = state.capturedAt;
    const prior = targetStates.get(targetKind);
    if (prior?.capturedAt === capturedAt) return prior.level;
    let level = rawLevel, recoverySince = null;
    const belowRecovery = ratios.some((x) => x.ratio < policy.recoverRatio);
    if ((prior?.level === "critical" || prior?.level === "constrained") && rawLevel === "normal") {
      if (belowRecovery) {
        // Recovery dwell starts only after every relevant ratio is above the
        // recovery threshold; time spent oscillating below it does not count.
        level = "constrained";
      } else {
        recoverySince = prior.recoverySince || now();
        if (now() - recoverySince < policy.recoveryDwellMs) level = "constrained";
      }
    }
    targetStates.set(targetKind, { capturedAt, level, recoverySince });
    return level;
  }

  function admission(kind = "background", targetKind = "all") {
    if (kind === "foreground") return { allowed: true, reason: "user-requested work is not stopped by the resource policy" };
    const level = targetLevel(targetKind);
    if (level === "normal") return { allowed: true, reason: "headroom is normal" };
    return { allowed: false, reason: level === "unknown" ? "fresh main-process memory data is unavailable" : "background work is paused until memory headroom recovers" };
  }

  function begin(id, kind = "background", targetKind = "all") {
    if (!id) throw new TypeError("work id is required");
    const gate = admission(kind, targetKind);
    if (!gate.allowed) return { ...gate, started: false };
    work.set(String(id), { kind, active: true });
    return { ...gate, started: true };
  }

  async function waitForAdmission(kind = "background", { signal, intervalMs = 1000, targetKind = "all" } = {}) {
    for (;;) {
      if (stopped || signal?.aborted) throw Object.assign(new Error("Resource admission was cancelled."), { name: "AbortError" });
      const gate = admission(kind, targetKind);
      if (gate.allowed) return gate;
      await refresh();
      if (stopped || signal?.aborted) throw Object.assign(new Error("Resource admission was cancelled."), { name: "AbortError" });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(done, Math.max(25, Math.min(5000, Number(intervalMs) || 1000)));
        const waiter = { cancel: abort };
        admissionWaiters.add(waiter);
        function cleanup() { clearTimeout(timer); admissionWaiters.delete(waiter); signal?.removeEventListener("abort", abort); }
        function done() { cleanup(); resolve(); }
        function abort() { cleanup(); reject(Object.assign(new Error("Resource admission was cancelled."), { name: "AbortError" })); }
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted || stopped) abort();
      });
    }
  }

  function end(id) { work.delete(String(id)); }

  function registerResource(id, { lastUsedAt = now(), activeCount = () => 0, unload } = {}) {
    if (!id || typeof activeCount !== "function" || typeof unload !== "function") throw new TypeError("resource requires activeCount and unload");
    resources.set(String(id), { id: String(id), lastUsedAt, activeCount, unload, unloaded: false });
    return () => resources.delete(String(id));
  }

  function touchResource(id) { const item = resources.get(String(id)); if (item) { item.lastUsedAt = now(); item.unloaded = false; } }

  function unloadIdle(idleAfterMs = policy.idleAfterMs) {
    if (unloadPromise) return unloadPromise;
    unloadPromise = unloadIdleInner(idleAfterMs).finally(() => { unloadPromise = null; });
    return unloadPromise;
  }

  async function unloadIdleInner(idleAfterMs) {
    const results = [];
    for (const item of resources.values()) {
      if (item.unloaded || now() - item.lastUsedAt < idleAfterMs) continue;
      let active;
      try { active = item.activeCount(); } catch { active = 1; }
      if (active !== 0) continue;
      // The callback must re-check active work immediately before unloading;
      // this module never kills a process or cancels an in-flight request.
      try {
        const unloaded = (await item.unload({ reason: "idle", level: freshState() ? state.level : "unknown" })) !== false;
        if (unloaded) item.unloaded = true;
        results.push({ id: item.id, unloaded });
      }
      catch (error) { results.push({ id: item.id, unloaded: false, error: String(error?.message || "unload failed").slice(0, 160) }); }
    }
    return results;
  }

  function fallback({ requested, fallback, userPinned = false, requiredMiB, fallbackKind = "all", sample = state.sample } = {}) {
    if (userPinned) return { selected: requested, changed: false, reason: "user-pinned model is preserved" };
    const capturedAt = finite(sample?.capturedAt);
    if (!fallback || !sample || !freshState() || capturedAt !== state.capturedAt || !fitsRequirement(sample, requiredMiB, policy.reserveMiB, fallbackKind)) return { selected: requested, changed: false, reason: "no proven-fit fallback is available" };
    return { selected: fallback, changed: fallback !== requested, reason: "fallback fits the latest measured headroom and reserve" };
  }

  function start() {
    if (timer) return;
    stopped = false;
    timer = setInterval(() => { void refresh().then(() => unloadIdle()).catch(() => {}); }, policy.sampleIntervalMs);
    timer.unref?.();
  }
  function stop() {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    reader?.controller.abort();
    for (const waiter of [...admissionWaiters]) waiter.cancel();
  }

  return { refresh, snapshot, levelFor: targetLevel, admission, waitForAdmission, begin, end, registerResource, touchResource, unloadIdle, fallback, start, stop };
}

// A scheduled slot must return control to the scheduler on denial. Other
// background callers can wait here, abortably, until the next fresh sample.
function createResourceLeaseAcquirer(manager, counts, targets, shutdownSignal) {
  const { randomUUID } = require("node:crypto");
  const { ResourceWaitError } = require("./resource-plan.cjs");
  return async function acquire(kind, admission = "foreground", signal, target = targets[kind] || "all", options = {}) {
    const combined = signal ? AbortSignal.any([signal, shutdownSignal]) : shutdownSignal;
    const wait = admission === "background" && !options.deferIfWaiting;
    for (;;) {
      if (wait) await manager.waitForAdmission(admission, { signal: combined, intervalMs: 1000, targetKind: target });
      combined.throwIfAborted();
      const id = kind + ":" + randomUUID();
      const lease = manager.begin(id, admission, target);
      if (!lease.started) {
        if (wait) continue;
        if (options.deferIfWaiting) throw new ResourceWaitError(lease.reason);
        throw Error(lease.reason || "Local work is unavailable.");
      }
      counts[kind]++;
      manager.touchResource(kind);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        counts[kind]--;
        manager.end(id);
        manager.touchResource(kind);
      };
    }
  };
}

module.exports = { createResourceLeaseAcquirer, DEFAULT_POLICY, memoryRatios, freshMemoryRatios, classifySnapshot, fitsRequirement, createResourceManager };
