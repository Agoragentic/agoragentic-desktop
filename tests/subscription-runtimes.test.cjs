"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { atLeast, RUNTIMES, createSubscriptionRuntimes } = require("../src/subscription-runtimes.cjs");

test("version minimums decide Update needed", () => {
  assert.equal(atLeast("codex-cli 0.152.0", RUNTIMES.codex.minimum), true);
  assert.equal(atLeast("0.99.9", RUNTIMES.codex.minimum), false);
  assert.equal(atLeast("2.1.181 (Claude Code)", RUNTIMES.claude.minimum), true);
  assert.equal(atLeast("1.9.0", RUNTIMES.claude.minimum), false);
  assert.equal(atLeast("garbage", "1.0.0"), false);
});

test("subscription picker gets a nonblocking snapshot while one coalesced discovery runs in parallel", async () => {
  let now = 1000, versionCalls = 0, active = 0, maxActive = 0;
  const runtimes = createSubscriptionRuntimes({
    now: () => now,
    candidatesImpl: (kind) => [kind + "-a", kind + "-b"],
    runImpl: async (exe, args) => {
      assert.deepEqual(args, ["--version"]);
      versionCalls++;
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 35));
      active--;
      return { code: 0, out: String(exe).startsWith("codex") ? "0.1.0\n" : "1.0.0\n", err: "" };
    },
  });
  const started = Date.now();
  const first = await runtimes.rpc("snapshot");
  assert.deepEqual(first.list.map((r) => [r.id, r.status]), [["codex", "checking"], ["claude", "checking"]]);
  assert.equal(first.checking, true);
  assert.ok(Date.now() - started < 25, "snapshot should not await CLI startup");

  const second = await runtimes.rpc("snapshot");
  assert.equal(second.checking, true);
  const list = await runtimes.discover();
  assert.equal(versionCalls, 4, "the two runtime probes should be coalesced");
  assert.ok(maxActive >= 2, "runtime version probes should overlap");
  assert.deepEqual(list.map((r) => r.status), ["update_needed", "update_needed"]);
  const cached = await runtimes.rpc("snapshot");
  assert.equal(cached.checking, false);
  assert.ok(cached.list.every((r) => !Object.hasOwn(r, "path")));

  now += 5 * 60 * 1000;
  const refreshed = await runtimes.rpc("snapshot");
  assert.equal(refreshed.checking, true);
  await runtimes.discover();
  assert.equal(versionCalls, 8);
});

test("an unhydrated snapshot keeps subscription rows visible while discovery runs", async () => {
  const runtimes = createSubscriptionRuntimes({ candidatesImpl: () => [] });
  const snapshot = await runtimes.rpc("snapshot");
  assert.equal(snapshot.checking, true);
  assert.deepEqual(snapshot.list.map((r) => [r.id, r.status]), [["codex", "checking"], ["claude", "checking"]]);
  assert.ok(snapshot.list.every((r) => r.models.length === 0 && /Checking/.test(r.message)));
  const list = await runtimes.discover();
  assert.deepEqual(list.map((r) => r.status), ["not_installed", "not_installed"]);
});

test("chat sends the turn through the subscription runtime, after asking to share an existing chat", async () => {
  const { createChat } = require("../src/chat.cjs");
  let state = { settings: { provider: "subscription", runtime: "codex", model: "gpt-5.6-sol", effort: "low" },
    conversations: [{ id: "c1", title: "New", updated: "x", messages: [] }, { id: "c2", title: "Old", updated: "x", lastProvider: "starter", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }] }] };
  const calls = [], confirms = [];
  const subscriptions = { complete: async (req) => { calls.push(req); return { text: "Routed.", model: req.model }; } };
  const chat = createChat({ getState: () => state, updateState: (fn) => fn(state), engine: {}, providers: {}, subscriptions,
    confirmTransfer: async (id, label) => { confirms.push(label); return false; } });
  await chat("send", { id: "c1", text: "What is a router?" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].runtime, "codex"); assert.equal(calls[0].model, "gpt-5.6-sol"); assert.equal(calls[0].effort, "low");
  assert.equal(calls[0].messages.at(-1).content, "What is a router?");
  assert.equal(state.conversations[0].messages.at(-1).content, "Routed.");
  assert.equal(state.conversations[0].lastProvider, "subscription:codex");
  // An existing local conversation asks before its history goes to the provider.
  await assert.rejects(chat("send", { id: "c2", text: "continue" }), /stayed on this device/);
  assert.match(confirms[0], /Codex \(your ChatGPT plan\)/);
  assert.equal(calls.length, 1);
});

test("an agent's own model answers only in that agent's chat", async () => {
  const { createChat } = require("../src/chat.cjs");
  const { createPersonalAgents } = require("../src/personal-agents.cjs");
  let state = { settings: { provider: "server", endpoint: "http://127.0.0.1:1234/v1", model: "local-default" }, conversations: [{ id: "plain", title: "Plain", updated: "x", messages: [] }] };
  const upd = (fn) => fn(state);
  const pa = createPersonalAgents({ getState: () => state, updateState: upd });
  const snap = await pa.rpc("snapshot");
  const ops = await pa.rpc("save", { name: "Ops", role: "Releases", tools: [] });
  await pa.rpc("setModel", { id: ops.id, model: { provider: "subscription", runtime: "codex", model: "gpt-5.6-terra", effort: "medium" } });
  await assert.rejects(pa.rpc("setModel", { id: ops.id, model: { provider: "bad provider!" } }), /Unknown model/);
  const opsChat = state.conversations.find((c) => c.agentId === ops.id);
  assert.ok(opsChat && snap.agents.length >= 1);
  const subCalls = [], localCalls = [];
  const chat = createChat({ getState: () => state, updateState: upd, engine: {}, providers: {}, agentModel: (c) => pa.modelFor(c), agentContext: (c, o) => pa.context(c, o),
    subscriptions: { complete: async (r) => { subCalls.push(r); return { text: "From Codex." }; } },
    fetchImpl: async (url, opts) => { localCalls.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ choices: [{ message: { content: "From local." } }] }) }; } });
  await chat("send", { id: opsChat.id, text: "Status?" });
  assert.equal(subCalls.length, 1); assert.equal(subCalls[0].model, "gpt-5.6-terra"); assert.equal(subCalls[0].effort, "medium");
  await chat("send", { id: "plain", text: "Hello there, general question" });
  assert.equal(localCalls.at(-1).model, "local-default");
  // Back to Default.
  await pa.rpc("setModel", { id: ops.id, model: null });
  assert.equal(pa.modelFor(opsChat), null);
});
