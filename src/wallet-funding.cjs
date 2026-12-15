"use strict";
const { CHAINS, addressOK } = require("./wallet-connect.cjs");
const { randomUUID } = require("node:crypto");
// Fixed read-only endpoints: no signer, transfer, approval or custody capability here.
const BASE_USDC_ADDRESS = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const BASE_SEPOLIA_USDC_ADDRESS = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const NETWORKS = Object.freeze({
  "eip155:8453": { rpc: "https://mainnet.base.org", token: BASE_USDC_ADDRESS },
  "eip155:84532": { rpc: "https://sepolia.base.org", token: BASE_SEPOLIA_USDC_ADDRESS },
});
function decimalUnits(value, max = 1000) {
  const text = String(value ?? "");
  if (!/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(text)) throw Error("Enter a non-negative amount with at most six decimal places.");
  const [whole, part = ""] = text.split(".");
  const units = BigInt(whole) * 1000000n + BigInt(part.padEnd(6, "0"));
  if (units > BigInt(max) * 1000000n) throw Error("That amount exceeds the supported limit.");
  return units;
}
const decimal = (units) => { const n = BigInt(units); return (n / 1000000n).toString() + "." + (n % 1000000n).toString().padStart(6, "0"); };
function createWalletFunding({ getState, updateState, wallet, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  const agents = () => getState().personalAgents?.agents || [];
  let refreshing = null;
  async function identity() {
    const s = await wallet.verify();
    if (!NETWORKS[s.chain] || !addressOK(s.address)) throw Error("Connect a supported Base wallet first.");
    return { address: s.address, chain: s.chain, topic: s.topic };
  }
  const same = (a, b) => a.chain === b.chain && a.address.toLowerCase() === b.address.toLowerCase() && a.topic === b.topic;
  async function snapshot() {
    const status = await wallet.rpc("status"), w = getState().wallet || {};
    const cached = status.connected && w.balance?.sessionTopic === w.session?.topic && w.balance?.chain === status.chain && w.balance?.address.toLowerCase() === status.address.toLowerCase() ? w.balance : null;
    const balance = cached ? Object.fromEntries(Object.entries(cached).filter(([key]) => key !== "sessionTopic")) : null;
    return { wallet: status, balance, agents: agents().map((a) => ({ id: a.id, name: a.name, canPay: (a.tools || []).includes("wallet.pay"), budget: w.agentBudgets?.[a.id] || null })),
      note: "Funds remain in your wallet. Agent budgets are local spending limits, not deposits or separate on-chain balances." };
  }
  async function receive({ amount = "" } = {}) {
    const s = await identity(), network = NETWORKS[s.chain];
    const units = amount === "" ? null : decimalUnits(amount, 10000);
    if (units === 0n) throw Error("Enter an amount above zero, or leave it blank.");
    const uri = "ethereum:" + network.token + "@" + s.chain.split(":")[1] + "/transfer?address=" + s.address + (units === null ? "" : "&uint256=" + units);
    const qrSvg = await require("qrcode").toString(uri, { type: "svg", margin: 1 });
    if (!same(s, await identity())) throw Error("Wallet changed. Request new funding instructions.");
    return { address: s.address, chain: s.chain, network: CHAINS[s.chain], token: network.token, asset: "USDC", amount: units === null ? null : decimal(units), uri, qrSvg,
      notice: "Send native USDC on this exact network from another wallet or exchange. These instructions do not send funds or prove a deposit. Do not send to the token contract address." };
  }
  async function refreshBalance() {
    if (refreshing) return refreshing;
    const run = (async () => {
      const s = await identity(), network = NETWORKS[s.chain];
      const request = async (method, params) => {
        const response = await fetchImpl(network.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), redirect: "error", signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw Error("Balance provider is unavailable. Previous balance may be stale.");
        const raw = await response.text();
        if (raw.length > 8192) throw Error("Invalid balance response.");
        const data = JSON.parse(raw);
        if (data.error || !/^0x[0-9a-f]{1,64}$/i.test(data.result)) throw Error("Invalid balance response.");
        return data.result;
      };
      const chain = await request("eth_chainId", []);
      if (BigInt(chain) !== BigInt(s.chain.split(":")[1])) throw Error("Balance provider returned the wrong network.");
      const block = await request("eth_blockNumber", []);
      const [usdc, gas] = await Promise.all([
        request("eth_call", [{ to: network.token, data: "0x70a08231" + s.address.slice(2).toLowerCase().padStart(64, "0") }, block]),
        request("eth_getBalance", [s.address, block]),
      ]);
      if (!same(s, await identity())) throw Error("Wallet changed while checking the balance. Refresh again.");
      const result = { address: s.address, chain: s.chain, usdcUnits: BigInt(usdc).toString(), usdc: decimal(BigInt(usdc)), nativeWei: BigInt(gas).toString(), blockNumber: BigInt(block).toString(), at: new Date(now()).toISOString(), source: network.rpc };
      updateState((st) => { st.wallet ??= {}; st.wallet.balance = { ...result, sessionTopic: s.topic }; });
      return result;
    })();
    refreshing = run;
    try { return await run; } finally { if (refreshing === run) refreshing = null; }
  }
  async function setAgentBudget(p) {
    const agent = agents().find((a) => a.id === p.agentId);
    if (!agent) throw Error("Choose an existing agent.");
    const s = await identity(), per = decimalUnits(p.perPaymentUsd, 100), month = decimalUnits(p.monthlyUsd, 1000);
    if (per > month) throw Error("The per-payment limit cannot exceed the monthly budget.");
    const record = { address: s.address, chain: s.chain, perPaymentUsd: Number(per) / 1e6, monthlyUsd: Number(month) / 1e6, at: new Date(now()).toISOString() };
    updateState((st) => {
      // Setting limits does not turn on wallet.pay or authorize any payment.
      if (!st.personalAgents?.agents?.some((a) => a.id === agent.id)) throw Error("This agent was removed.");
      st.wallet ??= {}; st.wallet.agentBudgets ??= {}; st.wallet.agentBudgets[agent.id] = record;
      const chat = st.conversations?.find((c) => c.agentId === agent.id);
      if (chat) chat.messages.push({ id: randomUUID(), role: "assistant", kind: "wallet-budget", created: record.at, content: "Wallet budget saved for " + agent.name + ": up to " + record.perPaymentUsd + " USDC per payment and " + record.monthlyUsd + " USDC per UTC month on " + CHAINS[s.chain] + ". Funds remain in " + s.address + ". No payment was made; wallet permission and payment approval are separate." });
    });
    return record;
  }
  async function rpc(action, p = {}) {
    if (action === "snapshot") return snapshot();
    if (action === "receive") return receive(p);
    if (action === "refreshBalance") return refreshBalance();
    if (action === "setAgentBudget") return setAgentBudget(p);
    throw Error("Unknown agent funding action.");
  }
  return { rpc };
}
module.exports = { createWalletFunding, NETWORKS, decimalUnits, decimal };
