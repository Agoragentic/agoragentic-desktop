"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createGoalRoutines } = require("../src/goal-routines.cjs");

function harness() {
  let clock = Date.parse("2026-01-01T00:00:00Z");
  let state = { primeGoals: [{ id: "goal-1", goal: "Prepare a verified brief", status: "complete", checkpoint: { stage: "verified" } }], goalRoutines: [] };
  const runs = [];
  const store = { getState: () => structuredClone(state), updateState(fn) { const next = structuredClone(state); const result = fn(next); state = next; return result; } };
  const api = createGoalRoutines({ ...store, now: () => clock, runGoal: async (goal, options) => { runs.push({ goal, options }); return { id: "repeat-" + runs.length, status: "complete" }; } });
  return { api, runs, store, get state() { return state; }, setState(next) { state = next; }, advance(ms) { clock += ms; } };
}

test("schedules verified goals, turns off, and rejects unverified goals", () => {
  const h = harness();
  const routine = h.api.rpc("schedule", { goalId: "goal-1", cadence: "daily" });
  assert.equal(routine.enabled, true);
  assert.throws(() => h.api.rpc("schedule", { goalId: "missing", cadence: "daily" }), /existing/);
  h.state.primeGoals[0].status = "running";
  assert.throws(() => h.api.rpc("schedule", { goalId: "goal-1", cadence: "weekly" }), /completed/);
  h.state.primeGoals[0].status = "complete";
  assert.equal(h.api.rpc("turnOff", { routineId: routine.id }).enabled, false);
});

test("runs once when due and repeated ticks do not duplicate", async () => {
  const h = harness();
  const routine = h.api.rpc("schedule", { goalId: "goal-1", cadence: "daily" });
  h.advance(24 * 60 * 60 * 1000);
  await h.api.tick();
  await h.api.tick();
  assert.equal(h.runs.length, 1);
  assert.equal(h.api.snapshot()[0].history.length, 1);
});

test("restart marks an in-flight run interrupted and catches up once", async () => {
  const h = harness();
  const routine = h.api.rpc("schedule", { goalId: "goal-1", cadence: "daily" });
  // The crashed process had already reserved the next slot in the future.
  // Restart recovery must still make one downtime catch-up eligible.
  h.state.goalRoutines[0].nextRunAt = Date.parse("2026-01-03T00:00:00Z");
  h.state.goalRoutines[0].lastRun = { id: "crashed", status: "running", startedAt: "2026-01-01T00:00:00.000Z", scheduledAt: "2026-01-01T00:00:00.000Z" };
  const restarted = createGoalRoutines({ getState: () => structuredClone(h.state), updateState: fn => { const next = structuredClone(h.state); const out = fn(next); h.setState(next); return out; }, now: () => Date.parse("2026-01-02T00:00:00Z"), runGoal: async () => ({ id: "catch-up", status: "complete" }) });
  assert.equal(restarted.snapshot()[0].history[0].status, "interrupted");
  await restarted.tick();
  assert.equal(restarted.snapshot()[0].history[0].status, "complete");
  const count = restarted.snapshot()[0].history.length;
  await restarted.tick();
  assert.equal(restarted.snapshot()[0].history.length, count);
});

test("failed local rerun is recorded without retrying external work", async () => {
  const h = harness();
  const routine = h.api.rpc("schedule", { goalId: "goal-1", cadence: "weekly" });
  h.advance(7 * 24 * 60 * 60 * 1000);
  const failing = createGoalRoutines({ ...h.store, now: () => Date.parse("2026-01-08T00:00:00Z"), runGoal: async () => { throw Error("local verification failed"); } });
  await failing.tick();
  assert.equal(failing.snapshot()[0].history[0].status, "failed");
  assert.match(failing.snapshot()[0].history[0].reason, /local verification/);
});

test("a long local rerun is not mistaken for a restart by a later tick", async () => {
  const h = harness();
  h.api.rpc("schedule", { goalId: "goal-1", cadence: "daily" });
  h.advance(24 * 60 * 60 * 1000);
  let release;
  const running = createGoalRoutines({ ...h.store, now: () => Date.parse("2026-01-02T00:00:00Z"), runGoal: async () => new Promise(resolve => { release = () => resolve({ id: "long", status: "complete" }); }) });
  const first = running.tick();
  await new Promise(resolve => setTimeout(resolve, 5));
  await running.tick();
  assert.equal(running.snapshot()[0].history.length, 0);
  release();
  await first;
  assert.equal(running.snapshot()[0].history[0].status, "complete");
});

test("interrupted retry stops at one attempt and a verified run is recovered without executing twice",async()=>{
  for(const verified of [false,true]){
    const h=harness();h.api.rpc("schedule",{goalId:"goal-1",cadence:"daily"});
    const r=h.state.goalRoutines[0];r.lastRun={id:"slot",status:"running",scheduledAt:new Date(0).toISOString(),retry:!verified};
    if(verified)h.state.primeGoals.push({id:"done",scheduleRunId:"slot",status:"complete",checkpoint:{stage:"verified"}});
    let extra=0;
    const recovered=createGoalRoutines({...h.store,now:()=>Date.parse("2026-01-01T00:00:00Z"),runGoal:async()=>{extra++;}});
    await recovered.tick();
    assert.equal(extra,0);assert.equal(recovered.snapshot()[0].history[0].status,verified?"complete":"interrupted");
  }
});
