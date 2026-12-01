"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPersonalAgents } = require("../src/personal-agents.cjs");

function harness({ runner = null, memoryAgentContext = () => "", at = "2026-11-29T10:00:00" } = {}) {
  let clock = new Date(at);
  let s = { conversations: [], mcpConnectors: { servers: [{ id: "srv", name: "Tracker", tools: [] }] }, roomGoals: [] };
  const sent = [], notes = [];
  const pa = createPersonalAgents({
    getState: () => structuredClone(s),
    updateState: (fn) => { const n = structuredClone(s); const r = fn(n); s = n; return r; },
    runner: () => runner,
    send: async (id, text) => { sent.push([id, text]); },
    notify: (n) => notes.push(n),
    mcpTools: (ids, who) => ids.map((id) => ({ wire: "mcp_" + id, serverId: id, who })),
    memoryAgentContext,
    now: () => clock,
  });
  return { pa, sent, notes, state: () => s, set: (fn) => fn(s), at: (v) => { clock = new Date(v); } };
}

test("GitHub Memory Agent context is host-bound, scoped and excluded from hosted agents", async () => {
  let bound = null;
  const h = harness({ memoryAgentContext: ({ agent, conversation }) => bound && bound.agentId === agent.id && bound.conversationId === conversation.id ? "fixture/repo:\n- Issue title · https://github.com/fixture/repo/issues/7\n- PR title · https://github.com/fixture/repo/pull/8" : "" });
  const agent = await h.pa.rpc("save", { name: "GitHub Memory Agent" });
  bound = { agentId: agent.id, conversationId: agent.conversationId };
  const local = h.pa.context({ id: agent.conversationId, agentId: agent.id });
  assert.match(local.system, /Issue title · https:\/\/github\.com\/fixture\/repo\/issues\/7/);
  assert.match(local.system, /PR title · https:\/\/github\.com\/fixture\/repo\/pull\/8/);
  assert.equal(local.privateMemory, true, "scoped GitHub memory is private to the local agent turn");
  assert.doesNotMatch(h.pa.context({ id: agent.conversationId, agentId: agent.id }, { hosted: true }).system, /fixture\/repo/);
  assert.equal(h.pa.context({ id: agent.conversationId, agentId: "other-agent" }), null);
  bound = null;
  assert.doesNotMatch(h.pa.context({ id: agent.conversationId, agentId: agent.id }).system, /fixture\/repo/);
});

test("Prime always exists and can't be removed; new agents get their own conversation", async () => {
  const h = harness();
  const snap = await h.pa.rpc("snapshot");
  assert.equal(snap.agents.length, 1);
  assert.equal(snap.agents[0].name, "Prime");
  await assert.rejects(h.pa.rpc("remove", { id: snap.agents[0].id }), /can't be removed/);
  const ops = await h.pa.rpc("save", { name: "Ops", role: "Keeps releases on track", instructions: "Be brief.", connectors: ["srv", "gone"], tools: ["knowledge.search", "made.up"] });
  assert.deepEqual(ops.connectors, ["srv"], "unknown connectors are dropped");
  assert.deepEqual(ops.tools, ["knowledge.search"], "unknown tools are dropped");
  const chat = h.state().conversations.find((c) => c.id === ops.conversationId);
  assert.equal(chat.agentId, ops.id);
  await assert.rejects(h.pa.rpc("save", { name: "ops" }), /already has that name/);
});

test("remember and forget work by typing in the agent's conversation; memory reaches local models only", async () => {
  const h = harness();
  const ops = await h.pa.rpc("save", { name: "Ops", connectors: ["srv"], tools: ["knowledge.search"] });
  const convo = { id: ops.conversationId, agentId: ops.id };
  assert.match(h.pa.command(convo, "remember that releases ship on Thursdays"), /I'll remember/);
  assert.equal(h.pa.command(convo, "what ships Thursday?"), null);
  assert.equal(h.pa.command({ id: "x" }, "remember this"), null, "plain conversations are untouched");
  const local = h.pa.context(convo);
  assert.match(local.system, /releases ship on Thursdays/);
  assert.deepEqual(local.builtin, ["knowledge.search"]);
  assert.equal(local.extra[0].who.agentName, "Ops");
  assert.equal(local.extra[0].who.conversationId, ops.conversationId);
  const hosted = h.pa.context(convo, { hosted: true });
  assert.doesNotMatch(hosted.system, /Thursdays/);
  assert.deepEqual([hosted.builtin, hosted.extra], [[], []]);
  assert.match(h.pa.command(convo, "forget thursdays"), /Forgotten \(1 note\)/);
});

test("Prime checks in once a day after its hour, with approvals first, and not in quiet hours", async () => {
  const h = harness({ at: "2026-11-29T07:30:00" });
  const ops = await h.pa.rpc("save", { name: "Ops" });
  h.set((s) => {
    s.conversations.find((c) => c.id === ops.conversationId).messages.push({ role: "assistant", content: "Drafted the release notes.", created: "2026-11-29T07:00:00.000Z" });
    s.mcpConnectors.pending = [{ id: "p", status: "waiting" }];
  });
  assert.deepEqual(await h.pa.tick(), [], "7:30 is still quiet hours");
  h.at("2026-11-29T09:05:00");
  assert.deepEqual(await h.pa.tick(), ["check-in"]);
  const prime = h.state().personalAgents.agents.find((a) => a.primary);
  const msg = h.state().conversations.find((c) => c.id === prime.conversationId).messages.at(-1);
  assert.equal(msg.kind, "agent-check-in");
  assert.match(msg.content, /^Here's where things stand:\n• Waiting for your approval: 1 item/);
  assert.match(msg.content, /Ops: 1 new message\. Latest: Drafted the release notes/);
  assert.equal(h.notes.length, 1);
  h.at("2026-11-29T15:00:00");
  assert.deepEqual(await h.pa.tick(), [], "once a day");
});

test("daily tasks run once a day through the agent's conversation", async () => {
  const h = harness({ at: "2026-11-29T11:00:00" });
  const ops = await h.pa.rpc("save", { name: "Ops", task: { text: "Summarize open PRs", hour: 10 } });
  await h.pa.rpc("setCheckIn", { enabled: false, hour: 9 });
  assert.deepEqual(await h.pa.tick(), ["task:Ops"]);
  assert.deepEqual(h.sent, [[ops.conversationId, "Daily task: Summarize open PRs"]]);
  assert.deepEqual(await h.pa.tick(), []);
});

test("the check-in uses the local model when one is running", async () => {
  const runner = { complete: async (messages) => { assert.match(messages[1].content, /Finished room goals: Ship notes/); return "All quiet. Notes shipped. What's next?"; } };
  const h = harness({ runner });
  h.set((s) => s.roomGoals.push({ status: "completed", objective: "Ship notes", completedAt: "2026-11-29T09:00:00Z" }));
  const out = await h.pa.rpc("checkIn");
  assert.equal(out.text, "All quiet. Notes shipped. What's next?");
});
