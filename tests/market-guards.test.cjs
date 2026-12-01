"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createMarket } = require("../src/market.cjs");

function fakeFetch(responses) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    const body = typeof next === "function" ? next(calls.at(-1)) : next;
    return {
      ok: true,
      status: body?.__status || 200,
      text: async () => JSON.stringify(body || {}),
    };
  };
  return { fetchImpl, calls };
}
const catalog = (availability = {}) => ({ capabilities: [], availability });
const quote = (input = { text: "ok" }) => ({
  quote: {
    quote_id: "q1",
    capability: { id: "cap1", category: "text", name: "Text" },
    quoted_price_usdc: 0.01,
    execution_ready: true,
  },
  input,
});
async function lockedMarket(responses, input = { text: "ok" }) {
  const fake = fakeFetch(responses);
  const market = createMarket({
    getToken: async () => "token",
    fetchImpl: fake.fetchImpl,
  });
  await market("quote", { capability_id: "cap1", input });
  return { market, calls: fake.calls };
}

test("execute refuses omitted procurement preflight", async () => {
  const { market } = await lockedMarket([catalog(), quote()]);
  await assert.rejects(
    () => market("execute", { quote_id: "q1" }),
    /procurement check/,
  );
});
test("denied procurement never reaches execute", async () => {
  const fake = fakeFetch([
    catalog(),
    quote(),
    { decision: { status: "denied", message: "hold" } },
  ]);
  const market = createMarket({
    getToken: async () => "token",
    fetchImpl: fake.fetchImpl,
  });
  await market("quote", { capability_id: "cap1", input: { text: "ok" } });
  await assert.rejects(() => market("procurement", { quote_id: "q1" }), /hold/);
  assert.equal(
    fake.calls.filter((call) => call.url.endsWith("/api/execute")).length,
    0,
  );
});
test("malformed or negative prices are rejected before locking", async () => {
  for (const price of ["abc", -1, null]) {
    const fake = fakeFetch([
      catalog(),
      {
        quote: {
          quote_id: "q1",
          capability: { id: "cap1" },
          quoted_price_usdc: price,
          execution_ready: true,
        },
      },
    ]);
    const market = createMarket({
      getToken: async () => "token",
      fetchImpl: fake.fetchImpl,
    });
    await assert.rejects(
      () => market("quote", { capability_id: "cap1" }),
      /price|Price/,
    );
  }
});
test("locked provider input cannot be changed", async () => {
  const { market } = await lockedMarket(
    [catalog(), quote(), { decision: { status: "allowed" } }],
    { text: "original" },
  );
  await market("procurement", {
    quote_id: "q1",
    input: { text: "changed" },
  }).catch((error) => assert.match(error.message, /immutable/));
});
test("platform hold blocks paid quote", async () => {
  const fake = fakeFetch([catalog({ status: "read_only" })]);
  const market = createMarket({
    getToken: async () => "token",
    fetchImpl: fake.fetchImpl,
  });
  await assert.rejects(
    () => market("quote", { capability_id: "cap1" }),
    /read-only/,
  );
  assert.equal(fake.calls.length, 1);
});
test("pending outcome can be retried with the same idempotency key", async () => {
  const fake = fakeFetch([
    catalog(),
    quote(),
    { decision: { status: "allowed" } },
    catalog(),
    { status: "pending_approval", approval_id: "a1" },
    catalog(),
    { status: "complete", invocation_id: "i1" },
  ]);
  const market = createMarket({
    getToken: async () => "token",
    fetchImpl: fake.fetchImpl,
  });
  await market("quote", { capability_id: "cap1" });
  await market("procurement", { quote_id: "q1" });
  const first = await market("execute", { quote_id: "q1" });
  const second = await market("execute", { quote_id: "q1" });
  assert.equal(first.status, "pending_approval");
  assert.equal(second.status, "complete");
  const executes = fake.calls.filter((call) =>
    call.url.endsWith("/api/execute"),
  );
  assert.equal(executes.length, 2);
  assert.equal(
    JSON.parse(executes[0].options.body).idempotency_key,
    JSON.parse(executes[1].options.body).idempotency_key,
  );
});
test("terminal and unknown outcomes do not repeat execution", async () => {
  const terminal = fakeFetch([
    catalog(),
    quote(),
    { decision: { status: "allowed" } },
    catalog(),
    { status: "complete" },
  ]);
  const done = createMarket({
    getToken: async () => "token",
    fetchImpl: terminal.fetchImpl,
  });
  await done("quote", { capability_id: "cap1" });
  await done("procurement", { quote_id: "q1" });
  await done("execute", { quote_id: "q1" });
  await assert.rejects(
    () => done("execute", { quote_id: "q1" }),
    /already complete/,
  );
  const unknown = fakeFetch([
    catalog(),
    quote(),
    { decision: { status: "allowed" } },
    catalog(),
    new Error("socket reset"),
  ]);
  const lost = createMarket({
    getToken: async () => "token",
    fetchImpl: unknown.fetchImpl,
  });
  await lost("quote", { capability_id: "cap1" });
  await lost("procurement", { quote_id: "q1" });
  await assert.rejects(
    () => lost("execute", { quote_id: "q1" }),
    /could not be confirmed/,
  );
  await assert.rejects(
    () => lost("execute", { quote_id: "q1" }),
    /outcome is unknown/,
  );
});
