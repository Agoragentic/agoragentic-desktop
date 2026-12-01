"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createSkillLibrary } = require("../src/skill-library.cjs");

function setup(answer = "") {
  const state = { conversations: [{ id: "c", messages: [{ role: "user", content: "Send the weekly status email to the team" }, { role: "assistant", content: "Done: gathered tasks, drafted, sent.", toolReceipts: [{ tool: "gmail.send" }] }] }] };
  const lib = createSkillLibrary({ getState: () => state, updateState: (f) => f(state), runner: async () => ({ complete: async () => answer }) });
  return { state, lib };
}

test("only names go in the prompt; the full steps only for a matching message", async () => {
  const { lib } = setup();
  await lib.rpc("save", { name: "Weekly status email", description: "Send the team a Friday status update", body: "1. Collect done tasks\n2. Draft\n3. Send to team@" });
  await lib.rpc("save", { name: "Expense report", description: "File receipts in the finance portal", body: "1. Scan receipts\n2. Upload" });
  const a = lib.context("Can you do the weekly status email now?");
  assert.match(a.index, /- Weekly status email: Send the team/);
  assert.match(a.index, /- Expense report/);
  assert.equal(a.guide.name, "Weekly status email");
  assert.equal(lib.context("What's the capital of Peru?").guide, null);
  assert.equal(lib.context("file my expense report please").guide.name, "Expense report");
});

test("learns a guide from finished work, and saving again updates it with history", async () => {
  const { lib, state } = setup(JSON.stringify({ name: "Weekly status email", description: "Friday update", steps: "1. Gather tasks\n2. Draft\n3. Send" }));
  const g = await lib.rpc("learn", { conversationId: "c" });
  assert.equal(g.version, 1); assert.equal(g.source, "learned");
  const g2 = await lib.rpc("save", { name: "weekly status email", body: "1. Gather tasks\n2. Draft in Notion\n3. Send" });
  assert.equal(g2.version, 2);
  assert.equal(state.guides.length, 1);
  const r = await lib.rpc("restore", { id: g.id, at: 0 });
  assert.match(r.body, /Gather tasks\n2\. Draft\n/);
  assert.equal(r.version, 3);
});

test("a turned-off guide isn't used, and bad model output is reported", async () => {
  const { lib } = setup("not json");
  const g = await lib.rpc("save", { name: "Expense report", body: "1. Scan receipts" });
  await lib.rpc("setEnabled", { id: g.id, enabled: false });
  assert.equal(lib.context("expense report").index, "");
  await assert.rejects(lib.rpc("learn", { conversationId: "c" }), /couldn't write a guide/);
});

test("chat lists guide names in the system prompt and adds the matching steps", async () => {
  const { createChat } = require("../src/chat.cjs");
  const { lib } = setup();
  await lib.rpc("save", { name: "Weekly status email", description: "Friday update", body: "1. STEP-ONE-MARKER" });
  const state = { settings: { provider: "server", endpoint: "http://127.0.0.1:1/v1", model: "m" }, conversations: [{ id: "x", title: "New", updated: "x", messages: [] }] };
  const bodies = [];
  const chat = createChat({ getState: () => state, updateState: (f) => f(state), engine: {}, providers: {}, guides: lib,
    fetchImpl: async (u, o) => { bodies.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ choices: [{ message: { content: "ok" } }] }) }; } });
  const c = await chat("send", { id: "x", text: "Do the weekly status email" });
  const sent = bodies.find((b) => b.messages);
  assert.match(sent.messages[0].content, /saved guides[\s\S]*Weekly status email/);
  assert.match(sent.messages.at(-1).content, /STEP-ONE-MARKER/);
  assert.equal(c.messages.at(-1).guideUsed.name, "Weekly status email");
});
