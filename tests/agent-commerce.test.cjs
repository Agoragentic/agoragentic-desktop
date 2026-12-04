"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentCommerce } = require("../src/agent-commerce.cjs");
const { createUsage } = require("../src/usage.cjs");
const { createMcpConnectors } = require("../src/mcp-connectors.cjs");
const { createMarket } = require("../src/market.cjs");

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

test("MCP marketplace approval preserves uncertain and externally pending effects", async () => {
  for (const expected of ["unknown", "awaiting-external-approval"]) {
    let state = { settings: {}, conversations: [{ id: "c", messages: [] }] };
    const store = {
      getState: () => structuredClone(state),
      updateState: fn => {
        const next = structuredClone(state);
        const result = fn(next);
        state = next;
        return result;
      },
    };
    const calls = [];
    const market = createMarket({
      getToken: async () => "synthetic-market-value",
      fetchImpl: async (url, init) => {
        const target = new URL(url);
        calls.push({ path: target.pathname, method: init.method, key: init.headers["Idempotency-Key"] });
        if (target.pathname === "/api/listings")
          return Response.json({ capabilities: [], providers: [{ id: "synthetic", name: "Fixture", price: 0.03 }] });
        if (target.pathname === "/api/commerce/quotes")
          return Response.json({ quote: { quote_id: "q-synthetic-" + calls.length, capability: { id: "synthetic" }, quoted_price_usdc: 0.03, execution_ready: true } });
        if (target.pathname === "/api/commerce/procurement/check")
          return Response.json({ decision: { status: "allowed" } });
        assert.equal(target.pathname, "/api/execute");
        if (trust === "allow") {
          const row = state.mcpConnectors.pending[0];
          assert.equal(row.authorization, "trusted-request");
          assert.ok(row.dispatchedAt);
          assert.match(row.quoteId, /^q-synthetic-/);
          assert.equal(row.providerId, "synthetic");
        }
        if (expected === "unknown") throw Error("Synthetic connection closed after dispatch");
        return Response.json({ status: "pending_approval", invocation_id: "synthetic-invocation" }, { status: 202 });
      },
    });
    let commerce, trust = "ask";
    const connectors = createMcpConnectors({
      ...store,
      builtins: { "builtin:market": (tool, args, who) => commerce.runApproved(tool, args, who) },
    });
    commerce = createAgentCommerce({
      ...store, market, queueApproval: connectors.queue, runAuthorized: connectors.runAuthorized,
      trustCheck: async () => ({ decision: trust, quote: "Summarize fixture" }),
      usage: createUsage(store),
    });
    const tool = commerce.tools({ agentId: "agent", agentName: "Fixture agent", conversationId: "c" }).find(row => row.wire === "market_buy");
    const input = { task: "Summarize fixture", input: { text: "synthetic" }, max_cost_usd: 0.05 };
    const hold = await tool.execute(input);
    const result = await connectors.rpc("approve", { pendingId: hold.pendingId });
    assert.equal(result.status, expected);
    assert.equal(store.getState().conversations[0].messages.at(-1).mcpCall.status, expected);
    assert.equal(calls.find(row => row.path === "/api/commerce/quotes").key, "desk-approval-" + hold.pendingId + "-q");
    assert.equal(calls.filter(row => row.path === "/api/execute").length, 1);
    assert.ok(!(store.getState().usage?.events || []).some(e => e.type === "purchase" && e.cost > 0));
    trust = "allow";
    await assert.rejects(tool.execute(input), /prior marketplace approval/);
    assert.equal(calls.filter(row => row.path === "/api/execute").length, 1);
    assert.equal((await connectors.rpc("reconcile", { pendingId: hold.pendingId, conversationId: "c", outcome: "not_performed" })).status, "reconciled");
    assert.equal(calls.filter(row => row.path === "/api/execute").length, 1);

    if (expected === "unknown") await assert.rejects(tool.execute(input), { effectStatus: "unknown" });
    else assert.equal((await tool.execute(input)).status, "approval_required");
    const trusted = store.getState().mcpConnectors.pending.find(row => row.authorization === "trusted-request");
    assert.equal(trusted.status, expected);
    assert.equal(trusted.trustQuote, "Summarize fixture");
    assert.equal(trusted.agentId, "agent");
    assert.equal(trusted.conversationId, "c");
    assert.equal(calls.filter(row => row.path === "/api/execute").length, 2);
    await assert.rejects(tool.execute(input), /prior marketplace approval/);
    assert.equal(calls.filter(row => row.path === "/api/execute").length, 2);
  }
});
