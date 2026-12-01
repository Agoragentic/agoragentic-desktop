"use strict";
const assert = require("node:assert/strict");
const { createMarket, MARKETPLACE_ORIGIN } = require("../src/market.cjs");

function response(body, ok = true, status = 200) {
  return { ok, status, text: async () => JSON.stringify(body) };
}

async function run() {
  const calls = [];
  const market = createMarket({
    getToken: async () => "secret",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.includes("/api/listings"))
        return response({ capabilities: [{ id: "cap1" }] });
      if (url.includes("/api/commerce/quotes"))
        return response({
          quote: {
            quote_id: "q1",
            quoted_price_usdc: 0.2,
            execution_ready: true,
            capability: { id: "cap1", name: "summarize" },
          },
        });
      if (url.includes("/api/commerce/procurement/check"))
        return response({
          procurement_check: { decision: { status: "allowed", allowed: true } },
        });
      if (url.endsWith("/api/execute"))
        return response({ invocation_id: "i1", status: "completed" });
      return response({ ok: true });
    },
  });

  await market("discover");
  assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.match(calls[0].url, new RegExp(`${MARKETPLACE_ORIGIN}/api/listings`));
  await Promise.all([
    market("quote", {
      capability_id: "cap1",
      input: { nested: { b: 2, a: 1 } },
      idempotency_key: "same",
    }),
    market("quote", {
      capability_id: "cap1",
      input: { nested: { b: 2, a: 1 } },
      idempotency_key: "same",
    }),
  ]);
  assert.equal(calls.filter((call) => call.url.includes("/quotes")).length, 1);
  await market("procurement", { quote_id: "q1" });
  await market("procurement", {
    quote_id: "q1",
    quote: {
      capability: { name: "summarize", id: "cap1" },
      execution_ready: true,
      quoted_price_usdc: 0.2,
      quote_id: "q1",
    },
  });
  await market("execute", { quote_id: "q1" });
  await assert.rejects(
    () => market("execute", { quote_id: "unknown", input: {} }),
    /not locked/,
  );
  assert.equal(calls.at(-1).options.redirect, "error");
  assert.equal(
    calls.some(
      (call) => call.options.headers.Authorization === "Bearer secret",
    ),
    true,
  );
  console.log("market tests passed");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
