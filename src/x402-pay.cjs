"use strict";
const crypto = require("node:crypto");
const { approvalExpired } = require("./mcp-connectors.cjs");

const USDC = {
  "eip155:8453": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  "eip155:84532": "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
};
const V1_NAMES = { base: "eip155:8453", "base-sepolia": "eip155:84532" };
const NETWORK_NAMES = { "eip155:8453": "Base", "eip155:84532": "Base Sepolia (test)" };
const DEFAULT_LIMITS = Object.freeze({ perPaymentUsd: 1, monthlyUsd: 10 });
const ADDRESS = /^0x[a-f0-9]{40}$/i;
const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const monthKey = (iso) => String(iso).slice(0, 7);
const validAddress = (value) => ADDRESS.test(String(value || "")) && !/^0x0{40}$/i.test(String(value));
function microsFromUsd(value, label = "amount") {
  const text = String(value ?? "").trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(text)) throw Error(`Invalid ${label}.`);
  const [whole, fraction = ""] = text.split(".");
  const micros = BigInt(whole) * 1000000n + BigInt((fraction + "000000").slice(0, 6));
  if (micros <= 0n) throw Error(`Invalid ${label}.`);
  return micros;
}
const usdFromMicros = (value) => Number(value) / 1e6;
const txHash = (value) => /^0x[a-f0-9]{64}$/i.test(String(value || ""));

