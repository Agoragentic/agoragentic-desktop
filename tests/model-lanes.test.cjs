"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createModelLanes, ruleRoute, parseRoute } = require("../src/model-lanes.cjs");

test("rules send obvious messages without asking a model", () => {
  assert.equal(ruleRoute("thanks!").lane, "quick");
  assert.equal(ruleRoute("Hello").lane, "quick");
  assert.equal(ruleRoute("Can you refactor this function to use async?").lane, "work");
  assert.equal(ruleRoute("```js\nconst a = 1\n```").lane, "work");
  assert.equal(ruleRoute("Traceback (most recent call last):\n  File x").lane, "work");
  assert.equal(ruleRoute("Compare Postgres and SQLite for this app").lane, "work");
  assert.equal(ruleRoute("x".repeat(800)).lane, "work");
  assert.equal(ruleRoute("what's the capital of France?"), null, "left to the Talk model");
});

test("the router's JSON is read strictly", () => {
  assert.deepEqual(parseRoute('{"lane":"quick","confidence":0.9}'), { lane: "quick", confidence: 0.9 });
  assert.deepEqual(parseRoute('Sure: {"lane":"work","confidence":2}'), { lane: "work", confidence: 1 });
  assert.equal(parseRoute("quick"), null);
  assert.equal(parseRoute('{"lane":"maybe","confidence":0.5}'), null);
});

function harness(answers) {
  let state = { settings: { provider: "starter" }, modelLanes: { enabled: true, talk: "starter" } };
  const calls = [];
  const talkEngine = { connect: async () => ({ endpoint: "http://talk/v1", model: "talk-model", token: "t" }), unload: async () => {}, stop() {} };
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body); calls.push(body);
    const content = typeof answers === "function" ? answers(body) : answers.shift();
    if (content instanceof Error) throw content;
    return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
  };
  const lanes = createModelLanes({ getState: () => state, updateState: (fn) => fn(state), talkEngine, library: {}, fetchImpl });
  return { lanes, calls, get state() { return state; } };
}

test("the Talk model decides unclear messages, and doubt goes to Work", async () => {
  const h = harness(['{"lane":"quick","confidence":0.92}', '{"lane":"quick","confidence":0.4}', '{"lane":"work","confidence":0.8}', "nonsense"]);
  assert.equal((await h.lanes.route("what's the capital of France?")).lane, "quick");
  const unsure = await h.lanes.route("is this a good idea?");
  assert.equal(unsure.lane, "work"); assert.match(unsure.reason, /wasn't sure/);
  assert.equal((await h.lanes.route("tell me about my inbox")).lane, "work");
  assert.equal((await h.lanes.route("hmm")).by, "fallback");
  assert.equal(h.calls[0].response_format.type, "json_object");
  assert.equal(h.calls[0].max_tokens, 30);
});

test("a failing Talk model sends everything to Work", async () => {
  const h = harness([new Error("down")]);
  const r = await h.lanes.route("what time zone is Tokyo in?");
  assert.equal(r.lane, "work"); assert.equal(r.by, "fallback");
});

test("Go deeper corrections make the router more cautious", async () => {
  const h = harness([]);
  const before = (await h.lanes.rpc("snapshot")).threshold;
  for (let i = 0; i < 3; i++) h.lanes.log({ lane: "work", corrected: true });
  const after = (await h.lanes.rpc("snapshot")).threshold;
  assert.ok(after > before, before + " → " + after);
  assert.ok(after <= 0.85);
});

test("lanes need a Talk model before they can be turned on", async () => {
  const h = harness([]);
  h.state.modelLanes = {};
  await assert.rejects(h.lanes.rpc("configure", { enabled: true }), /Talk model first/);
  await assert.rejects(h.lanes.rpc("configure", { talk: "not-downloaded" }), /Download/);
  const s = await h.lanes.rpc("configure", { talk: "starter", enabled: true });
  assert.equal(s.enabled, true); assert.equal(s.talk, "starter");
});

test("chat answers simple messages on the Talk lane and the rest on Work", async () => {
  const { createChat } = require("../src/chat.cjs");
  const quickAnswers = ['{"lane":"quick","confidence":0.95}', "Paris."];
  const h = harness((body) => (body.max_tokens === 30 ? quickAnswers.shift() : body.max_tokens === 450 ? quickAnswers.shift() : "?"));
  h.state.conversations = [{ id: "c1", title: "New", updated: "x", messages: [] }];
  h.state.settings = { provider: "server", endpoint: "http://127.0.0.1:1234/v1", model: "work-model" };
  const workCalls = [];
  const chat = createChat({ getState: () => h.state, updateState: (fn) => fn(h.state), lanes: h.lanes, engine: {}, providers: {},
    fetchImpl: async (url, opts) => { workCalls.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ choices: [{ message: { content: "A careful plan." } }] }) }; } });
  await chat("send", { id: "c1", text: "what's the capital of France?" });
  let m = h.state.conversations[0].messages;
  assert.equal(m.at(-1).lane, "quick"); assert.equal(m.at(-1).content, "Paris."); assert.equal(workCalls.length, 0);
  // Go deeper: the same question on the Work lane replaces the quick answer.
  await chat("send", { id: "c1", text: "what's the capital of France?", lane: "work", replaceLast: true });
  m = h.state.conversations[0].messages;
  assert.equal(m.length, 2); assert.equal(m.at(-1).lane, "work"); assert.equal(m.at(-1).content, "A careful plan.");
  assert.equal(workCalls[0].model, "work-model");
  assert.ok(h.state.modelLanes.log.some((e) => e.corrected));
  // A coding request skips the Talk model entirely.
  await chat("send", { id: "c1", text: "Please refactor this function to remove the bug" });
  assert.equal(h.state.conversations[0].messages.at(-1).lane, "work");
});
