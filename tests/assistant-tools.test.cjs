"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAssistantTools } = require("../src/assistant-tools.cjs");
function fixture() {
  const state = { notes: [], workspace: { projects: [{ id: "p1", name: "Demo" }], tasks: [], handoffs: [] }, connections: { records: [] }, autopilot: { receipts: [] } };
  return {
    state,
    tools: createAssistantTools({
      getState: () => structuredClone(state),
      knowledge: (action) => action === "search" ? { items: [{ ref: "n1", kind: "Note", title: "Safe", excerpt: "bounded" }] } : null,
      memory: { recall: async () => ({ claims: [{ id: "m1", title: "memory" }] }) },
      platforms: { runScheduled: async () => ({ grants: [] }) },
      lab: { rpc: async (action) => action === "snapshot" ? { runs: [], active: null } : { id: "r1", status: "running" } },
      ecosystem: async () => ({ ok: true }),
      market: async (action, input) => ({ action, input, items: [{ id: "cap-1" }] }),
      connections: async (action, input) => action === "accountStatus" ? { connected: true } : ({ provider: input.provider, title: "Fixture source" }),
      runBrief: async (goal) => ({ receiptKey: "r1", goal, note: "Saved brief" }),
      validateProject: async (project, goal) => ({ project: project.name, goal, proof: "verified" }),
    }),
  };
}
test("catalog is explicit and bounded", async () => {
  const { tools } = fixture();
  assert.ok(tools.catalog().some((x) => x.name === "knowledge.search"));
  await assert.rejects(tools.execute("shell.exec"), /Unknown assistant tool/);
  const result = await tools.execute("knowledge.search", { query: "safe" });
  assert.equal(result.items[0].ref, "n1");
});
test("memory and platform reads use approved interfaces", async () => {
  const { tools } = fixture();
  assert.equal((await tools.execute("memory.recall")).claims[0].id, "m1");
  assert.deepEqual(await tools.execute("platforms.read"), { grants: [] });
});
test("harness refuses an unregistered project", async () => {
  const { tools } = fixture();
  await assert.rejects(tools.execute("harness.validate", { projectId: "missing" }), /registered project/);
});
test("route only invokes explicit commands and returns citations", async () => {
  const { tools } = fixture();
  assert.equal(await tools.route("Can you maybe look at my mail?"), null);
  const brief = await tools.route("/brief summarize current work");
  assert.equal(brief.name, "agent.run_brief");
  assert.equal(brief.result.receiptKey, "r1");
  const market = await tools.route("/market local calendar connector");
  assert.equal(market.result.items[0].id, "cap-1");
  const sync = await tools.route("/sync github");
  assert.equal(sync.result.provider, "github");
});
test("route supports natural read-only equivalents and explicit project validation", async () => {
  const { tools } = fixture();
  const latest = await tools.route("show latest agent brief");
  assert.equal(latest.name, "knowledge.latest_brief");
  const search = await tools.route("search workspace for safe");
  assert.equal(search.result.items[0].ref, "n1");
  const harness = await tools.route("/harness Demo");
  assert.equal(harness.result.project, "Demo");
});
