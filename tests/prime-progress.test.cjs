"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPrimeProgress } = require("../src/prime-progress.cjs");

test("Prime progress records typed outcomes without retaining arguments", () => {
  let clock = 10;
  const progress = createPrimeProgress({ now: () => clock, maxReceipts: 2 });
  progress.begin({ id: "a", name: "knowledge.read", identity: "digest-a" });
  clock = 20;
  progress.complete("a");
  assert.deepEqual(progress.snapshot().receipts[0], {
    id: "a", name: "knowledge.read", identity: "digest-a", state: "completed", startedAt: 10, finishedAt: 20,
  });
  assert.equal(JSON.stringify(progress.snapshot()).includes("arguments"), false);
});

test("conflicting duplicate receipt fails closed and unknown is terminal", () => {
  const progress = createPrimeProgress();
  progress.begin({ id: "a", name: "read", identity: "one" });
  assert.throws(() => progress.begin({ id: "a", name: "write", identity: "two" }), /reused/);
  progress.unknown("a", { reason: "effect not observable" });
  assert.throws(() => progress.complete("a"), /cannot be changed/);
});

test("idle watchdog is bounded and does not kill or replay work", () => {
  let clock = 100;
  const progress = createPrimeProgress({ now: () => clock, idleTimeoutMs: 50 });
  progress.begin({ id: "a", name: "read", identity: "one" });
  clock = 151;
  assert.equal(progress.checkIdle(), true);
  assert.equal(progress.snapshot().status, "timed_out");
  assert.equal(progress.snapshot().receipts[0].state, "requested");
  assert.throws(() => progress.begin({ id: "b", name: "read", identity: "two" }), /expired/);
});

test("receipt history is bounded", () => {
  const progress = createPrimeProgress({ maxReceipts: 2 });
  progress.begin({ id: "a", name: "read", identity: "a" });
  progress.begin({ id: "b", name: "read", identity: "b" });
  assert.throws(() => progress.begin({ id: "c", name: "read", identity: "c" }), /limit/);
});
