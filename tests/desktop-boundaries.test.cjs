const test = require("node:test"),
  assert = require("node:assert/strict");
const { createChat } = require("../src/chat.cjs");
const { createProjects } = require("../src/projects.cjs");
const { createEcosystem } = require("../src/ecosystem.cjs");
function store(initial) {
  let state = initial;
  return {
    getState: () => structuredClone(state),
    updateState: (f) => {
      const next = structuredClone(state);
      const v = f(next);
      state = next;
      return v;
    },
  };
}
test("source and active guidance only reach explicitly selected local model", async () => {
  const s = store({
    conversations: [],
    settings: { provider: "library", model: "a" },
    lab: { active: { instruction: "Local rule" } },
  });
  let body;
  const chat = createChat({
    ...s,
    connectLibrary: async () => ({
      model: "a",
      endpoint: "http://127.0.0.1/v1",
    }),
    getSource: () => ({
      title: "Scope",
      excerpt: "LOCAL-EXCERPT",
      source: "Fixture",
    }),
    fetchImpl: async (_u, o) => {
      body = JSON.parse(o.body);
      return Response.json({ choices: [{ message: { content: "Reviewed" } }] });
    },
    providers: {
      complete: async (p) => {
        body = p;
        return "Done";
      },
    },
    confirmTransfer: async () => true,
  });
  const c = await chat("new");
  await chat("send", { id: c.id, text: "check", sourceRef: "note:0" });
  assert.match(JSON.stringify(body), /LOCAL-EXCERPT/);
  assert.match(body.messages[0].content, /Local rule/);
  s.updateState((x) => {
    x.settings.provider = "openai";
  });
  await assert.rejects(
    chat("send", { id: c.id, text: "share", sourceRef: "note:0" }),
    /local model/,
  );
  await chat("send", { id: c.id, text: "share" });
  assert.doesNotMatch(JSON.stringify(body), /LOCAL-EXCERPT|Local rule/);
});
test("local project handoff uses selected project tasks and requires separate save", async () => {
  const s = store({
    workspace: {
      projects: [{ id: "p", name: "Demo" }],
      agents: [],
      tasks: [
        { projectId: "p", title: "Pack app", status: "todo" },
        { projectId: "other", title: "Unrelated", status: "todo" },
      ],
      handoffs: [],
      activity: [],
    },
  });
  const calls = [];
  const projects = createProjects({
    ...s,
    getLocalRunner: async () => ({
      model: "local",
      complete: async (m) => {
        calls.push(m);
        return calls.length === 1 ? "Pack and test" : "Check receipt";
      },
    }),
  });
  const d = await projects("draftHandoff", {
    projectId: "p",
    objective: "Release",
  });
  assert.equal(d.review, "Check receipt");
  assert.equal(calls.length, 2);
  assert.match(JSON.stringify(calls), /Pack app/);
  assert.doesNotMatch(JSON.stringify(calls), /Unrelated/);
  assert.equal(s.getState().workspace.handoffs.length, 0);
});
test("real Risk Fork classifies and persists a verified decision only", async () => {
  const s = store({});
  const service = createEcosystem({ ...s, pickFolder: async () => null });
  const d = await service("classifyRisk", { operation: "spend" });
  assert.ok(d.decision_hash);
  assert.equal(d.normalized_input.capabilities.wallet_or_payment, true);
  assert.equal(
    (await service("snapshot")).decisions[0].decision_hash,
    d.decision_hash,
  );
  await assert.rejects(service("classifyRisk", { operation: "undefined" }));
});
