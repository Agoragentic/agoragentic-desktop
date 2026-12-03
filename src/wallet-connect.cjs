"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const config = require("./wallet-connect-config.json");
const CHAINS = Object.freeze({ "eip155:8453": "Base", "eip155:84532": "Base Sepolia (test)" });
const addressOK = (a) => /^0x[0-9a-f]{40}$/i.test(a || "") && !/^0x0{40}$/i.test(a);
const DEFAULT_PROJECT_ID = /^[a-f0-9]{32}$/i.test(String(config.projectId || "")) && config.publishable === true ? String(config.projectId) : "";

// Session keys are secrets even though the wallet's private key never enters Desktop.
function fileStorage(file, { encrypt, decrypt } = {}) {
  if (typeof encrypt !== "function" || typeof decrypt !== "function") throw Error("Secure wallet session storage is unavailable.");
  function write(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + "." + randomUUID() + ".tmp";
    const contents = JSON.stringify({ schema: 1, encrypted: encrypt(JSON.stringify(data)) });
    try { fs.writeFileSync(tmp, contents, { flag: "wx", mode: 0o600, flush: true }); fs.renameSync(tmp, file); }
    finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  }
  function read() {
    if (!fs.existsSync(file)) return {};
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (raw.schema === 1 && typeof raw.encrypted === "string") return JSON.parse(decrypt(raw.encrypted));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("Wallet session storage is invalid. Reconnect your wallet.");
    write(raw); return raw; // Migrate legacy plaintext SDK storage before use.
  }
  const keyOK = (key) => { if (typeof key !== "string" || ["__proto__", "constructor", "prototype"].includes(key)) throw Error("Invalid wallet storage key."); };
  read();
  return {
    async getKeys() { return Object.keys(read()); }, async getEntries() { return Object.entries(read()); },
    async getItem(key) { keyOK(key); return read()[key]; },
    async setItem(key, value) { keyOK(key); const data = read(); data[key] = value; write(data); },
    async removeItem(key) { keyOK(key); const data = read(); delete data[key]; write(data); },
  };
}
function createWalletConnect({ dataDir, getState, updateState, encrypt, decrypt, SignClient = null, onChange = () => {}, now = () => Date.now() }) {
  const read = () => getState().wallet || {};
  const projectId = () => String(read().projectId || DEFAULT_PROJECT_ID).trim();
  let client = null, initializing = null, pending = false, epoch = 0, validated = false, lastError = null;
  function clear(message = null) {
    validated = false; lastError = message;
    updateState((s) => { if (s.wallet) delete s.wallet.session; }); onChange();
  }
  function selected(session, expected = null) {
    if (!session?.topic || !Number.isFinite(session.expiry) || session.expiry * 1000 <= now()) throw Error("Wallet session expired. Reconnect your wallet.");
    const accounts = Object.values(session.namespaces || {}).flatMap((n) => n.accounts || []);
    const parsed = accounts.map((a) => { const [ns, ref, address] = String(a).split(":"); return { chain: ns + ":" + ref, address }; })
      .filter((a) => CHAINS[a.chain] && addressOK(a.address));
    const account = expected ? parsed.find((a) => a.chain === expected.chain && a.address.toLowerCase() === expected.address.toLowerCase()) : parsed.find((a) => a.chain === "eip155:8453") || parsed[0];
    if (!account) throw Error("Wallet account or network changed. Reconnect and review your agent budgets.");
    const methods = Object.entries(session.namespaces || {}).filter(([key, n]) => (key === "eip155" || key === account.chain) && (n.accounts || []).includes(account.chain + ":" + account.address)).flatMap(([, n]) => n.methods || []);
    if (!methods.includes("eth_signTypedData_v4")) throw Error("This wallet did not approve payment signing. Connect a compatible wallet.");
    return { topic: session.topic, ...account, expiry: session.expiry, walletName: String(session.peer?.metadata?.name || "Wallet").slice(0, 80), at: expected?.at || new Date(now()).toISOString() };
  }
  async function getClient() {
    const id = projectId();
    if (!id) throw Error("WalletConnect is not configured. Set an advanced project ID in Settings → Wallet.");
    if (client) return client;
    if (initializing) return initializing;
    const generation = epoch;
    const init = (async () => {
      const Impl = SignClient || require("@walletconnect/sign-client").SignClient;
      const c = await Impl.init({ projectId: id, telemetryEnabled: false,
        metadata: { name: "Agoragentic Desktop", description: "Your agents, paying only with your approval", url: "https://agoragentic.com", icons: ["https://agoragentic.com/favicon.ico"] },
        storage: fileStorage(path.join(dataDir, "walletconnect.json"), { encrypt, decrypt }) });
      if (generation !== epoch) throw Error("Wallet connection was canceled.");
      client = c;
      const current = (topic) => generation === epoch && topic === read().session?.topic;
      for (const event of ["session_delete", "session_expire"]) c.on?.(event, ({ topic }) => { if (current(topic)) clear("Wallet disconnected or expired. Connect again."); });
      c.on?.("session_update", ({ topic, params }) => {
        if (!current(topic)) return;
        try { const s = selected({ ...c.session.get(topic), namespaces: params.namespaces }, read().session); updateState((st) => { st.wallet.session = s; }); validated = true; onChange(); }
        catch { clear("Wallet permissions changed. Connect again and review your agent budgets."); }
      });
      c.on?.("session_event", ({ topic, params }) => { if (current(topic) && ["accountsChanged", "chainChanged"].includes(params?.event?.name)) clear("Wallet account or network changed. Connect again."); });
      return c;
    })();
    initializing = init;
    try { return await init; } finally { if (initializing === init) initializing = null; }
  }
  async function verify() {
    const s = read().session;
    if (!s) throw Error("Connect your wallet first.");
    const generation = epoch, c = await getClient();
    if (generation !== epoch || s.topic !== read().session?.topic) throw Error("Wallet connection changed.");
    try {
      const checked = selected(c.session.get(s.topic), s);
      updateState((st) => { st.wallet.session = checked; }); validated = true; return checked;
    } catch (e) { clear(e.message); throw e; }
  }
  function status() {
    const w = read(), s = w.session;
    const connected = Boolean(validated && s && s.expiry * 1000 > now());
    return { hasProjectId: Boolean(projectId()), usingDefaultProjectId: !w.projectId && Boolean(DEFAULT_PROJECT_ID), connected, address: connected ? s.address : null, chain: connected ? s.chain : null,
      chainName: connected ? CHAINS[s.chain] : null, walletName: connected ? s.walletName : null, pairing: pending, connectedAt: connected ? s.at : null, error: lastError };
  }
  async function disconnect() {
    const old = read().session, c = client; epoch++; pending = false; clear();
    client = null; initializing = null;
    if (old && c) { try { await c.disconnect({ topic: old.topic, reason: { code: 6000, message: "Disconnected in Desktop" } }); } catch {} }
    return status();
  }
  async function setProjectId(id) {
    id = String(id || "").trim();
    if (id && !/^[a-f0-9]{32}$/i.test(id)) throw Error("A WalletConnect project ID is 32 hexadecimal letters and numbers.");
    if (id !== read().projectId) await disconnect();
    updateState((s) => { s.wallet ??= {}; if (id) s.wallet.projectId = id; else delete s.wallet.projectId; });
    return status();
  }
  async function connect() {
    if (pending) throw Error("A wallet connection is already waiting. Cancel it before trying again.");
    const generation = epoch;
    pending = true; lastError = null;
    try {
      const c = await getClient();
      const { uri, approval } = await c.connect({ optionalNamespaces: { eip155: { chains: Object.keys(CHAINS), methods: ["eth_signTypedData_v4"], events: ["accountsChanged", "chainChanged"] } } });
      if (generation !== epoch) throw Error("Wallet connection was canceled.");
      if (!/^wc:/.test(uri || "")) throw Error("The wallet did not provide a pairing link. Try again.");
      void approval().then(async (session) => {
        if (generation !== epoch) { try { await c.disconnect({ topic: session.topic, reason: { code: 6000, message: "Canceled pairing" } }); } catch {} return; }
        const s = selected(session);
        updateState((st) => { st.wallet ??= {}; st.wallet.session = s; }); validated = true;
      }).catch(() => { if (generation === epoch) lastError = "Wallet connection declined, expired, or unsupported. Try again."; })
        .finally(() => { if (generation === epoch) { pending = false; onChange(); } });
      let qrSvg = null; try { qrSvg = await require("qrcode").toString(uri, { type: "svg", margin: 1 }); } catch {}
      return { uri, qrSvg };
    } catch (e) { if (generation === epoch) pending = false; throw e; }
  }
  async function signTypedData({ domain, types, primaryType, message }, chain) {
    const s = await verify(), generation = epoch;
    if ((chain && chain !== s.chain) || Number(domain?.chainId) !== Number(s.chain.split(":")[1])) throw Error("Payment network does not match your connected wallet.");
    const c = await getClient();
    if (generation !== epoch) throw Error("Wallet connection changed.");
    const fields = [["name", "string"], ["version", "string"], ["chainId", "uint256"], ["verifyingContract", "address"], ["salt", "bytes32"]].filter(([k]) => domain[k] !== undefined).map(([name, type]) => ({ name, type }));
    const typed = { types: { EIP712Domain: fields, ...types }, domain, primaryType, message };
    const result = await c.request({ topic: s.topic, chainId: s.chain, request: { method: "eth_signTypedData_v4", params: [s.address, JSON.stringify(typed, (_, v) => typeof v === "bigint" ? v.toString() : v)] } });
    const current = await verify();
    if (generation !== epoch || current.topic !== s.topic || current.address !== s.address) throw Error("Wallet changed while signing. Nothing was submitted by Desktop.");
    return result;
  }
  function signer(chain) {
    const s = read().session;
    if (!s) return null;
    return { address: s.address, signTypedData: (args) => signTypedData(args, chain) };
  }
  async function rpc(action, p = {}) {
    if (action === "status") { if (read().session) { try { await verify(); } catch (e) { lastError = e.message; } } return status(); }
    if (action === "setProjectId") return setProjectId(p.projectId);
    if (action === "connect") return connect();
    if (action === "disconnect") return disconnect();
    throw Error("Unknown wallet action.");
  }
  return { rpc, status, signer, signTypedData, verify, CHAINS };
}
module.exports = { createWalletConnect, fileStorage, CHAINS, addressOK };
