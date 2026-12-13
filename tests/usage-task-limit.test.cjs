"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUsage, SpendingLimitError } = require("../src/usage.cjs");

function fresh() {
  const state = {};
  const usage = createUsage({ getState: () => state, updateState: (f) => f(state), now: () => Date.parse("2026-12-12T12:00:00Z") });
  return { state, usage };
}

test("task cap is opt-in and preserves existing monthly/local behavior", async () => {
  const { usage } = fresh();
  assert.doesNotThrow(() => usage.guard("openai"));
  assert.doesNotThrow(() => usage.guard("local"));
  assert.rejects(usage.runTask(undefined, async () => {}), /budgeted task needs a hosted API cap/);
  const snap = await usage.rpc("snapshot");
  assert.equal(snap.taskLimit.enabled, false);
});

test("budgeted task reserves estimates and blocks the next hosted call without losing work", async () => {
  const { usage } = fresh();
  await usage.runTask({ id: "room-1", label: "Daily report", source: "chat", limit: 0.10 }, async () => {
    usage.guard("openai", 0.06);
    usage.model({ provider: "openai", model: "gpt-test", cost: 0.06, ok: true });
    assert.throws(() => usage.guard("openai", 0.05), SpendingLimitError);
    usage.model({ provider: "local", model: "qwen", ok: true });
  });
  const snap = await usage.rpc("snapshot");
  const row = snap.recent.find((e) => e.taskId === "room-1");
  assert.equal(row.taskSpend, 0.06);
  assert.equal(row.taskOverrun, undefined);
  assert.equal(snap.monthSpend, 0.06);
});

test("background allowance is separate and foreground cannot borrow it", async () => {
  const { usage } = fresh();
  await usage.runTask({ id: "bg-1", source: "background", limit: 0.10, backgroundAllowance: 0.05 }, async () => {
    usage.guard("anthropic", 0.14);
    usage.model({ provider: "anthropic", model: "c", cost: 0.14 });
  });
  await assert.rejects(usage.runTask({ id: "fg-1", source: "chat", limit: 0.10, backgroundAllowance: 0.05 }, async () => {
    usage.guard("anthropic", 0.11);
  }), SpendingLimitError);
});

test("enabled task cap rejects an unreliable estimate and records an honest overrun", async () => {
  const { usage } = fresh();
  await usage.rpc("setTaskLimit", { enabled: true, limit: 0.10, backgroundAllowance: 0 });
  await assert.rejects(usage.runTask(undefined, async () => usage.guard("openai")), /no reliable cost estimate/);
  await usage.runTask({ id: "overrun", source: "chat", limit: 0.10 }, async () => {
    usage.guard("openai", 0.09);
    usage.model({ provider: "openai", model: "gpt-test", cost: 0.12, ok: true });
    await assert.rejects(Promise.resolve().then(() => usage.guard("openai", 0)), SpendingLimitError);
  });
  const row = (await usage.rpc("snapshot")).recent.find((e) => e.taskId === "overrun");
  assert.equal(row.taskOverrun, true);
});

test("task settings validate independently from monthly and marketplace budgets", async () => {
  const { usage } = fresh();
  await assert.rejects(usage.rpc("setTaskLimit", { enabled: true, limit: 0 }), /task cap/);
  await assert.rejects(usage.rpc("setTaskLimit", { enabled: false, limit: 0, backgroundAllowance: -1 }), /background allowance/);
  const snap = await usage.rpc("setTaskLimit", { enabled: true, limit: 5, backgroundAllowance: 2 });
  assert.deepEqual(snap.taskLimit, { enabled: true, limit: 5, backgroundAllowance: 2 });
  assert.equal(snap.limit, 200);
});

test("nested provider wrappers keep the owning goal cap across model turns", async () => {
  const { usage } = fresh();
  await usage.runTask({ id: "goal-1", source: "primeGoals", limit: 0.10 }, async () => {
    usage.guard("openai", 0.06);
    await usage.runTask({ id: "model-turn", source: "primeGoals", limit: 0.01 }, async () => {
      assert.throws(() => usage.guard("openai", 0.05), SpendingLimitError);
    });
    usage.model({ provider: "openai", model: "gpt-test", cost: 0.06 });
  });
  const row = (await usage.rpc("snapshot")).recent.find((e) => e.taskId === "goal-1");
  assert.equal(row.taskSpend, 0.06);
  assert.equal((await usage.rpc("snapshot")).recent.some((e) => e.taskId === "model-turn"), false);
});

test("scheduled routines receive the background allowance and reservations are concurrent-safe", async () => {
  const { usage } = fresh();
  await usage.runTask({ id: "routine-1", source: "routines", limit: 0.10, backgroundAllowance: 0.05 }, async () => {
    const first = usage.guard("openai", 0.14);
    assert.throws(() => usage.guard("openai", 0.02), SpendingLimitError);
    first.release();
    const second = usage.guard("openai", 0.02);
    second.release();
    usage.model({ provider: "openai", model: "gpt-test", cost: 0.02 });
  });
  const snap = await usage.rpc("snapshot");
  assert.equal(snap.recent.find((e) => e.taskId === "routine-1").taskSpend, 0.02);
  assert.equal(snap.recent.some((e) => e.taskStatus === "blocked"), true);
});

test("a cheap second call settling first cannot release the larger first reservation",async()=>{
  const {usage}=fresh();
  await usage.runTask({id:"parallel",source:"room",limit:1},async()=>{
    const first=usage.guard("openai",0.8);
    const second=usage.guard("openai",0.1);
    usage.model({provider:"openai",model:"small",cost:0.09},second);
    assert.throws(()=>usage.guard("openai",0.2),SpendingLimitError);
    first.release();
    usage.guard("openai",0.2).release();
  });
});

test("missing counts and a negative reported amount cannot refund the current run",async()=>{
  const {usage}=fresh();
  await usage.runTask({id:"unpriced",source:"routines",limit:0.2,backgroundAllowance:0.1},async()=>{
    const call=usage.guard("openrouter",0.2);
    usage.model({provider:"openrouter",model:"fixture",cost:-5,inTokens:-2},call);
    assert.throws(()=>usage.guard("openrouter",0.12),SpendingLimitError);
    const event=(await usage.rpc("snapshot")).recent.find(e=>e.type==="model");
    assert.equal(event.taskUsageEstimated,true);
    assert.equal(event.taskSpend,0.2);
    assert.equal(event.taskBase,0.2);
  });
});
