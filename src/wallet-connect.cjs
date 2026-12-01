"use strict";
// Your own wallet, connected with WalletConnect: Desktop never holds a private key. It pairs with the wallet app on
// your phone or computer (scan a QR code or open the link), learns your address, and asks the wallet to sign; every
// signature is approved by you in the wallet app. The WalletConnect project ID is your own (free, from
// dashboard.reown.com). Session data is kept in a small file in Desktop's data folder.
const fs = require("node:fs");
const path = require("node:path");

// Networks x402 payments use here: Base (USDC) and Base Sepolia for testing.
const CHAINS = { "eip155:8453": "Base", "eip155:84532": "Base Sepolia (test)" };

// A tiny key-value store on disk for the WalletConnect client (its default needs a browser or extra drivers).
function fileStorage(file) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
  const write = (data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); };
  return {
    async getKeys() { return Object.keys(read()); },
    async getEntries() { return Object.entries(read()); },
    async getItem(key) { return read()[key]; },
    async setItem(key, value) { const d = read(); d[key] = value; write(d); },
    async removeItem(key) { const d = read(); delete d[key]; write(d); },
  };
}

function createWalletConnect({ dataDir, getState, updateState, SignClient = null, onChange = () => {}, now = () => Date.now() }) {
  const read = () => getState().wallet || {};
  let client = null, clientFor = null, pending = null;

  async function getClient() {
    const projectId = String(read().projectId || "").trim();
    if (!projectId) throw Error("Add your WalletConnect project ID first (free at dashboard.reown.com).");
    if (client && clientFor === projectId) return client;
    const Impl = SignClient || require("@walletconnect/sign-client").SignClient;
    client = await Impl.init({
      projectId,
      metadata: { name: "Agoragentic Desktop", description: "Your personal agents, paying only with your approval", url: "https://agoragentic.com", icons: ["https://agoragentic.com/favicon.ico"] },
      storage: fileStorage(path.join(dataDir, "walletconnect.json")),
    });
    clientFor = projectId;
    client.on?.("session_delete", () => { updateState((s) => { if (s.wallet) { delete s.wallet.session; } }); onChange(); });
    return client;
  }

  function status() {
    const w = read();
    return { hasProjectId: Boolean(w.projectId), connected: Boolean(w.session), address: w.session?.address || null, chain: w.session?.chain || null,
      chainName: CHAINS[w.session?.chain] || w.session?.chain || null, walletName: w.session?.walletName || null, pairing: Boolean(pending), connectedAt: w.session?.at || null };
  }

  async function setProjectId(id) {
    id = String(id || "").trim();
    if (id && !/^[a-f0-9]{32}$/i.test(id)) throw Error("A WalletConnect project ID is 32 letters and numbers, from dashboard.reown.com.");
    updateState((s) => { s.wallet ??= {}; if (id) s.wallet.projectId = id; else delete s.wallet.projectId; });
    client = null; clientFor = null;
    return status();
  }

  // Start pairing: returns the wc: link (shown as a QR code); the session lands when you approve in the wallet.
  async function connect() {
    const c = await getClient();
    const { uri, approval } = await c.connect({
      optionalNamespaces: { eip155: { chains: Object.keys(CHAINS), methods: ["eth_signTypedData_v4", "personal_sign"], events: ["accountsChanged", "chainChanged"] } },
    });
    pending = approval().then((session) => {
      const accounts = Object.values(session.namespaces || {}).flatMap((n) => n.accounts || []);
      const first = accounts.find((a) => a.startsWith("eip155:8453:")) || accounts.find((a) => a.startsWith("eip155:")) || "";
      const [ns, ref, address] = first.split(":");
      updateState((s) => { s.wallet ??= {}; s.wallet.session = { topic: session.topic, address, chain: ns + ":" + ref, walletName: session.peer?.metadata?.name || "Wallet", at: new Date(now()).toISOString() }; });
      pending = null; onChange();
    }, () => { pending = null; onChange(); });
    onChange();
    // The QR code as SVG markup (the page's content policy allows inline SVG, not data: images).
    let qrSvg = null; try { qrSvg = await require("qrcode").toString(uri, { type: "svg", margin: 1 }); } catch {}
    return { uri, qrSvg };
  }

  async function disconnect() {
    const s = read().session;
    if (s?.topic) { try { await (await getClient()).disconnect({ topic: s.topic, reason: { code: 6000, message: "Disconnected in Agoragentic Desktop" } }); } catch {} }
    updateState((st) => { if (st.wallet) delete st.wallet.session; });
    onChange();
    return status();
  }

  // Ask the wallet to sign EIP-712 typed data. The wallet app shows it to you; nothing is signed without you.
  async function signTypedData({ domain, types, primaryType, message }, chain) {
    const s = read().session;
    if (!s) throw Error("Connect your wallet first.");
    const c = await getClient();
    const domainFields = [["name", "string"], ["version", "string"], ["chainId", "uint256"], ["verifyingContract", "address"], ["salt", "bytes32"]].filter(([k]) => domain[k] !== undefined).map(([name, type]) => ({ name, type }));
    const typed = { types: { EIP712Domain: domainFields, ...types }, domain, primaryType, message };
    const json = JSON.stringify(typed, (_, v) => (typeof v === "bigint" ? v.toString() : v));
    return c.request({ topic: s.topic, chainId: chain || s.chain, request: { method: "eth_signTypedData_v4", params: [s.address, json] } });
  }

  // The x402 signer interface: an address and signTypedData.
  function signer(chain) {
    const s = read().session;
    if (!s) return null;
    return { address: s.address, signTypedData: (args) => signTypedData(args, chain) };
  }

  async function rpc(action, p = {}) {
    if (action === "status") return status();
    if (action === "setProjectId") return setProjectId(p.projectId);
    if (action === "connect") return connect();
    if (action === "disconnect") return disconnect();
    throw Error("Unknown wallet action.");
  }
  return { rpc, status, signer, signTypedData, CHAINS };
}

module.exports = { createWalletConnect, fileStorage, CHAINS };
