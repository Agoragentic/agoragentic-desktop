"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { endpoint, runPiTurn } = require("../src/pi-runtime.cjs");

test("Pi accepts only local OpenAI-compatible endpoints", () => {
  assert.equal(endpoint("http://127.0.0.1:1234/v1"), "http://127.0.0.1:1234/v1");
  assert.equal(endpoint("http://127.0.0.1:10100/inference/v1"), "http://127.0.0.1:10100/inference/v1");
  assert.equal(endpoint("http://127.0.0.1:10100/inference/v1/"), "http://127.0.0.1:10100/inference/v1");
  assert.equal(endpoint("https://example.com/v1"), null);
  assert.equal(endpoint("http://127.0.0.1:1234/v1?x=1"), null);
  assert.equal(endpoint("http://127.0.0.1:1234"), null);
});

test("Pi rejects unsafe or excessive tool descriptors before loading SDK", async () => {
  await assert.rejects(() => runPiTurn({ endpoint: "http://127.0.0.1:1234/v1", model: "m", descriptors: [{ name: "fs.read" }] }), /executor/);
  await assert.rejects(() => runPiTurn({ endpoint: "http://127.0.0.1:1234/v1", model: "m", descriptors: [{ name: "bad name" }], execute: async () => null }), /Invalid/);
});

for (const base of ["/v1", "/inference/v1"]) test("actual Pi loop preserves the " + base + " tool-call route", async (t) => {
  await import("@earendil-works/pi-agent-core");
  const requests = [];
  let n = 0;
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url: String(url), body: JSON.parse(options.body) });
    n++;
    const events = n === 1 ? [
      { id: "x", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "knowledge__dot__read", arguments: JSON.stringify({ q: "hello" }) } }] }, finish_reason: null }] },
      { id: "x", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ] : [
      { id: "y", choices: [{ index: 0, delta: { role: "assistant", content: "Done" }, finish_reason: null }] },
      { id: "y", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ];
    const body = events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n";
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const calls = [];
  const activity = [];
  const out = await runPiTurn({ endpoint: "http://127.0.0.1:1234" + base, model: "local", messages: [{ role: "user", content: "Read" }], descriptors: [{ name: "knowledge.read", description: "Read knowledge", parameters: { type: "object", properties: { q: { type: "string" } } } }], execute: async (name, args) => { assert.equal(activity.at(-1).status, "started"); calls.push([name, args]); return "knowledge result"; }, onToolActivity: e => activity.push(e), activityRunId: "pi-test", fetchImpl });
  assert.equal(out.text, "Done");
  assert.deepEqual(calls, [["knowledge.read", { q: "hello" }]]);
  assert.deepEqual(out.tools, ["knowledge.read"]);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(request => request.url === "http://127.0.0.1:1234" + base + "/chat/completions"));
  assert.deepEqual(activity.map(e => e.status), ["started", "completed"]);
  assert.equal(activity[0].runId, "pi-test");
  assert.equal(out.receipts[0].status, "completed");
});
