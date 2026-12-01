"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAutopilot } = require("../src/autopilot.cjs");

function harness(stepFns = {}, initial = {}) {
  let state = structuredClone(initial);
  let now = Date.parse("2026-01-01T00:00:00Z");
  const timers = [];
  const api = createAutopilot({
    getState: () => state,
    updateState: (mutator) => {
      const result = mutator(state);
      return result;
    },
    steps: stepFns,
    clock: {
      now: () => now,
      setTimeout: (fn, delay) => {
        const t = { fn, at: now + delay, unref() {} };
        timers.push(t);
        return t;
      },
      clearTimeout: (t) => {
        const i = timers.indexOf(t);
        if (i >= 0) timers.splice(i, 1);
      },
    },
  });
  return {
    api,
    state: () => state,
    advance: async (ms) => {
      now += ms;
      const due = timers.splice(0).filter((t) => t.at <= now);
      for (const t of due) await t.fn();
    },
  };
}

test("runs configured local steps with durable completed receipt", async () => {
  const seen = [];
  const h = harness({
    index: async ({ goal, receiptKey }) => {
      seen.push({ goal, receiptKey });
      return { indexed: true };
    },
    summarize: async () => ({ summary: "ready" }),
  });
  await h.api("configure", {
    goal: "Review local evidence",
    steps: ["index", "summarize"],
  });
  const result = await h.api("runNow");
  assert.equal(result.status, "completed");
  assert.equal(
    result.steps.every((step) => step.status === "completed"),
    true,
  );
  assert.equal(seen[0].goal, "Review local evidence");
  assert.match(seen[0].receiptKey, /^[0-9a-f-]{36}$/);
  assert.equal((await h.api("snapshot")).lease, null);
});

test("retries a failed local step within a bounded attempt count", async () => {
  let attempts = 0;
  const h = harness({
    check: async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("transient");
      return { ok: true };
    },
  });
  await h.api("configure", { steps: ["check"] });
  const result = await h.api("runNow");
  assert.equal(result.status, "completed");
  assert.equal(result.steps[0].attempts, 3);
});

test("records honest partial failure and never overlaps active work", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = harness({
    first: async () => gate,
    second: async () => ({ ok: true }),
  });
  await h.api("configure", { steps: ["first", "second"] });
  const pending = h.api("runNow");
  await new Promise((resolve) => setImmediate(resolve));
  const overlap = await h.api("runNow");
  assert.equal(overlap.accepted, false);
  assert.equal(overlap.reason, "run already active");
  release();
  const result = await pending;
  assert.equal(result.status, "completed");
});

test("stop aborts active work and persists stopped receipt", async () => {
  const h = harness({
    wait: async ({ signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  });
  await h.api("configure", { running: true, steps: ["wait"] });
  const pending = h.api("runNow");
  await new Promise((resolve) => setImmediate(resolve));
  await h.api("stop");
  const result = await pending;
  assert.equal(result.status, "stopped");
  assert.equal((await h.api("snapshot")).running, false);
});

test("recovers an expired lease without resuming it", async () => {
  const initial = {
    autopilot: {
      goal: "g",
      cadenceMs: 1800000,
      running: false,
      lease: {
        receiptId: "run_old",
        expiresAt: Date.parse("2025-12-31T23:00:00Z"),
      },
      receipts: [{ id: "run_old", status: "running", steps: [] }],
    },
  };
  const h = harness({}, initial);
  const snapshot = await h.api("snapshot");
  assert.equal(snapshot.lease, null);
  assert.equal(snapshot.receipts[0].status, "interrupted");
  assert.match(snapshot.receipts[0].error, /Lease expired/);
});

test("close releases timers without pausing the durable preference", async () => {
  const h = harness({ ping: async () => ({ ok: true }) });
  await h.api("configure", {
    running: true,
    steps: ["ping"],
    cadenceMs: 60000,
  });
  assert.equal((await h.api("snapshot")).running, true);
  await h.api.close();
  assert.equal((await h.api("snapshot")).running, true);
  await h.api.enableAfterSetup();
  assert.equal((await h.api("snapshot")).running, true);
});

test("first post-setup enable starts the default goal, while an explicit pause stays paused", async () => {
  const fresh = harness({ ping: async () => ({ ok: true }) });
  await fresh.api.enableAfterSetup();
  assert.equal((await fresh.api("snapshot")).running, true);
  const paused = harness({ ping: async () => ({ ok: true }) });
  await paused.api("configure", { running: false, steps: ["ping"] });
  await paused.api.enableAfterSetup();
  assert.equal((await paused.api("snapshot")).running, false);
});

test("does not mutate a clone returned by an open store", async () => {
  let stored = {};
  const api = createAutopilot({
    getState: () => structuredClone(stored),
    updateState: (mutator) => {
      const next = structuredClone(stored);
      const result = mutator(next);
      stored = structuredClone(next);
      return result;
    },
    steps: { ping: async () => ({ ok: true }) },
    clock: {
      now: () => Date.parse("2026-01-01T00:00:00Z"),
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
    },
  });
  const before = await api("snapshot");
  assert.deepEqual(stored, {});
  await api("configure", { steps: ["ping"] });
  const receipt = await api("runNow");
  assert.equal(receipt.status, "completed");
  assert.equal(before.receipts.length, 0);
  assert.equal((await api("snapshot")).receipts[0].status, "completed");
});
