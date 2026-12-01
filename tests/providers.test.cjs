"use strict";
const assert = require("node:assert/strict");
const { createProviders } = require("../src/providers.cjs");

function fake(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

async function run() {
  const keys = {
    openai: "oa-key",
    anthropic: "an-key",
    gemini: "ge-key",
    openrouter: "or-key",
  };
  const calls = [];
  const providers = createProviders({
    getKey: (id) => keys[id] || "",
    setKey: (id, value) => {
      keys[id] = value;
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.includes("generativelanguage"))
        return options.method === "POST"
          ? fake({
              candidates: [{ content: { parts: [{ text: "gemini reply" }] } }],
            })
          : fake({ models: [{ name: "models/gemini-2.0-flash" }] });
      if (url.includes("anthropic"))
        return options.method === "POST"
          ? fake({ content: [{ type: "text", text: "anthropic reply" }] })
          : fake({ data: [{ id: "claude-3-7-sonnet" }] });
      if (url.includes("openrouter"))
        return options.method === "POST"
          ? fake({ choices: [{ message: { content: "router reply" } }] })
          : fake({ data: [{ id: "openai/gpt-4o-mini" }] });
      return options.method === "POST"
        ? fake({ choices: [{ message: { content: "openai reply" } }] })
        : fake({ data: [{ id: "gpt-4o-mini" }] });
    },
  });
  assert.equal(
    (await providers.rpc("list")).find((p) => p.id === "openai").hasKey,
    true,
  );
  assert.deepEqual(await providers.rpc("models", { provider: "gemini" }), [
    "gemini-2.0-flash",
  ]);
  assert.equal(
    await providers.complete({
      provider: "openai",
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
    }),
    "openai reply",
  );
  assert.equal(
    await providers.complete({
      provider: "anthropic",
      model: "claude-3-7-sonnet",
      messages: [
        { role: "system", content: "be concise" },
        { role: "user", content: "hi" },
      ],
    }),
    "anthropic reply",
  );
  assert.equal(
    await providers.complete({
      provider: "gemini",
      model: "gemini-2.0-flash",
      messages: [{ role: "user", content: "hi" }],
    }),
    "gemini reply",
  );
  assert.equal(
    await providers.complete({
      provider: "openrouter",
      model: "openai/gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
    }),
    "router reply",
  );
  const anthropic = calls.find((call) => call.url.endsWith("/messages"));
  assert.equal(anthropic.options.headers["x-api-key"], "an-key");
  assert.equal(anthropic.options.headers.Authorization, undefined);
  assert.equal(
    calls.every((call) => call.options.redirect === "error"),
    true,
  );
  await providers.rpc("setKey", { provider: "openai", key: "" });
  assert.equal(
    (await providers.rpc("list")).find((p) => p.id === "openai").hasKey,
    false,
  );
  await assert.rejects(
    () =>
      providers.complete({
        provider: "openai",
        model: "gpt",
        messages: [{ role: "user", content: "x" }],
      }),
    /API key is required/,
  );
  console.log("provider tests passed");
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
