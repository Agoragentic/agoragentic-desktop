"use strict";
const { isDeepStrictEqual } = require("node:util");
// Agentic commerce: your agents can find and buy work on the Agoragentic marketplace through its router.
//
// Find is a free preview (which providers would do a task, at what price). Buy goes through the same safe path as the
// Marketplace page (match → quote → the marketplace's own procurement check → quote-locked execute, idempotent, never
// retried when the outcome is unknown), with three guards first:
//   1. your Desktop budget: a per-purchase cap and a monthly limit (Settings → Usage), checked against the quote;
//   2. the trust check: a paid purchase runs only if your own words asked for it, with the amount you named;
//   3. otherwise an approval card in the chat, with the task, the maximum price and where the input goes.
// Every purchase is in Usage with its cost, provider and receipt.

const DEFAULT_BUDGET = { perPurchase: 1, monthly: 10 };
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const money = (v) => "$" + Number(v || 0).toFixed(Number(v) < 1 ? 3 : 2);

// Money is counted in whole micro-dollars so limits are exact (FiscGuard BUDGET-001): 0.1 + 0.1 + 0.1 is exactly 0.3.
const micros = (v) => Math.round((Number(v) || 0) * 1e6);

// `allowed(agentId)`: whether that agent may still buy (FiscGuard REVOKE-001: turning buying off stops pending spends).
function createAgentCommerce({ market, getState, updateState, trustCheck, queueApproval, usage,
  runAuthorized = (request, work) => work({ args: request.args, markDispatched() {} }),
  allowed = () => true, now = () => Date.now(), riskFork = null }) {
  const budget = () => ({ ...DEFAULT_BUDGET, ...(getState().settings?.marketBudget || {}) });
  let reserved = 0; // micro-dollars held by purchases in flight (FiscGuard BUDGET-002)
  function spentMicros() {
    const m = new Date(now()).toISOString().slice(0, 7);
    return (getState().usage?.events || []).reduce((t, e) => t + (e.type === "purchase" && e.at?.startsWith(m) ? micros(e.cost) : 0), 0);
  }
  const spentThisMonth = () => spentMicros() / 1e6;
  // The cap per purchase applies to the most an agent may pay; the monthly limit to what a quote actually costs,
  // counting purchases still in flight.
  function checkBudget(price, { monthly = true, ownReservation = 0 } = {}) {
    const b = budget(), p = micros(price), spent = spentMicros() + reserved - ownReservation;
    if (p > micros(b.perPurchase)) throw Error("That costs " + money(price) + ", over your per-purchase cap of " + money(b.perPurchase) + ". Raise it in Settings → Usage if you want agents to buy this.");
    if (monthly && spent + p > micros(b.monthly)) throw Error("That would take marketplace spending to " + money((spent + p) / 1e6) + " this month, over your limit of " + money(b.monthly) + " (Settings → Usage).");
  }
  const mayBuy = (agentId) => { if (agentId && !allowed(agentId)) throw Error("This agent is no longer allowed to buy on the marketplace."); };
  function assertUnheld({ task, input, agentId, approvalId }) {
    const held = (getState().mcpConnectors?.pending || []).find(row => row.id !== approvalId &&
      row.serverId === "builtin:market" && row.tool === "buy" && row.agentId === (agentId || null) &&
      ["running", "unknown", "awaiting-external-approval"].includes(row.status) && row.args?.task === task &&
      isDeepStrictEqual(row.args.input || {}, input));
    if (held) throw Object.assign(Error("A prior marketplace approval still holds this purchase. Verify its outcome before requesting another quote."), { effectStatus: "unknown" });
  }

  async function find({ task, max_cost_usd }) {
    const r = await market("match", { task, max_cost: max_cost_usd ?? null });
    const providers = (r.providers || []).slice(0, 6).map((p) => ({ id: p.id, name: p.name, seller: p.seller, category: p.category, price_usdc: p.price, eligible: p.eligible !== false, trust: p.trust_grade || null, success_rate: p.success_rate, avg_latency_ms: p.avg_latency_ms }));
    return { task: r.task || task, matches: r.matches ?? providers.length, providers, note: providers.length ? "Prices are per call in USDC. Buy with market_buy and a max_cost_usd at or above the price." : "No provider handles this task yet." };
  }

  // The purchase itself: match → quote → procurement check → execute. Throws with a clear reason at each guard.
  async function purchase({ task, input = {}, max_cost_usd, who = {}, signal, markDispatched, ...action }) {
    const hasProviderId = Object.hasOwn(action, "provider_id");
    const provider_id = hasProviderId ? action.provider_id ?? null : null;
    const agent_id = action.agent_id ?? null;
    delete action.provider_id;
    delete action.agent_id;
    signal?.throwIfAborted();
    const agentId = who.approvalId ? who.agentId : (agent_id || who.agentId);
    mayBuy(agentId);
    task = clean(task, 300);
    const maxCost = Number(max_cost_usd);
    if (!task) throw Error("Say what to buy (a task).");
    if (!(maxCost >= 0)) throw Error("Set max_cost_usd, the most this purchase may cost.");
    // Local Risk Fork enforcement: a purchase reached through a custom agent
    // tool must carry the same bound authorization as the approval card. The
    // approved paths pass riskForkAuthorized after their own gate. The argument
    // shape mirrors the stored approval row exactly so the hash binding holds.
    if (riskFork && agentId && !who.riskForkAuthorized) {
      const gateArgs = { task, input, max_cost_usd: maxCost, agent_id: agentId };
      if (hasProviderId) gateArgs.provider_id = provider_id;
      for (const key of ["provider_name", "seller", "price_usdc"]) {
        if (Object.hasOwn(action, key)) gateArgs[key] = action[key];
      }
      await riskFork.authorize({
        route: "mcp.tool_call",
        tool: "buy",
        args: gateArgs,
        identity: { agentId, conversationId: who.conversationId, runId: who.runId, approvalId: who.approvalId },
      });
    }
    const intent = { task, input, agentId, approvalId: who.approvalId };
    assertUnheld(intent);
    checkBudget(maxCost, { monthly: false });
    const matched = await market("match", { task, max_cost: maxCost }, { signal });
    signal?.throwIfAborted();
    // An approved card pays only the provider it showed (FiscGuard AUTH-001), never the router's new favourite.
    const provider = provider_id
      ? (matched.providers || []).find((p) => p.id === provider_id && p.eligible !== false && Number(p.price) <= maxCost)
      : (matched.providers || []).find((p) => p.eligible !== false && Number(p.price) <= maxCost);
    if (!provider && provider_id) throw Error("The provider you approved is no longer offered for " + money(maxCost) + " or less. Ask the agent again to get a fresh card.");
    if (!provider) throw Error("No eligible provider does \"" + task + "\" for " + money(maxCost) + " or less.");
    const key = who.approvalId ? "desk-approval-" + who.approvalId : "desk-" + (who.conversationId || "x").slice(0, 12) + "-" + now().toString(36);
    const quoted = await market("quote", { capability_id: provider.id, units: 1, input, idempotency_key: key + "-q" }, { signal });
    signal?.throwIfAborted();
    const quote = quoted.quote || quoted;
    const price = Number(quote.quoted_price_usdc);
    if (!(price <= maxCost)) throw Error(provider.name + " quoted " + money(price) + ", above the " + money(maxCost) + " limit.");
    checkBudget(price);
    const ownReservation = micros(price);
    reserved += ownReservation; // held until it's recorded, so parallel purchases see it
    try {
    const check = await market("procurement_check", { quote_id: quote.quote_id, idempotency_key: key + "-p" }, { signal });
    signal?.throwIfAborted();
    const status = check.procurement_check?.decision?.status || check.decision?.status;
    if (status === "approval_required") {
      usage?.record({ type: "purchase", task, provider: provider.name, cost: 0, result: "needs approval in your marketplace account", agentName: who.agentName || "" });
      return { status: "approval_required", provider: provider.name, price_usdc: price, message: "Your marketplace account requires approval for this purchase. Approve it at agoragentic.com, then ask again." };
    }
    const beforeDispatch = () => {
      signal?.throwIfAborted();
      assertUnheld(intent);
      mayBuy(agentId);
      checkBudget(price, { ownReservation });
    };
    beforeDispatch();
    const result = await market("execute", { quote_id: quote.quote_id, idempotency_key: key + "-x" }, { signal, beforeDispatch: () => {
      beforeDispatch();
      markDispatched?.({ quoteId: quote.quote_id, providerId: provider.id });
    } });
    if ([202, "pending_approval", "approval_required"].includes(result.status) || result.error === "pending_approval") {
      usage?.record({ type: "purchase", task, provider: provider.name, cost: 0, result: "needs approval in your marketplace account", agentName: who.agentName || "" });
      return { status: "approval_required", provider: provider.name, price_usdc: price, invocation_id: result.invocation_id || null,
        message: "The Marketplace still requires approval. Check the purchase in your marketplace account." };
    }
    const receiptId = result.receipt_id || result.receipt?.receipt_id || result.receipt?.id || null;
    const cost = Number(result.cost ?? result.cost_usdc ?? price) || 0;
    if ((price > 0 && !receiptId) || ["failed", "unknown", "pending"].includes(result.status))
      throw Object.assign(Error("Marketplace did not provide a confirmed purchase receipt. Check the destination before repeating it."), { effectStatus: "unknown" });
    try {
      usage?.record({ type: "purchase", task, provider: provider.name, seller: provider.seller || "", cost, receipt_id: receiptId, invocation_id: result.invocation_id || null, result: "bought", agentName: who.agentName || "" });
    } catch (error) {
      throw Object.assign(Error("Marketplace returned a result but Desktop could not save its purchase receipt. Check the destination before repeating it.", { cause: error }), { effectStatus: "unknown" });
    }
    return { status: result.status || "completed", provider: provider.name, seller: provider.seller, cost_usdc: cost, receipt_id: receiptId, invocation_id: result.invocation_id || null,
      output: typeof result.result === "string" ? result.result.slice(0, 6000) : JSON.stringify(result.result ?? result.output ?? null).slice(0, 6000) };
    } finally { reserved -= ownReservation; }
  }

  // Tools for an agent's turn.
  function tools(who) {
    return [
      { wire: "market_find", label: "Marketplace · find", description: "Find providers on the Agoragentic marketplace for a task (for example \"summarize\", \"weather\", \"translate\"), with their price per call in USDC. Free; buys nothing.",
        parameters: { type: "object", properties: { task: { type: "string" }, max_cost_usd: { type: "number" } }, required: ["task"] }, execute: (a) => find(a) },
      { wire: "market_buy", label: "Marketplace · buy", description: "Buy a task from the Agoragentic marketplace: the router picks a provider within max_cost_usd, runs it and returns the result and a receipt. Paid purchases need the user's request or approval and stay within their budget.",
        parameters: { type: "object", properties: { task: { type: "string" }, input: { type: "object" }, max_cost_usd: { type: "number" } }, required: ["task", "max_cost_usd"] },
        execute: async (a, signal) => {
          signal?.throwIfAborted();
          mayBuy(who.agentId);
          const args = { task: clean(a.task, 300), max_cost_usd: Number(a.max_cost_usd), input: a.input && typeof a.input === "object" ? a.input : {}, agent_id: who.agentId || null };
          assertUnheld({ ...args, agentId: who.agentId });
          checkBudget(args.max_cost_usd, { monthly: false }); // over the cap: say so before asking anyone
          let decision;
          if (args.max_cost_usd > 0) {
            decision = await trustCheck({ conversationId: who.conversationId, agentId: who.agentId, agentName: who.agentName, app: "Agoragentic Marketplace", tool: "buy", description: "Buy \"" + args.task + "\" for up to " + money(args.max_cost_usd), args, signal }).catch(() => null);
            signal?.throwIfAborted();
            if (decision?.decision !== "allow") {
              // The card names who gets paid and the price now; approving it pays only that provider.
              const offer = (await market("match", { task: args.task, max_cost: args.max_cost_usd }, { signal })).providers?.find((p) => p.eligible !== false && Number(p.price) <= args.max_cost_usd);
              signal?.throwIfAborted();
              if (!offer) throw Error("No eligible provider does that task for " + money(args.max_cost_usd) + " or less.");
              Object.assign(args, { provider_id: offer.id, provider_name: offer.name, seller: offer.seller || "", price_usdc: Number(offer.price) });
              const pendingId = queueApproval({ serverId: "builtin:market", serverName: "Agoragentic Marketplace", tool: "buy", args, agentId: who.agentId, agentName: who.agentName, conversationId: who.conversationId, why: decision?.reason || "" });
              return { needsApproval: true, pendingId, message: "Buying costs money, so it needs the user's approval. An approval card was added to the conversation; tell the user what you want to buy and the most it will cost." };
            }
          }
          return runAuthorized({ serverId: "builtin:market", serverName: "Agoragentic Marketplace", tool: "buy", args,
            agentId: who.agentId, agentName: who.agentName, conversationId: who.conversationId,
            authorization: decision ? "trusted-request" : "free-cap", trustQuote: decision?.quote },
          ({ args: boundArgs, approvalId, agentId = who.agentId, conversationId = who.conversationId, markDispatched }) =>
            purchase({ ...boundArgs, who: { ...who, agentId, conversationId, approvalId }, signal, markDispatched }));
        } },
      { wire: "market_receipt", label: "Marketplace · receipt", description: "Read the receipt for a marketplace purchase: provider, cost and settlement.",
        parameters: { type: "object", properties: { receipt_id: { type: "string" } }, required: ["receipt_id"] }, execute: (a) => market("receipt", { receipt_id: a.receipt_id }) },
    ];
  }

  // An approved card: the purchase runs now, with the same budget checks.
  async function runApproved(tool, args, who = {}) {
    if (tool !== "buy") throw Error("Unknown marketplace step.");
    if (who.approvalId && (args.agent_id || null) !== (who.agentId || null))
      throw Error("The approved marketplace agent changed.");
    // Local Risk Fork enforcement: the approved purchase is still classified
    // before any spend and bound to this approval, agent and conversation.
    if (riskFork) {
      await riskFork.authorize({
        route: "mcp.tool_call",
        tool,
        args,
        identity: { agentId: who.agentId, conversationId: who.conversationId, runId: who.runId, approvalId: who.approvalId },
      });
    }
    const r = await purchase({ ...args, who: { ...who, riskForkAuthorized: true } });
    if (r.status === "approval_required") return { effectStatus: "awaiting-external-approval", message: r.message };
    return "Bought \"" + args.task + "\" from " + r.provider + " for " + money(r.cost_usdc) + (r.receipt_id ? " (receipt " + r.receipt_id + ")" : "") + ".\n\n" + r.output;
  }

  async function rpc(action, p = {}) {
    if (action === "budget") return { ...budget(), spentThisMonth: spentThisMonth() };
    if (action === "setBudget") {
      const per = Number(p.perPurchase), mon = Number(p.monthly);
      if (!(per >= 0 && per <= 1000 && mon >= 0 && mon <= 10000)) throw Error("Enter a per-purchase cap up to $1,000 and a monthly limit up to $10,000.");
      updateState((s) => { s.settings.marketBudget = { perPurchase: Math.round(per * 100) / 100, monthly: Math.round(mon * 100) / 100 }; });
      return rpc("budget");
    }
    if (action === "purchases") return { purchases: (getState().usage?.events || []).filter((e) => e.type === "purchase").slice(-50).reverse() };
    throw Error("Unknown commerce action.");
  }
  return { tools, runApproved, rpc, find, purchase, checkBudget };
}

module.exports = { createAgentCommerce, DEFAULT_BUDGET };