function createX402({ wallet, getState, updateState, trustCheck = async () => null,
  queueApproval = () => null, usage = null, fetchImpl = globalThis.fetch,
  now = () => Date.now(), allowed = null, riskFork = null } = {}) {
  const read = () => getState().wallet || {};
  const limits = () => ({ ...DEFAULT_LIMITS, ...(read().limits || {}) });
  const budgetFor = (id) => id ? read().agentBudgets?.[id] || null : null;
  const defaultAllowed = (id) => !id || Boolean(getState().personalAgents?.agents?.find((a) => a.id === id)?.tools?.includes("wallet.pay"));
  const isAllowed = (id) => typeof allowed === "function" ? allowed(id) : defaultAllowed(id);
  const postRequest = Symbol("approved POST request");
  const postCharge = Symbol("approved POST charge");
  const month = () => monthKey(new Date(now()).toISOString());
  const activeRecords = (m = month()) => [...(read().payments || []), ...(read().paymentReservations || [])]
    .filter((p) => monthKey(p.at || p.createdAt || "") === m && ["reserved", "unknown", "submitted", "paid"].includes(p.status));
  const recordMicros = p => BigInt(p.amountMicros || Math.round(Number(p.amountUsd || 0) * 1e6));
  const spentMicros = (m = month(), agentId = null, excludeId = null) => activeRecords(m).filter((p) => (!agentId || p.agentId === agentId) && p.id !== excludeId)
    .reduce((total, p) => total + recordMicros(p), 0n);
  const limitMicros = (value, label, max, allowZero = false) => {
    const text = String(value ?? "").trim();
    if (allowZero && text === "0") return 0n;
    const result = microsFromUsd(value, label);
    if (result > BigInt(max) * 1000000n) throw Error(`${label} is over its limit.`);
    return result;
  };
  const persist = (mutator) => updateState((state) => { state.wallet ??= {}; mutator(state.wallet); });
  persist((w) => { for (const row of w.paymentReservations || []) if (row.status === "submitted") { row.status = "unknown"; row.outcome = "unknown"; row.recoveredAt = new Date(now()).toISOString(); } });
  const safeBudget = (agentId, input) => {
    if (!agentId || !input || typeof input !== "object" || !validAddress(input.address) || !USDC[input.chain]) throw Error("Set a valid agent wallet budget.");
    const per = limitMicros(input.perPaymentUsd, "per-payment budget", 100, true);
    const monthly = limitMicros(input.monthlyUsd, "monthly budget", 1000, true);
    if (per > monthly) throw Error("The per-payment budget cannot exceed the monthly budget.");
    return { address: String(input.address), chain: String(input.chain), perPaymentUsd: usdFromMicros(per), monthlyUsd: usdFromMicros(monthly) };
  };
  const ensureAgent = (who) => {
    if (!who?.agentId) return null;
    if (!isAllowed(who.agentId)) throw Error("This agent is not currently allowed to use the wallet payment tool.");
    const budget = budgetFor(who.agentId);
    if (!budget || !validAddress(budget.address) || !USDC[budget.chain]) throw Error("This agent has no valid configured wallet budget.");
    return { agentId: who.agentId, budget };
  };
  function choose(paymentRequired) {
    for (const req of paymentRequired?.accepts || []) {
      const network = V1_NAMES[req.network] || req.network;
      if (req.scheme !== "exact" || !USDC[network] || String(req.asset || "").toLowerCase() !== USDC[network]) continue;
      let units; try { units = BigInt(req.amount ?? req.maxAmountRequired ?? "0"); } catch { continue; }
      const payTo = String(req.payTo || "");
      if (units <= 0n || units > BigInt(Number.MAX_SAFE_INTEGER) || !validAddress(payTo)) continue;
      return { req, network, amountMicros: units, amountUsd: usdFromMicros(units), payTo };
    }
    return null;
  }
  const makeReceipt = (pick, who, id, status, extra = {}) => ({ id, receipt_id: id,
    at: new Date(now()).toISOString(), url: who?.url || null, agentId: who?.agentId || null, agentName: who?.agentName || null, address: who?.address || null,
    intentFingerprint: who?.intentFingerprint || null, network: pick.network, amountMicros: String(pick.amountMicros), amountUsd: pick.amountUsd,
    payTo: pick.payTo, status, outcome: status, tx: null, ...extra });
  const reserve = (pick, who, agentInfo) => {
    const global = limits();
    const globalPer = limitMicros(global.perPaymentUsd, "per-payment limit", 100, true);
    const agentPer = agentInfo ? limitMicros(agentInfo.budget.perPaymentUsd, "per-payment budget", 100, true) : globalPer;
    const per = agentPer < globalPer ? agentPer : globalPer;
    const monthly = limitMicros(global.monthlyUsd, "monthly limit", 1000, true);
    const agentMonthly = agentInfo ? limitMicros(agentInfo.budget.monthlyUsd, "monthly budget", 1000, true) : monthly;
    if (pick.amountMicros > per) throw Error("Payment exceeds the configured per-payment limit.");
    if (spentMicros() + pick.amountMicros > monthly) throw Error("Payment exceeds the monthly wallet limit.");
    if (agentInfo && spentMicros(month(), agentInfo.agentId) + pick.amountMicros > agentMonthly) throw Error("Payment exceeds this agent's monthly wallet budget.");
    const id = "x402-" + String(now()).replace(/\D/g, "") + "-" + Math.random().toString(36).slice(2, 10);
    const row = makeReceipt(pick, { ...who, agentId: agentInfo?.agentId || null, address: agentInfo?.budget?.address || who?.address }, id, "reserved");
    persist((w) => { w.paymentReservations ??= []; w.paymentReservations.push(row); });
    return id;
  };
  const updateReservation = (id, patch) => persist((w) => { const row = (w.paymentReservations || []).find((r) => r.id === id); if (row) Object.assign(row, patch); });

  async function pay({ url, method = "GET", body, headers = {}, who = {}, approved = null, quoteOnly = false, stage = null, paymentRequired = null, signal } = {}) {
    signal?.throwIfAborted();
    const requestSignal = (ms) => {
      const timeout = AbortSignal.timeout(ms);
      return signal ? AbortSignal.any([signal, timeout]) : timeout;
    };
    if (!/^https?:\/\/\S+$/i.test(String(url || ""))) throw Error("Give a full address starting with https://.");
    method = String(method || "GET").toUpperCase();
    if (method !== "GET" && method !== "POST") throw Error("Choose GET or POST.");
    // Recover pending reservations at startup without loading the payment SDK.
    // Resolve every dependency before requests, approvals or reservations.
    const { x402Client, x402HTTPClient } = require("@x402/core/client");
    const { ExactEvmScheme } = require("@x402/evm");
    const { ExactEvmSchemeV1 } = require("@x402/evm/v1");
    let agentInfo = ensureAgent(who);
    if (agentInfo && approved?.address && String(approved.address).toLowerCase() !== agentInfo.budget.address.toLowerCase()) throw Error("The approved wallet address changed, so nothing was paid.");
    let intentKey;
    if (method === "POST") {
      const target = new URL(url);
      if (target.username || target.password || target.hash || target.href.length > 2048)
        throw Error("Use a POST address without credentials or a fragment, up to 2,048 characters.");
      if ((body != null && (typeof body !== "string" || body.length > 16000)) || Object.keys(headers).length)
        throw Error("Give at most 16,000 characters of POST text and no custom headers.");
      intentKey = crypto.createHash("sha256").update(JSON.stringify([target.href, body ?? null])).digest("hex");
      if (stage !== postRequest && stage !== postCharge) {
        const existing = (getState().mcpConnectors?.pending || []).find(row => row.intentKey === intentKey &&
          (["running", "unknown"].includes(row.status) || (row.status === "waiting" && !approvalExpired(row, now()))));
        if (existing?.status === "waiting" && existing.conversationId === who.conversationId && existing.agentId === (who.agentId || null))
          return { paid: 0, needsApproval: true, pendingId: existing.id, message: "This POST already has an approval card." };
        if (existing?.status === "waiting") return { paid: 0, refused: "This POST already has an approval in another conversation." };
        if (existing) return { paid: 0, effectStatus: "unknown", message: "This POST has an unresolved outcome. Check Desktop before retrying." };
        const pendingId = queueApproval({ serverId: "builtin:x402", serverName: "Wallet", tool: "request",
          args: { url, method, body: body ?? null }, intentKey, agentId: who.agentId, agentName: who.agentName, conversationId: who.conversationId });
        if (!pendingId) throw Error("A POST requires an explicit request approval in Desktop.");
        return { paid: 0, needsApproval: true, pendingId, message: "Approve this POST in Desktop before the address receives the request. Any requested charge will ask separately." };
      }
    }
    const init = { method, redirect: "error", headers: { ...headers }, ...(method === "POST" && body != null ? { body } : {}) };
    let required = paymentRequired;
    if (stage !== postCharge) {
      let first;
      try {
        first = await fetchImpl(url, { ...init, signal: requestSignal(30000) });
        signal?.throwIfAborted();
        if (first.status !== 402) {
          const responseBody = clip(await first.text(), 6000);
          signal?.throwIfAborted();
          return { status: first.status, paid: 0, body: responseBody };
        }
      } catch (error) {
        if (stage === postRequest) throw Object.assign(Error("The POST outcome is unknown. Check the destination before retrying."), { effectStatus: "unknown" });
        throw error;
      }
      try {
        const http = new x402HTTPClient(new x402Client());
        let bodyJson; try { bodyJson = await first.clone().json(); } catch { bodyJson = undefined; }
        signal?.throwIfAborted();
        required = http.getPaymentRequiredResponse((h) => first.headers.get(h), bodyJson);
        if (stage === postRequest && (!Array.isArray(required?.accepts) ||
            required.accepts.some(term => !term || typeof term !== "object" || Array.isArray(term))))
          throw Error("Invalid payment offer.");
      } catch (error) {
        if (stage === postRequest)
          throw Object.assign(Error("The POST was sent, but the payment request could not be read. Check the destination before retrying."), { effectStatus: "unknown" });
        throw error;
      }
    }
    const pick = choose(required); if (!pick) return { status: 402, paid: 0, refused: "This asks for a payment Desktop can't make: only nonzero USDC on Base is supported." };
    if (agentInfo && pick.network !== agentInfo.budget.chain) return { status: 402, paid: 0, ...pick, refused: "This agent's wallet budget does not match the requested network." };
    const connectedForOffer = wallet?.signer?.(pick.network);
    const connectedAddress = String(connectedForOffer?.address || "");
    const offer = { url, amountUsd: pick.amountUsd, payTo: pick.payTo, network: pick.network, networkName: NETWORK_NAMES[pick.network], address: validAddress(connectedAddress) ? connectedAddress : null };
    const globalPer = limitMicros(limits().perPaymentUsd, "per-payment limit", 100, true);
    const agentPer = agentInfo ? limitMicros(agentInfo.budget.perPaymentUsd, "per-payment budget", 100, true) : globalPer;
    const effectivePer = agentPer < globalPer ? agentPer : globalPer;
    if (effectivePer <= 0n) return { status: 402, paid: 0, ...offer, refused: "Wallet payments are paused by the configured limit." };
    if (pick.amountMicros > effectivePer) return { status: 402, paid: 0, ...offer, refused: "It costs $" + pick.amountUsd.toFixed(2) + ", over your limit of $" + usdFromMicros(effectivePer).toFixed(2) + " per payment." };
    if (quoteOnly) return { status: 402, paid: 0, ...offer, quote: true };
    if (approved) {
      let approvedMicros; try { approvedMicros = microsFromUsd(approved.amountUsd, "approved amount"); } catch { throw Error("The approval amount is invalid."); }
      if (!validAddress(approved.payTo) || !USDC[approved.network] || pick.payTo.toLowerCase() !== approved.payTo.toLowerCase() || pick.network !== approved.network || pick.amountMicros !== approvedMicros) throw Error("The price or recipient changed after approval (including the approved network or amount), so nothing was paid.");
    } else {
      const decision = stage !== postRequest && await trustCheck({ conversationId: who.conversationId, agentId: who.agentId, agentName: who.agentName, app: "Wallet", tool: "pay", description: "Pay $" + pick.amountUsd.toFixed(4) + " USDC to " + pick.payTo + " for " + url, args: { url, method, amount_usd: pick.amountUsd, pay_to: pick.payTo, network: NETWORK_NAMES[pick.network] }, signal }).catch(() => null);
      signal?.throwIfAborted();
      if (decision?.decision !== "allow") {
        const terms = stage === postRequest ? { ...required, accepts: [pick.req] } : null;
        let pendingId;
        try {
          if (terms && JSON.stringify(terms).length > 12000) throw Error("The payment offer is too large to approve.");
          pendingId = queueApproval({ serverId: "builtin:x402", serverName: "Wallet", tool: "pay",
            args: { url, method, body: body ?? null, amountUsd: pick.amountUsd, payTo: pick.payTo, network: pick.network,
              networkName: NETWORK_NAMES[pick.network], agentId: who.agentId || null,
              address: agentInfo?.budget?.address || (validAddress(connectedAddress) ? connectedAddress : null),
              ...(terms ? { paymentRequired: terms, requestApprovalId: who.approvalId } : {}) }, intentKey,
            agentId: who.agentId, agentName: who.agentName, conversationId: who.conversationId, why: decision?.reason || "" });
          if (!pendingId && terms) throw Error("The charge approval could not be queued.");
        } catch (error) {
          if (terms) throw Object.assign(Error("The POST was sent, but Desktop could not record its charge approval. Check the destination before retrying."), { effectStatus: "unknown" });
          throw error;
        }
        return { status: 402, paid: 0, ...offer, needsApproval: true, pendingId, message: "A charge approval card was added. After approval, your wallet app asks you to sign." };
      }
    }
    signal?.throwIfAborted();
    agentInfo = ensureAgent(who);
    const signer = wallet?.signer?.(pick.network, { signal }); if (!signer) throw Error("Connect your wallet in Settings → Wallet first.");
    const address = String(signer.address || "");
    if (!validAddress(address) || (agentInfo && (address.toLowerCase() !== agentInfo.budget.address.toLowerCase() || pick.network !== agentInfo.budget.chain))) return { status: 402, paid: 0, ...offer, refused: "The connected wallet does not match this agent's configured budget." };
    if (approved && (!approved.address || String(approved.address).toLowerCase() !== address.toLowerCase())) return { status: 402, paid: 0, ...offer, refused: "The approved wallet address is missing or changed; get a fresh quote." };
    const fingerprint = crypto.createHash("sha256").update(JSON.stringify({ agentId: who.agentId || null, address: address.toLowerCase(), network: pick.network, method, url, body: body ?? null, payTo: pick.payTo, amountMicros: String(pick.amountMicros) })).digest("hex");
    const prior = [...(read().payments || []), ...(read().paymentReservations || [])].find((row) => row.intentFingerprint === fingerprint && ["reserved", "submitted", "unknown"].includes(row.status));
    if (prior) return { status: 402, paid: 0, ...offer, outcome: "unknown", receipt_id: prior.id, refused: "This payment intent already has a held or unknown receipt; do not retry automatically." };
    let reservationId;
    try { reservationId = reserve(pick, { ...who, address, url, intentFingerprint: fingerprint }, agentInfo); }
    catch (error) { if (/limit|budget/i.test(String(error?.message || ""))) return { status: 402, paid: 0, ...offer, refused: error.message }; throw error; }
    updateReservation(reservationId, { status: "submitted", submittedAt: new Date(now()).toISOString() });
    let secondDispatched = false;
    try {
      signal?.throwIfAborted();
      if (agentInfo && !isAllowed(agentInfo.agentId)) { updateReservation(reservationId, { status: "unknown", outcome: "unknown" }); return { status: 402, paid: 0, ...offer, outcome: "unknown", receipt_id: reservationId, message: "Agent wallet permission was revoked before signing." }; }
      const client = new x402Client().register("eip155:*", new ExactEvmScheme(signer)).registerV1("base", new ExactEvmSchemeV1(signer)).registerV1("base-sepolia", new ExactEvmSchemeV1(signer));
      // Keep SDK spend controls enabled and bind its cap to this already checked exact offer.
      // The SDK's implicit $1 default otherwise contradicts an explicitly configured larger budget.
      client.setSpendControls({ maxAmountPerPayment: pick.amountUsd });
      const payload = await client.createPaymentPayload({ ...required, accepts: [pick.req] });
      signal?.throwIfAborted();
      let current = null;
      if (agentInfo) {
        try { current = ensureAgent(who); }
        catch { updateReservation(reservationId, { status: "unknown", outcome: "unknown" }); return { status: 402, paid: 0, ...offer, outcome: "unknown", receipt_id: reservationId, message: "Agent wallet permission or budget changed after signing; delivery was not attempted." }; }
      }
      const currentSigner = wallet?.signer?.(pick.network);
      if (signer.sessionKey !== undefined && signer.sessionKey !== currentSigner?.sessionKey)
        throw Error("Wallet session changed after signing; delivery was not attempted.");
      const currentAddress = String(currentSigner?.address || "");
      const currentGlobal = limitMicros(limits().perPaymentUsd, "per-payment limit", 100, true);
      const currentAgentPer = current ? limitMicros(current.budget.perPaymentUsd, "per-payment budget", 100, true) : currentGlobal;
      const currentPer = currentAgentPer < currentGlobal ? currentAgentPer : currentGlobal;
      const currentMonthly = limitMicros(limits().monthlyUsd, "monthly limit", 1000, true);
      if ((current && (current.budget.address.toLowerCase() !== address.toLowerCase() || current.budget.chain !== pick.network)) || !validAddress(currentAddress) || currentAddress.toLowerCase() !== address.toLowerCase() || pick.amountMicros > currentPer || spentMicros(month(), null, reservationId) + pick.amountMicros > currentMonthly || (current && spentMicros(month(), current.agentId, reservationId) + pick.amountMicros > limitMicros(current.budget.monthlyUsd, "monthly budget", 1000, true))) { updateReservation(reservationId, { status: "unknown", outcome: "unknown" }); return { status: 402, paid: 0, ...offer, outcome: "unknown", receipt_id: reservationId, message: "Wallet permission, budget, or account changed after signing; delivery was not attempted." }; }
      const paidHeaders = new x402HTTPClient(client).encodePaymentSignatureHeader(payload);
      signal?.throwIfAborted();
      secondDispatched = true;
      const second = await fetchImpl(url, { ...init, headers: { ...init.headers, ...paidHeaders }, signal: requestSignal(60000) });
      let settle = null; try { settle = new x402HTTPClient(client).getPaymentSettleResponse((h) => second.headers.get(h)); } catch {}
      const settlementValid = settle?.success === true && settle.network === pick.network && validAddress(settle.payer) && String(settle.payer).toLowerCase() === address.toLowerCase() && txHash(settle.transaction);
      const outcome = settlementValid ? "paid" : "unknown";
      const tx = settlementValid ? settle.transaction : null; const row = makeReceipt(pick, { ...who, address, url, intentFingerprint: fingerprint }, reservationId, outcome, { tx, httpStatus: second.status, resourceOutcome: second.ok ? "success" : "failed", settlement: settlementValid ? "provider-reported" : "unconfirmed", body: clip(await second.text(), 6000) });
      persist((w) => { w.paymentReservations = (w.paymentReservations || []).filter((r) => r.id !== reservationId); w.payments ??= []; w.payments.push(row); });
      usage?.record?.({ type: "purchase", provider: "x402", amountUsd: outcome === "paid" ? pick.amountUsd : 0, detail: url, agentName: who.agentName || null });
      return { status: second.status, paid: outcome === "paid" ? pick.amountUsd : 0, ...offer, tx, outcome, receipt_id: reservationId, body: row.body };
    } catch (error) {
      const refused = !secondDispatched && (error?.code === 4001 || /user (?:rejected|denied|cancelled|canceled)|signature (?:rejected|denied)|rejected (?:the )?request/i.test(String(error?.message || "")));
      updateReservation(reservationId, { status: refused ? "released" : "unknown", outcome: refused ? "released" : "unknown", error: clip(error?.message, 200) });
      if (approved && !refused)
        throw Object.assign(Error("The payment outcome is unknown. Check wallet receipt " + reservationId + " before retrying."), { effectStatus: "unknown" });
      throw error;
    }
  }
  function tools(who) { return [{ wire: "wallet_paid_fetch", label: "Wallet · paid request", description: "Open a web address that may ask for a small exact-USDC payment within this agent's configured wallet budget. POST needs request approval before it is sent. A payment requires wallet-app signing.", parameters: { type: "object", properties: { url: { type: "string" }, method: { type: "string", enum: ["GET", "POST"] }, body: { type: "string" } }, required: ["url"] }, execute: (a, signal) => pay({ url: a.url, method: a.method, body: a.body, who, signal }) }]; }
  async function runApproved(tool, args, who = {}) {
    // Local Risk Fork enforcement: the approved payment step is classified
    // before any wallet or network effect and bound to this approval.
    if (riskFork) {
      await riskFork.authorize({
        route: "mcp.tool_call",
        tool,
        args,
        identity: { agentId: who.agentId, conversationId: who.conversationId, runId: who.runId, approvalId: who.approvalId },
      });
    }
    const { url, method, body } = args;
    if (tool === "request" && method === "POST") {
      const r = await pay({ url, method, body, who, stage: postRequest });
      if (r.needsApproval) return "Sent the approved POST. The service requested a payment. Review the separate charge approval before resending.";
      return r.refused || "The approved POST received HTTP " + r.status + ". No charge was made.\n" + r.body;
    }
    if (tool !== "pay") throw Error("Unknown wallet step.");
    const isPost = String(method || "GET").toUpperCase() === "POST";
    if (isPost) {
      if (!args.paymentRequired || !args.requestApprovalId)
        throw Error("This POST approval has no initial request receipt. Request a new approval.");
      const parent = (getState().mcpConnectors?.pending || []).find(row => row.id === args.requestApprovalId);
      if (!parent || parent.status !== "completed" || parent.serverId !== "builtin:x402" || parent.tool !== "request" ||
        parent.agentId !== (who.agentId || null) || parent.conversationId !== (who.conversationId || null) ||
        parent.args?.method !== "POST" || parent.args.url !== url || parent.args.body !== body)
        throw Error("The initial POST has no matching completed request receipt. Check the destination before retrying.");
    }
    const approved = { payTo: args.payTo, network: args.network, amountUsd: args.amountUsd, address: args.address };
    const r = await pay({ url, method, body, who, approved, ...(isPost ? { stage: postCharge, paymentRequired: args.paymentRequired } : {}) });
    if (r.outcome === "unknown") {
      const message = r.refused || "Payment outcome is unknown; do not retry automatically. Receipt " + r.receipt_id + ".";
      return { effectStatus: "unknown", message };
    }
    return r.refused || "Paid $" + Number(r.paid).toFixed(4) + (r.tx ? " (transaction " + r.tx + ")" : "") + ". The page answered " + r.status + ":\n" + r.body;
  }
  async function rpc(action, p = {}) {
    if (action === "limits") return limits();
    if (action === "setLimits") { const per = limitMicros(p.perPaymentUsd, "per-payment limit", 100, true); const monthly = limitMicros(p.monthlyUsd, "monthly limit", 1000, true); if (per > monthly) throw Error("The per-payment limit cannot exceed the monthly limit."); persist((w) => { w.limits = { perPaymentUsd: usdFromMicros(per), monthlyUsd: usdFromMicros(monthly) }; }); return limits(); }
    if (action === "quote") return pay({ url: p.url, quoteOnly: true });
    if (action === "payNow") return pay({ url: p.url, approved: { payTo: p.payTo, network: p.network, amountUsd: p.amountUsd, address: p.address }, who: { agentName: "You", address: p.address } });
    if (action === "payments") {
      const window = month();
      const state = read(), caps = { ...DEFAULT_LIMITS, ...(state.limits || {}) };
      const held = new Map();
      let total = 0n;
      for (const p of activeRecords(window)) {
        const amount = recordMicros(p);
        total += amount;
        if (p.agentId) held.set(p.agentId, (held.get(p.agentId) || 0n) + amount);
      }
      const remaining = (limit, used) => {
        if (!Number.isFinite(Number(limit)) || Number(limit) < 0 || Number(limit) > 1000) return 0;
        const micros = BigInt(Math.round(Number(limit) * 1e6));
        return usdFromMicros(micros > used ? micros - used : 0n);
      };
      const globalRemaining = remaining(caps.monthlyUsd, total);
      return {
        payments: [...(state.payments || [])], reservations: [...(state.paymentReservations || [])],
        spentThisMonth: usdFromMicros(total), limits: caps, month: window,
        remainingThisMonth: globalRemaining,
        agentRemaining: Object.fromEntries(Object.entries(state.agentBudgets || {}).map(([id, b]) =>
          [id, Math.min(globalRemaining, remaining(b?.monthlyUsd, held.get(id) || 0n))])),
      };
    }
    throw Error("Unknown payments action.");
  }
  return { pay, tools, runApproved, rpc, choose };
}
module.exports = { createX402, USDC, DEFAULT_LIMITS };
