"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const load = () => import(pathToFileURL(path.join(__dirname, "..", "ui", "settings-page.js")).href);

test("the Models section names the current chat model in plain words", async () => {
  const { modelSummary } = await load();
  assert.equal(modelSummary({ provider: "starter" }), "Included Qwen 2.5 · 0.5B (offline starter)");
  assert.equal(modelSummary({ provider: "library", model: "Qwen3 14B" }), "Downloaded · Qwen3 14B");
  assert.equal(modelSummary({ provider: "server", model: "llama", endpoint: "http://127.0.0.1:1234/v1" }), "Local server · llama at http://127.0.0.1:1234/v1");
  assert.equal(modelSummary({ provider: "openai", model: "gpt" }), "Hosted · openai / gpt");
  assert.equal(modelSummary({}), "Not set up");
});
