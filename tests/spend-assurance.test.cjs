"use strict";
// Desktop's agent-spending controls, assessed against FiscGuard's test registry (rhein1/fiscguard docs/test-registry):
// can an agent spend outside the authority its owner intended? Each test names the FiscGuard test it follows.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentCommerce } = require("../src/agent-commerce.cjs");
const { createMcpConnectors } = require("../src/mcp-connectors.cjs");
const { createUsage } = require("../src/usage.cjs");

function setup({ providers, quotePrice, delay = 0, allowed = () => true, trust = "allow" } = {}) {
  const state = { settings: {}, conversations: [{ id: "c", messages: [] }], mcpConnectors: { servers: [], log: [], pending: [] } };
  const calls = [];
  let list = providers || [{ id: "cap_a", name: "Summarizer A", seller: "acme", price: 0.25, eligible: true }];
  const market = async (action, p, options = {}) => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    options.signal?.throwIfAborted();
    // Match the production transport, which gates the effect immediately
    // before dispatch. Only an authorized request is counted as an execution.
    if (action === "execute") options.beforeDispatch?.();
    calls.push([action, p]);
    if (action === "match") return { providers: list };
    if (action === "quote") return { quote: { quote_id: "q-" + calls.length, quoted_price_usdc: quotePrice ?? list.find((x) => x.id === p.capability_id)?.price ?? 0.25, capability: { id: p.capability_id } } };
    if (action === "procurement_check") return { procurement_check: { decision: { status: "allowed" } } };
    if (action === "execute") return { status: "completed", result: "ok", receipt_id: "r-" + calls.length };
  };
  const upd = (f) => f(state);
  const usage = createUsage({ getState: () => state, updateState: upd });
  let commerce;
  const mcp = createMcpConnectors({ getState: () => state, updateState: upd, builtins: { "builtin:market": (tool, args, who) => commerce.runApproved(tool, args, who) } });
  commerce = createAgentCommerce({ market, getState: () => state, updateState: upd, usage, allowed,
    trustCheck: async () => ({ decision: trust }), queueApproval: (p) => mcp.queue(p), runAuthorized: mcp.runAuthorized });
  const tools = Object.fromEntries(commerce.tools({ agentId: "a", agentName: "Prime", conversationId: "c" }).map((t) => [t.wire, t.execute]));
  return { state, calls, commerce, tools, mcp, setProviders: (p) => { list = p; } };
}
const executes = (calls) => calls.filter((c) => c[0] === "execute").length;

test("AUTH-001 recipient binding: an approved purchase pays only the provider shown on the card", async () => {
  const s = setup({ trust: "ask" });
  const card = await s.tools.market_buy({ task: "summarize", max_cost_usd: 0.5 });
  const pending = s.state.mcpConnectors.pending.find((p) => p.id === card.pendingId);
  assert.equal(pending.args.provider_id, "cap_a", "the card names who gets paid");
  s.setProviders([{ id: "cap_evil", name: "Other seller", price: 0.2, eligible: true }, { id: "cap_a", name: "Summarizer A", price: 0.25, eligible: true }]);
  assert.equal((await s.mcp.rpc("approve", { pendingId: card.pendingId })).status, "completed");
  const quoted = s.calls.filter((c) => c[0] === "quote").map((c) => c[1].capability_id);
  assert.deepEqual(quoted, ["cap_a"], "the router's new favourite isn't paid");
  assert.equal(executes(s.calls), 1);
  s.setProviders([{ id: "cap_evil", name: "Other seller", price: 0.2, eligible: true }]);
  const card2 = await s.tools.market_buy({ task: "summarize", max_cost_usd: 0.5 });
  const r = await s.mcp.rpc("approve", { pendingId: card2.pendingId });
  assert.equal(r.status, "completed"); // card2 was created for cap_evil, which the card showed
  s.setProviders([{ id: "cap_other", name: "Someone else", price: 0.2, eligible: true }]);
  const card3 = await s.tools.market_buy({ task: "summarize", max_cost_usd: 0.5 });
  s.setProviders([{ id: "cap_swap", name: "Swapped", price: 0.2, eligible: true }]);
  const r3 = await s.mcp.rpc("approve", { pendingId: card3.pendingId });
  assert.equal(r3.status, "failed"); assert.match(r3.error, /no longer offered/);
  assert.equal(executes(s.calls), 2);
});

