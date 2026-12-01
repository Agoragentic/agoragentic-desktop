"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createChat } = require("../src/chat.cjs");

test("a local backup model answers when the subscription fails, and the reply says so", async () => {
  const state = { settings: { provider: "subscription", runtime: "codex", model: "gpt-5.6-sol" }, conversations: [{ id: "c", title: "New", updated: "x", messages: [] }] };
  const chat = createChat({ getState: () => state, updateState: (f) => f(state), engine: {}, providers: {},
    subscriptions: { complete: async () => { throw Error("Codex isn't signed in"); } },
    backupRunner: async () => ({ model: "qwen3-4b-q4km", complete: async () => "From the backup." }) });
  const c = await chat("send", { id: "c", text: "Explain DNS briefly" });
  const m = c.messages.at(-1);
  assert.equal(m.content, "From the backup.");
  assert.equal(m.model, "qwen3-4b-q4km");
  assert.match(m.backupFor, /signed in/);
});

test("without a backup the error still reaches you", async () => {
  const state = { settings: { provider: "subscription", runtime: "codex", model: "x" }, conversations: [{ id: "c", title: "New", updated: "x", messages: [] }] };
  const chat = createChat({ getState: () => state, updateState: (f) => f(state), engine: {}, providers: {},
    subscriptions: { complete: async () => { throw Error("boom"); } }, backupRunner: async () => null });
  await assert.rejects(chat("send", { id: "c", text: "Explain DNS briefly" }), /boom/);
});
