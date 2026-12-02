"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorkRouting, difficultRequest } = require("../src/work-routing.cjs");

const ID = "qwen3-8b-q4km";
const SHA = "d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785";
function harness(overrides = {}) {
  let state = { settings: { provider: "starter" }, modelLibrary: { models: { [ID]: { id: ID, label: "Qwen3 8B · Q4_K_M", sha256: SHA, bytes: 8 } } }, ...overrides };
  const routing = createWorkRouting({ getState: () => state, updateState: fn => { const next = structuredClone(state); fn(next); state = next; } });
  return { routing, get state() { return state; } };
}
const receipt = { id: ID, sha256: SHA, testedAt: "2026-12-02T00:00:00.000Z" };

test("default-off routing makes no stronger-model claim", () => {
  const h = harness();
  const result = h.routing.select({ text: "Please investigate this architecture", current: { provider: "starter", model: "" } });
  assert.equal(result.model, null);
  assert.match(result.reason, /no verified/);
  assert.equal(h.routing.snapshot().ready, false);
});
test("simple requests stay on the current model", () => {
  const h = harness();
  const result = h.routing.select({ text: "hello", current: { provider: "starter", model: "" } });
  assert.equal(result.reason, "simple request stays on the current model");
  assert.equal(result.automatic, false);
});
test("difficult work routes only after verified matching hash", () => {
  const h = harness();
  assert.throws(() => h.routing.configure({ enabled: true, verified: { ...receipt, sha256: "b".repeat(64) } }), /verified stronger/);
  h.routing.configure({ enabled: true, verified: receipt });
  const result = h.routing.select({ text: "Please investigate this architecture", current: { provider: "starter", model: "" } });
  assert.deepEqual(result.model, { provider: "library", model: ID });
  assert.equal(result.from.provider, "starter");
  assert.equal(result.automatic, true);
  assert.equal(result.toLabel, "Qwen3 8B · Q4_K_M");
});
test("a difficult request already on Work is not reported as a switch", () => {
  const h = harness();
  h.routing.configure({ enabled: true, verified: receipt });
  const result = h.routing.select({ text: "investigate this architecture", current: { provider: "library", model: ID } });
  assert.equal(result.reason, "already uses work model");
  assert.equal(result.automatic, false);
  assert.equal(result.model, null);
});
test("agent, room, and tool work are difficult even with short text", () => {
  const h = harness();
  h.routing.configure({ enabled: true, verified: receipt });
  assert.equal(h.routing.select({ text: "hi", kind: "agent", current: { provider: "starter", model: "" } }).model.model, ID);
  assert.equal(h.routing.select({ text: "hi", kind: "room", current: { provider: "starter", model: "" } }).model.model, ID);
  assert.equal(h.routing.select({ text: "read", hasTools: true, current: { provider: "starter", model: "" } }).model.model, ID);
});
test("explicit model pins are never overridden", () => {
  const h = harness();
  h.routing.configure({ enabled: true, verified: receipt });
  const result = h.routing.select({ text: "implement a feature", current: { provider: "starter", model: "" }, explicitModel: true });
  assert.equal(result.model, null);
  assert.equal(result.automatic, false);
});
test("unknown model naming does not claim stronger", () => {
  const h = harness({ modelLibrary: { models: { opaque: { id: "opaque", label: "Custom model 14B", sha256: "a".repeat(64) } } } });
  assert.throws(() => h.routing.configure({ enabled: true, verified: { id: "opaque", sha256: "a".repeat(64), testedAt: "2026-12-02T00:00:00.000Z" } }), /verified stronger/);
  assert.equal(h.routing.snapshot().ready, false);
});
test("disabling routing preserves verified proof and unrelated state", () => {
  const h = harness({ unrelated: { keep: true } });
  h.routing.configure({ enabled: true, verified: receipt });
  h.routing.configure({ enabled: false });
  assert.equal(h.routing.snapshot().ready, true);
  assert.equal(h.routing.snapshot().enabled, false);
  h.routing.configure({ enabled: true });
  assert.equal(h.routing.snapshot().ready, true);
  assert.deepEqual(h.state.unrelated, { keep: true });
});

test("invalid dates and weaker or unknown current models fail closed", () => {
  const h = harness();
  assert.throws(() => h.routing.configure({ enabled: true, verified: { ...receipt, testedAt: "2026-12-02" } }), /verified model record/);
  h.routing.configure({ enabled: true, verified: receipt });
  const stronger = h.routing.select({ text: "research this", current: { provider: "library", model: "qwen3-14b-q4km" } });
  assert.equal(stronger.model, null);
  assert.equal(stronger.automatic, false);
  assert.match(stronger.reason, /unknown/);
  const hosted = h.routing.select({ text: "research this", current: { provider: "server", model: "remote" } });
  assert.equal(hosted.model, null);
  assert.match(hosted.reason, /unknown/);
  const selected = harness({ modelLibrary: { selected: ID, models: { [ID]: { id: ID, label: "Qwen3 8B · Q4_K_M", sha256: SHA } } } });
  selected.routing.configure({ enabled: true, verified: receipt });
  const fallback = selected.routing.select({ text: "research this", current: { provider: "library" } });
  assert.equal(fallback.reason, "already uses work model");
  const empty = selected.routing.select({ text: "research this", current: { provider: "library", model: "" } });
  assert.equal(empty.reason, "already uses work model");
});
test("difficulty inspection is bounded and does not persist prompt text", () => {
  const h = harness();
  const long = "x".repeat(100000) + " investigate";
  assert.equal(difficultRequest(long, "chat", false, false), true);
  h.routing.select({ text: long, current: { provider: "starter", model: "" } });
  assert.equal(JSON.stringify(h.state).includes(long), false);
});
test("the RPC view exposes the same safe snapshot and configuration surface", () => {
  const h = harness();
  assert.deepEqual(h.routing.rpc.snapshot(), h.routing.snapshot());
  h.routing.rpc.configure({ enabled: true, verified: receipt });
  assert.equal(h.routing.rpc.snapshot().ready, true);
  assert.equal(h.routing.rpc.snapshot().target.label, "Qwen3 8B · Q4_K_M");
});