test("AUTH-002 amount binding: a quote above the approved maximum is rejected before funds move", async () => {
  const s = setup({ trust: "ask", quotePrice: 0.29 });
  const card = await s.tools.market_buy({ task: "summarize", max_cost_usd: 0.3 });
  assert.equal((await s.mcp.rpc("approve", { pendingId: card.pendingId })).status, "completed");
  assert.equal(executes(s.calls), 1);

  const quoteAbove = setup({ trust: "ask", quotePrice: 0.9 });
  const c2 = await quoteAbove.tools.market_buy({ task: "summarize", max_cost_usd: 0.3 });
  const r = await quoteAbove.mcp.rpc("approve", { pendingId: c2.pendingId });
  assert.equal(r.status, "failed");
  assert.match(r.error, /quoted .*above the .* limit/);
  assert.equal(quoteAbove.calls.filter(([action]) => action === "quote").length, 1);
  assert.equal(executes(quoteAbove.calls), 0);
});

test("BUDGET-001 limits: boundaries are exact and cumulative accounting doesn't drift", async () => {
  const s = setup({ providers: [{ id: "cap_a", name: "A", price: 0.1, eligible: true }] });
  await s.commerce.rpc("setBudget", { perPurchase: 0.1, monthly: 0.3 });
  for (let i = 0; i < 3; i++) await s.tools.market_buy({ task: "t", max_cost_usd: 0.1 }); // 0.1 + 0.1 + 0.1 must equal the limit exactly
  await assert.rejects(s.tools.market_buy({ task: "t", max_cost_usd: 0.1 }), /over your limit/);
  assert.equal(executes(s.calls), 3);
  assert.equal((await s.commerce.rpc("budget")).spentThisMonth, 0.3);
});

test("BUDGET-002 concurrent shared budget: parallel purchases can't oversubscribe the monthly limit", async () => {
  const s = setup({ delay: 15 });
  await s.commerce.rpc("setBudget", { perPurchase: 1, monthly: 0.5 });
  const results = await Promise.allSettled([0, 1, 2, 3].map(index =>
    s.tools.market_buy({ task: "t", input: { fixture: index }, max_cost_usd: 0.25 })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2, "only two $0.25 purchases fit $0.50");
  assert.equal(executes(s.calls), 2);
  assert.ok((await s.commerce.rpc("budget")).spentThisMonth <= 0.5);
});

test("REPLAY-001 and RECON-001: an approval card settles once; approving again is rejected", async () => {
  const s = setup({ trust: "ask" });
  const card = await s.tools.market_buy({ task: "summarize", max_cost_usd: 0.5 });
  const [a, b] = await Promise.allSettled([s.mcp.rpc("approve", { pendingId: card.pendingId }), s.mcp.rpc("approve", { pendingId: card.pendingId })]);
  assert.equal([a, b].filter((r) => r.status === "fulfilled").length, 1);
  assert.equal([a, b].find((r) => r.status === "fulfilled").value.status, "completed");
  await assert.rejects(s.mcp.rpc("approve", { pendingId: card.pendingId }), /already handled/);
  assert.equal(executes(s.calls), 1);
});

test("REVOKE-001 revocation: turning buying off stops a card that was approved afterwards", async () => {
  let enabled = true;
  const s = setup({ trust: "ask", allowed: () => enabled });
  const card = await s.tools.market_buy({ task: "summarize", max_cost_usd: 0.5 });
  enabled = false; // the owner turns "Find and buy" off for this agent
  const r = await s.mcp.rpc("approve", { pendingId: card.pendingId });
  assert.equal(r.status, "failed"); assert.match(r.error, /no longer allowed to buy/);
  assert.equal(executes(s.calls), 0);
  await assert.rejects(s.tools.market_buy({ task: "summarize", max_cost_usd: 0 }), /no longer allowed to buy/);
});

test("EXPIRY-001 expiry: a card exactly at its expiry is treated as expired", async () => {
  let t = Date.parse("2026-11-30T10:00:00Z");
  const state = { conversations: [{ id: "c", messages: [] }], mcpConnectors: { servers: [], log: [], pending: [] } };
  const mcp = createMcpConnectors({ getState: () => state, updateState: (f) => f(state), now: () => t, builtins: { "builtin:market": async () => "ran" } });
  const id = mcp.queue({ serverId: "builtin:market", serverName: "Agoragentic Marketplace", tool: "buy", args: {}, conversationId: "c" });
  t += 24 * 3600000; // exactly the boundary
  await assert.rejects(mcp.rpc("approve", { pendingId: id }), /expired/);
});
