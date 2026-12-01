"use strict";
// x402: pay-per-request for web APIs (HTTP 402 Payment Required), in USDC on Base, from your own connected wallet.
// When a page or API answers 402, Desktop reads the price, checks it against your limits (per payment and per month),
// asks the trust check whether your own words asked for it (otherwise an approval card waits for you), and only then
// asks your wallet to sign the payment, which you approve again in the wallet app. Desktop holds no keys and never
// pays an amount, recipient or network you didn't see. Every payment is recorded with its receipt.
const { x402Client, x402HTTPClient } = require("@x402/core/client");
const { ExactEvmScheme } = require("@x402/evm");
const { ExactEvmSchemeV1 } = require("@x402/evm/v1");

// USDC (6 decimals) on the networks payments may use. Anything else can't be valued, so it's refused.
const USDC = {
  "eip155:8453": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  "eip155:84532": "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
};
const V1_NAMES = { base: "eip155:8453", "base-sepolia": "eip155:84532" };
const NETWORK_NAMES = { "eip155:8453": "Base", "eip155:84532": "Base Sepolia (test)" };
const DEFAULT_LIMITS = { perPaymentUsd: 1, monthlyUsd: 10 };
const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const monthKey = (iso) => String(iso).slice(0, 7);

function createX402({ wallet, getState, updateState, trustCheck = async () => null, queueApproval = () => null, usage = null, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  const read = () => getState().wallet || {};
  const limits = () => ({ ...DEFAULT_LIMITS, ...(read().limits || {}) });
  const spentThisMonth = () => { const m = monthKey(new Date(now()).toISOString()); return (read().payments || []).filter((p) => p.status === "paid" && monthKey(p.at) === m).reduce((t, p) => t + p.amountUsd, 0); };

  // The one option Desktop will pay: exact scheme, a known network, USDC, with its amount in dollars.
  function choose(paymentRequired) {
    for (const req of paymentRequired.accepts || []) {
      const network = V1_NAMES[req.network] || req.network;
      if (req.scheme !== "exact" || !USDC[network] || String(req.asset || "").toLowerCase() !== USDC[network]) continue;
      const units = BigInt(req.amount ?? req.maxAmountRequired ?? "0");
      return { req, network, amountUsd: Number(units) / 1e6, payTo: String(req.payTo || "") };
    }
    return null;
  }

  async function pay({ url, method = "GET", body, headers = {}, who = {}, approved = null, quoteOnly = false } = {}) {
    if (!/^https?:\/\/\S+$/i.test(String(url || ""))) throw Error("Give a full address starting with https://.");
    method = String(method || "GET").toUpperCase();
    const init = { method, headers: { ...headers }, ...(body != null && method !== "GET" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) };
    if (body != null && typeof body !== "string" && method !== "GET") init.headers["content-type"] ??= "application/json";
    const first = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(30000) });
    if (first.status !== 402) return { status: first.status, paid: 0, body: clip(await first.text(), 6000) };

    const http = new x402HTTPClient(new x402Client());
    let bodyJson; try { bodyJson = await first.clone().json(); } catch { bodyJson = undefined; }
    const required = http.getPaymentRequiredResponse((h) => first.headers.get(h), bodyJson);
    const pick = choose(required);
    if (!pick) return { status: 402, paid: 0, refused: "This asks for a payment Desktop can't make: only USDC on Base is supported." };
    const L = limits();
    const offer = { url, amountUsd: pick.amountUsd, payTo: pick.payTo, network: pick.network, networkName: NETWORK_NAMES[pick.network] };
    if (pick.amountUsd > L.perPaymentUsd) return { status: 402, paid: 0, ...offer, refused: "It costs $" + pick.amountUsd.toFixed(2) + ", over your limit of $" + L.perPaymentUsd.toFixed(2) + " per payment (Settings → Wallet)." };
    if (spentThisMonth() + pick.amountUsd > L.monthlyUsd) return { status: 402, paid: 0, ...offer, refused: "That would go over your monthly wallet limit of $" + L.monthlyUsd.toFixed(2) + "." };
    if (quoteOnly) return { status: 402, paid: 0, ...offer, quote: true };
    if (approved) {
      // An approved card pays only what was shown: same recipient and network, and no more than the approved amount.
      if (pick.payTo.toLowerCase() !== String(approved.payTo).toLowerCase() || pick.network !== approved.network || pick.amountUsd > Number(approved.amountUsd) + 1e-9)
        throw Error("The price or recipient changed after you approved it, so nothing was paid. Ask the agent to try again.");
    } else {
      const args = { url, method, amount_usd: pick.amountUsd, pay_to: pick.payTo, network: offer.networkName };
      const decision = await trustCheck({ conversationId: who.conversationId, agentId: who.agentId, agentName: who.agentName, app: "Wallet", tool: "pay", description: "Pay $" + pick.amountUsd.toFixed(4) + " USDC to " + pick.payTo + " for " + url, args }).catch(() => null);
      if (decision?.decision !== "allow") {
        const pendingId = queueApproval({ serverId: "builtin:x402", serverName: "Wallet", tool: "pay", args: { url, method, body: body ?? null, amountUsd: pick.amountUsd, payTo: pick.payTo, network: pick.network, networkName: offer.networkName }, agentId: who.agentId, agentName: who.agentName, conversationId: who.conversationId, why: decision?.reason || "" });
        return { status: 402, paid: 0, ...offer, needsApproval: true, pendingId, message: "This costs $" + pick.amountUsd.toFixed(4) + ". An approval card was added; tell the user what it's for. After they approve, their wallet app asks them to sign." };
      }
    }
    const signer = wallet.signer(pick.network);
    if (!signer) throw Error("Connect your wallet in Settings → Wallet first.");
    const client = new x402Client().register("eip155:*", new ExactEvmScheme(signer)).registerV1("base", new ExactEvmSchemeV1(signer)).registerV1("base-sepolia", new ExactEvmSchemeV1(signer));
    const payload = await client.createPaymentPayload({ ...required, accepts: [pick.req] });
    const paidHeaders = new x402HTTPClient(client).encodePaymentSignatureHeader(payload);
    const second = await fetchImpl(url, { ...init, headers: { ...init.headers, ...paidHeaders }, signal: AbortSignal.timeout(60000) });
    let settle = null; try { settle = new x402HTTPClient(client).getPaymentSettleResponse((h) => second.headers.get(h)); } catch {}
    const ok = second.ok;
    const record = { at: new Date(now()).toISOString(), url: clip(url, 300), amountUsd: pick.amountUsd, payTo: pick.payTo, network: pick.network, status: ok ? "paid" : "failed",
      tx: settle?.transaction || null, agentName: who.agentName || null, httpStatus: second.status };
    updateState((s) => { s.wallet ??= {}; s.wallet.payments = [record, ...(s.wallet.payments || [])].slice(0, 200); });
    usage?.record?.({ type: "purchase", provider: "x402", amountUsd: ok ? pick.amountUsd : 0, detail: url, agentName: who.agentName || null });
    return { status: second.status, paid: ok ? pick.amountUsd : 0, ...offer, tx: record.tx, body: clip(await second.text(), 6000) };
  }

  // Agent tool (opt-in per agent: "Pay for web requests from my wallet").
  function tools(who) {
    return [{ wire: "wallet_paid_fetch", label: "Wallet · paid request",
      description: "Open a web address that may ask for a small payment (x402, USDC on Base). Pays from the user's connected wallet only within their limits, and only what the user asked for; otherwise an approval card waits. The user also approves each payment in their wallet app.",
      parameters: { type: "object", properties: { url: { type: "string" }, method: { type: "string", enum: ["GET", "POST"] }, body: { type: "string" } }, required: ["url"] },
      execute: (a) => pay({ url: a.url, method: a.method, body: a.body, who }) }];
  }

  async function runApproved(tool, args) {
    if (tool !== "pay") throw Error("Unknown wallet step.");
    const r = await pay({ url: args.url, method: args.method, body: args.body, approved: { payTo: args.payTo, network: args.network, amountUsd: args.amountUsd } });
    return r.refused || ("Paid $" + Number(r.paid).toFixed(4) + (r.tx ? " (transaction " + r.tx + ")" : "") + ". The page answered " + r.status + ":\n" + r.body);
  }

  async function rpc(action, p = {}) {
    if (action === "limits") return limits();
    if (action === "setLimits") {
      const per = Number(p.perPaymentUsd), month = Number(p.monthlyUsd);
      if (!(per > 0 && per <= 100) || !(month > 0 && month <= 1000) || per > month) throw Error("Set a per-payment limit up to $100 and a monthly limit up to $1,000, with the monthly one the larger.");
      updateState((s) => { s.wallet ??= {}; s.wallet.limits = { perPaymentUsd: per, monthlyUsd: month }; });
      return limits();
    }
    // From Settings, you check a paid address's price, then pay exactly that (your wallet app asks you to sign).
    if (action === "quote") return pay({ url: p.url, quoteOnly: true });
    if (action === "payNow") return pay({ url: p.url, approved: { payTo: p.payTo, network: p.network, amountUsd: p.amountUsd }, who: { agentName: "You" } });
    if (action === "payments") return { payments: (read().payments || []).slice(0, 50), spentThisMonth: spentThisMonth(), limits: limits() };
    throw Error("Unknown payments action.");
  }
  return { pay, tools, runApproved, rpc, choose };
}

module.exports = { createX402, USDC, DEFAULT_LIMITS };
