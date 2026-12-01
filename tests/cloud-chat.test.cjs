"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createChat } = require("../src/chat.cjs");
const { createProviders } = require("../src/providers.cjs");

function localResponse(body) {
  return { ok: true, json: async () => body };
}
function harness({
  provider = "starter",
  confirmTransfer = async () => false,
  cloudReply = "cloud reply",
} = {}) {
  const state = {
    conversations: [
      {
        id: "c1",
        title: "New conversation",
        updated: "2026-01-01T00:00:00.000Z",
        messages: [],
      },
    ],
    settings: {
      provider,
      endpoint: "http://127.0.0.1:1234/v1",
      model: "cloud-model",
    },
  };
  let localCalls = 0;
  let cloudCalls = 0;
  const providers = {
    complete: async ({ provider: id, model, messages }) => {
      cloudCalls += 1;
      assert.equal(id, "openai");
      assert.equal(model, "cloud-model");
      assert.ok(messages.some((message) => message.content === "hello"));
      return cloudReply;
    },
  };
  const chat = createChat({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    engine: {
      connect: async () => ({
        endpoint: "http://127.0.0.1:9000/v1",
        model: "starter-model",
        token: "local",
      }),
    },
    providers,
    confirmTransfer,
    fetchImpl: async (_url, options) => {
      localCalls += 1;
      assert.equal(options.headers.Authorization, "Bearer local");
      return localResponse({
        choices: [{ message: { content: "local reply" } }],
      });
    },
  });
  return { chat, state, counts: () => ({ localCalls, cloudCalls }) };
}

test("same thread keeps messages local when cloud transfer is cancelled", async () => {
  const h = harness();
  await h.chat("send", { id: "c1", text: "hello" });
  h.state.settings.provider = "openai";
  await assert.rejects(
    () => h.chat("send", { id: "c1", text: "follow up" }),
    /stayed on this device/,
  );
  assert.equal(h.state.conversations[0].messages.length, 2);
  assert.deepEqual(h.counts(), { localCalls: 1, cloudCalls: 0 });
});
test("same thread sends recent context after explicit cloud consent", async () => {
  const h = harness({ confirmTransfer: async () => true });
  await h.chat("send", { id: "c1", text: "hello" });
  h.state.settings.provider = "openai";
  await h.chat("send", { id: "c1", text: "follow up" });
  assert.equal(h.state.conversations[0].messages.length, 4);
  assert.equal(h.state.conversations[0].messages.at(-1).content, "cloud reply");
  assert.deepEqual(h.counts(), { localCalls: 1, cloudCalls: 1 });
});
test("new cloud thread does not request transfer consent", async () => {
  const h = harness({
    confirmTransfer: async () => {
      throw new Error("consent should not be requested");
    },
  });
  await h.chat("send", { id: "c1", text: "local" });
  h.state.conversations.push({
    id: "c2",
    title: "New conversation",
    updated: "2026-01-01T00:00:00.000Z",
    messages: [],
  });
  h.state.settings.provider = "openai";
  await h.chat("send", { id: "c2", text: "hello" });
  assert.equal(h.state.conversations[1].messages.at(-1).content, "cloud reply");
  assert.deepEqual(h.counts(), { localCalls: 1, cloudCalls: 1 });
});
test("provider stubs use current API response shapes without leaking keys", async () => {
  let key;
  const calls = [];
  const providers = createProviders({
    getKey: () => key,
    setKey: (_id, value) => {
      key = value;
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify(
            url.endsWith("/models")
              ? { data: [{ id: "gpt-test" }] }
              : { choices: [{ message: { content: "ok" } }] },
          ),
      };
    },
  });
  await providers.rpc("setKey", { provider: "openai", key: "secret" });
  assert.deepEqual(await providers.rpc("models", { provider: "openai" }), [
    "gpt-test",
  ]);
  assert.equal(
    await providers.complete({
      provider: "openai",
      model: "gpt-test",
      messages: [{ role: "user", content: "hi" }],
    }),
    "ok",
  );
  assert.equal(calls[1].options.headers.Authorization, "Bearer secret");
});
