"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createChat } = require("../src/chat.cjs");
const { createProviders } = require("../src/providers.cjs");
const { createDesktopInference } = require("../src/desktop-inference.cjs");
const { readCompletionStream } = require("../src/inference-stream.cjs");

globalThis.fetch = async () => { throw Error("Unexpected network request in streaming test"); };

const messages = [{ role: "user", content: "Hello" }];
const packet = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const sse = value => "data: " + (typeof value === "string" ? value : JSON.stringify(value)) + "\r\n\r\n";
const complete = (text) => sse(packet({ content: text }, "stop")) + sse("[DONE]");

function responseStream() {
  let controller, cancelCount = 0;
  const body = new ReadableStream({
    start(next) { controller = next; },
    cancel() { cancelCount++; },
  });
  return {
    response: new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } }),
    send: chunk => controller.enqueue(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
    close: () => controller.close(),
    cancelled: () => cancelCount,
  };
}

function workspace(provider) {
  let state = {
    settings: { provider, model: "synthetic", endpoint: "http://127.0.0.1:1/v1" },
    desktopInference: { provider: "api", model: "synthetic", endpoint: "http://127.0.0.1:1/v1/chat/completions" },
    conversations: [{ id: "conversation", messages: [] }],
  };
  return {
    getState: () => structuredClone(state),
    updateState: fn => {
      const next = structuredClone(state);
      const output = fn(next);
      state = next;
      return output;
    },
  };
}

test("direct chat emits early text and commits only after the streamed terminal frame", async () => {
  const net = responseStream();
  const store = workspace("server");
  const events = [];
  let first, result;
  const firstDelta = new Promise(resolve => { first = resolve; });
  const chat = createChat({
    ...store,
    onText: event => { events.push(event); first(event); },
    fetchImpl: async (url, options) => {
      assert.equal(url, "http://127.0.0.1:1/v1/chat/completions");
      assert.equal(JSON.parse(options.body).stream, true);
      return net.response;
    },
  });
  const run = chat("send", { id: "conversation", text: "Hello" }).then(conversation => { result = conversation; });
  const firstChunk = Buffer.from(sse(packet({ content: "Hi 👋", reasoning_content: "private reasoning" })));
  const split = firstChunk.indexOf(Buffer.from("👋")) + 2;
  net.send(firstChunk.subarray(0, split));
  net.send(firstChunk.subarray(split));
  const event = await firstDelta;
  assert.equal(event.conversationId, "conversation");
  assert.equal(event.textDelta, "Hi 👋");
  assert.equal(event.revision, 1);
  assert.match(event.turnId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(store.getState().conversations[0].messages, []);
  assert.equal(result, undefined);
  net.send(complete(" there."));
  net.close();
  await run;
  assert.equal(result.messages.at(-1).content, "Hi 👋 there.");
  assert.equal(events.at(-1).turnId, event.turnId);
  assert.deepEqual(events.map(delta => delta.revision), [1, 2]);
});

test("streamed cancellation removes the response reader and never persists partial text", async () => {
  const net = responseStream();
  const store = workspace("server");
  let first;
  const firstDelta = new Promise(resolve => { first = resolve; });
  const events = [];
  const chat = createChat({
    ...store,
    onText: event => { events.push(event); first(); },
    fetchImpl: async () => net.response,
  });
  const run = chat("send", { id: "conversation", text: "Hello" });
  net.send(sse(packet({ content: "Partial" })));
  await firstDelta;
  await chat("cancel", { id: "conversation" });
  await assert.rejects(run, { name: "AbortError" });
  assert.equal(net.cancelled(), 1);
  assert.equal(events.length, 1);
  assert.deepEqual(store.getState().conversations[0].messages, []);
});

test("OpenAI-compatible hosted chat streams through the provider adapter and keeps usage", async () => {
  const net = responseStream();
  const store = workspace("openai");
  const costs = [], events = [];
  const providers = createProviders({
    getKey: () => "synthetic-provider-value",
    setKey: () => assert.fail("Unexpected provider key write"),
    onUsage: value => costs.push(value),
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      assert.equal(request.stream, true);
      assert.equal(request.stream_options.include_usage, true);
      assert.equal(options.redirect, "error");
      return net.response;
    },
  });
  const chat = createChat({ ...store, providers, onText: event => events.push(event) });
  const run = chat("send", { id: "conversation", text: "Hello" });
  net.send(sse(packet({ content: "Hosted answer." }, "stop")) +
    sse({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 5 } }) + sse("[DONE]"));
  net.close();
  const result = await run;
  assert.equal(result.messages.at(-1).content, "Hosted answer.");
  assert.equal(events.map(event => event.textDelta).join(""), result.messages.at(-1).content);
  assert.deepEqual(costs.map(({ inTokens, outTokens }) => [inTokens, outTokens]), [[12, 5]]);
});

test("Desktop Inference streams Chat Completions and accepts a one-request JSON fallback", async () => {
  for (const supportsStreaming of [true, false]) {
    const net = responseStream();
    const store = workspace("desktop-inference");
    const events = [];
    let requests = 0;
    const desktopInference = createDesktopInference({
      ...store,
      fetchImpl: async (_url, options) => {
        requests++;
        assert.equal(JSON.parse(options.body).stream, true);
        return supportsStreaming ? net.response : Response.json({ choices: [{ message: { content: "Same answer." } }] });
      },
    });
    const chat = createChat({ ...store, desktopInference, inferenceIdentity: desktopInference.identity, onText: event => events.push(event) });
    const run = chat("send", { id: "conversation", text: "Hello" });
    net.send(complete("Same answer."));
    net.close();
    const result = await run;
    assert.equal(result.messages.at(-1).content, "Same answer.");
    assert.equal(requests, 1);
    assert.equal(events.length, Number(supportsStreaming));
  }
});

test("an interrupted hosted stream never commits a fragment or starts a backup", async () => {
  const net = responseStream(), store = workspace("openai");
  let backups = 0, partials = 0;
  const providers = createProviders({
    getKey: () => "synthetic-provider-value",
    setKey: () => assert.fail("Unexpected provider key write"),
    fetchImpl: async () => net.response,
  });
  const chat = createChat({
    ...store, providers, onText: () => { partials++; },
    backupRunner: async () => { backups++; throw Error("Backup must not be attempted"); },
  });
  const run = chat("send", { id: "conversation", text: "Hello" });
  net.send(sse(packet({ content: "Incomplete" })));
  net.close();
  await assert.rejects(run, /disconnected before completing/);
  assert.equal(partials, 1);
  assert.equal(backups, 0);
  assert.deepEqual(store.getState().conversations[0].messages, []);
});

test("oversize and error streams are rejected without admitting misleading output", async () => {
  const oversize = responseStream();
  oversize.send(Buffer.alloc(2 * 1024 * 1024 + 1));
  const error = responseStream();
  error.send(sse({ error: { message: "synthetic internal details" } }));
  await assert.rejects(readCompletionStream(oversize.response), /stream is too large/);
  await assert.rejects(readCompletionStream(error.response), { message: "The model stopped streaming with an error." });
  assert.equal(oversize.cancelled(), 1);
  assert.equal(error.cancelled(), 1);
});
