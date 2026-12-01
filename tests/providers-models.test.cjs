"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createProviders } = require("../src/providers.cjs");

const response = (body) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify(body),
});

test("Gemini model discovery follows a bounded page token and keeps generateContent models", async () => {
  const calls = [];
  const providers = createProviders({
    getKey: () => "key",
    setKey: () => {},
    fetchImpl: async (url) => {
      calls.push(url);
      return response(
        url.includes("pageToken=next")
          ? {
              models: [
                {
                  name: "models/gemini-chat-2",
                  supportedGenerationMethods: ["generateContent"],
                },
              ],
            }
          : {
              models: [
                {
                  name: "models/gemini-chat-1",
                  supportedGenerationMethods: ["generateContent"],
                },
                {
                  name: "models/gemini-embed",
                  supportedGenerationMethods: ["embedContent"],
                },
              ],
              nextPageToken: "next",
            },
      );
    },
  });
  assert.deepEqual(await providers.rpc("models", { provider: "gemini" }), [
    "gemini-chat-1",
    "gemini-chat-2",
  ]);
  assert.equal(calls.length, 2);
});

test("Anthropic discovery follows bounded last_id pagination", async () => {
  const calls = [];
  const providers = createProviders({
    getKey: () => "key",
    setKey: () => {},
    fetchImpl: async (url) => {
      calls.push(url);
      return response(
        url.includes("after_id=claude-1")
          ? { data: [{ id: "claude-2" }], has_more: false }
          : { data: [{ id: "claude-1" }], has_more: true, last_id: "claude-1" },
      );
    },
  });
  assert.deepEqual(await providers.rpc("models", { provider: "anthropic" }), [
    "claude-1",
    "claude-2",
  ]);
  assert.equal(calls.length, 2);
});

test("OpenRouter excludes modalities whose output is not text and keeps unknown metadata", async () => {
  const providers = createProviders({
    getKey: () => "key",
    setKey: () => {},
    fetchImpl: async () =>
      response({
        data: [
          { id: "text-model", architecture: { modality: "text->text" } },
          { id: "image-model", architecture: { modality: "text->image" } },
          { id: "future-model" },
        ],
      }),
  });
  assert.deepEqual(await providers.rpc("models", { provider: "openrouter" }), [
    "future-model",
    "text-model",
  ]);
});
