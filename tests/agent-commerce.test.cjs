"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentCommerce } = require("../src/agent-commerce.cjs");
const { createUsage } = require("../src/usage.cjs");

function setup({ trust = "allow", providers, quotePrice = 0.25, procurement = "allowed" } = {}) {
  const state = { settings: {}, conversations: [{ id: "c", messages: [] }] };
  const calls = [], queued = [];
  const market = async (action, p) => {
    calls.push([action, p]);
    if (action === "match") return { task: p.task, matches: 2, providers: providers || [{ id: "cap_sum", name: "Summarizer", seller: "acme", price: 0.25, eligible: true, trust_grade: "A" }, { id: "cap_x", name: "Pricey", price: 9, eligible: true }] };
    if (action === "quote") return { quote: { quote_id: "q1", quoted_price_usdc: quotePrice, capability: { id: p.capability_id } } };
    if (action === "procurement_check") return { procurement_check: { decision: { status: procurement } } };
    if (action === "execute") return { status: "completed", result: "A short summary.", receipt_id: "rcpt_1", invocation_id: "inv_1", cost: quotePrice };
    if (action === "receipt") return { receipt_id: p.receipt_id, settlement: "settled" };
    throw Error("unexpected " + action);
  };
  const usage = createUsage({ getState: () => state, updateState: (f) => f(state) });
  const c = createAgentCommerce({ market, getState: () => state, updateState: (f) => f(state), usage,
    trustCheck: async () => ({ decision: trust, reason: trust === "ask" ? "you didn't ask to buy" : "" }), queueApproval: (p) => { queued.push(p); return "pend_1"; } });
  const tools = Object.fromEntries(c.tools({ agentId: "a", agentName: "Prime", conversationId: "c" }).map((t) => [t.wire, t.execute]));
  return { c, tools, calls, queued, state };
}

test("find previews providers and buys nothing", async () => {
  const { tools, calls } = setup();
  const r = await tools.market_find({ task: "summarize" });
  assert.equal(r.providers[0].name, "Summarizer"); assert.equal(r.providers[0].price_usdc, 0.25);
  assert.deepEqual(calls.map((x) => x[0]), ["match"]);
});

test("a purchase you asked for goes match → quote → procurement check → execute, and lands in Usage", async () => {
  const { tools, calls, state } = setup();
  const r = await tools.market_buy({ task: "summarize", input: { text: "long text" }, max_cost_usd: 0.5 });
  assert.equal(r.provider, "Summarizer"); assert.equal(r.cost_usdc, 0.25); assert.equal(r.receipt_id, "rcpt_1"); assert.match(r.output, /short summary/);
  assert.deepEqual(calls.map((x) => x[0]), ["match", "match", "quote", "procurement_check", "execute"].slice(1));
  const p = state.usage.events.find((e) => e.type === "purchase");
  assert.equal(p.receipt_id, "rcpt_1"); assert.equal(p.cost, 0.25); assert.equal(p.provider, "Summarizer");
});

test("without your words, a paid purchase becomes an approval card; approving runs it", async () => {
  const { c, tools, queued, calls } = setup({ trust: "ask" });
  const r = await tools.market_buy({ task: "summarize", max_cost_usd: 0.5 });
  assert.equal(r.needsApproval, true); assert.equal(queued[0].serverId, "builtin:market"); assert.equal(queued[0].why, "you didn't ask to buy");
  assert.deepEqual(calls.map((x) => x[0]), ["match"], "only a free price lookup before approval: nothing quoted or bought");
  assert.equal(queued[0].args.provider_id, "cap_sum"); assert.equal(queued[0].args.provider_name, "Summarizer");
  assert.match(await c.runApproved("buy", queued[0].args), /Bought "summarize" from Summarizer for \$0\.250 \(receipt rcpt_1\)/);
});

test("your budget is enforced before asking and against the actual quote", async () => {
  const { tools, c, calls } = setup();
  await assert.rejects(tools.market_buy({ task: "summarize", max_cost_usd: 5 }), /over your per-purchase cap of \$1\.00/);
  assert.equal(calls.length, 0);
  await c.rpc("setBudget", { perPurchase: 1, monthly: 0.3 });
  await tools.market_buy({ task: "summarize", max_cost_usd: 0.5 }); // $0.25 of $0.30
  await assert.rejects(tools.market_buy({ task: "summarize", max_cost_usd: 0.5 }), /over your limit of \$0\.30/);
  assert.equal((await c.rpc("budget")).spentThisMonth, 0.25);
});

test("no provider within the price, a quote above it, or a marketplace-side approval all stop the purchase safely", async () => {
  await assert.rejects(setup({ providers: [{ id: "x", name: "Pricey", price: 9, eligible: true }] }).tools.market_buy({ task: "t", max_cost_usd: 0.5 }), /No eligible provider/);
  await assert.rejects(setup({ quotePrice: 0.9 }).tools.market_buy({ task: "t", max_cost_usd: 0.5 }), /quoted \$0\.900, above the \$0\.500 limit/);
  const s = setup({ procurement: "approval_required" });
  const r = await s.tools.market_buy({ task: "t", max_cost_usd: 0.5 });
  assert.equal(r.status, "approval_required"); assert.ok(!s.calls.some((x) => x[0] === "execute"));
});
