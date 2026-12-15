"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentOs } = require("../src/agent-os.cjs");

function harness({ token = "example-amk_test_value" } = {}) {
  let s = { ecosystem: { runs: [{ id: "eco_1", packet: { agent_os_preview_request: { name: "demo" } } }, { id: "eco_2", packet: {} }] } };
  const calls = [];
  const sdk = { deployPreview: async (p) => { calls.push(["preview", p]); return { preview: { status: "preview_ready", ready: false, blockers: ["Add a budget"], next_steps: ["Set a monthly cap"] } }; },
    createDeployment: async (p) => { calls.push(["create", p]); return { deployment: { id: "dep_1", status: "pending_review" } }; },
    deployments: async () => ({ deployments: [{ id: "dep_1", name: "demo", status: "pending_review", created_at: "2026-11-30T10:00:00Z" }] }) };
  const os = createAgentOs({ getState: () => s, updateState: (fn) => { const n = structuredClone(s); fn(n); s = n; }, getToken: () => token, client: (key) => { calls.push(["key", key]); return sdk; } });
  return { os, calls, state: () => s };
}

test("preview sends the checked project's Agent OS request with the user's key and shows blockers", async () => {
  const h = harness();
  const r = await h.os.rpc("preview", { runId: "eco_1" });
  assert.deepEqual(h.calls[0], ["key", "example-amk_test_value"]); assert.deepEqual(h.calls[1], ["preview", { agent_os_preview_request: { name: "demo" } }]);
  assert.equal(r.status, "preview_ready"); assert.equal(r.ready, false); assert.deepEqual(r.blockers, ["Add a budget"]); assert.deepEqual(r.nextSteps, ["Set a monthly cap"]);
  assert.equal((await h.os.rpc("log"))[0].kind, "preview");
});

test("a deployment request is recorded and listed", async () => {
  const h = harness();
  assert.equal((await h.os.rpc("request", { runId: "eco_1" })).id, "dep_1");
  assert.deepEqual((await h.os.rpc("deployments"))[0], { id: "dep_1", name: "demo", status: "pending_review", created: "2026-11-30T10:00:00Z" });
});

test("no key, an unknown check, or a check without an Agent OS request is refused before any call", async () => {
  await assert.rejects(harness({ token: "" }).os.rpc("preview", { runId: "eco_1" }), /marketplace key/);
  const h = harness();
  await assert.rejects(h.os.rpc("preview", { runId: "nope" }), /That check is gone/);
  await assert.rejects(h.os.rpc("request", { runId: "eco_2" }), /no Agent OS request/);
  assert.equal(h.calls.filter((c) => c[0] !== "key").length, 0);
});
