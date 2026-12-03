"use strict";

// Opt-in real WalletConnect relay qualification. This deliberately uses two
// disposable SignClient peers and a structurally fake address; it never owns a
// private key, asks a wallet to sign, calls a chain provider, or submits a tx.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { randomBytes, createCipheriv, createDecipheriv } = require("node:crypto");
const { SignClient } = require("@walletconnect/sign-client");
const { Core } = require("@walletconnect/core");
const { createWalletConnect, fileStorage } = require("../src/wallet-connect.cjs");

const timeoutMs = Number(process.env.AG_WALLET_RELAY_TIMEOUT_MS || 45000);
const account = "0x1111111111111111111111111111111111111111";
const projectId = require("../src/wallet-connect-config.json").projectId;

function codec() {
  const key = randomBytes(32);
  return {
    encrypt(text) { const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv); return Buffer.concat([iv, c.update(text, "utf8"), c.final(), c.getAuthTag()]).toString("base64"); },
    decrypt(value) { const b = Buffer.from(value, "base64"), c = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12)); c.setAuthTag(b.subarray(b.length - 16)); return Buffer.concat([c.update(b.subarray(12, b.length - 16)), c.final()]).toString("utf8"); },
  };
}

function safeError(error) {
  const text = String(error?.message || error || "unknown error")
    .replace(/wc:[^\s"']+/gi, "wc:[redacted]")
    .replace(/(symKey|topic|projectId|relayUrl|uri)\s*[:=]\s*[^,\s}]+/gi, "$1=[redacted]")
    .replace(/[a-f0-9]{32,}/gi, "[redacted]");
  return { name: String(error?.name || "Error"), code: error?.code ?? null, message: text.slice(0, 400) };
}

async function waitFor(label, fn, ms = timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} timed out after ${ms}ms`);
}

async function closeClient(client) {
  try { await client?.core?.relayer?.transportClose?.(); } catch {}
}

async function main() {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) throw Error("Relay timeout must be 1000–120000 ms.");
  const root = createEvidenceDirectory(process.env.AG_WALLET_RELAY_DIR || os.tmpdir());
  let desktopClient = null;
  let peer = null;
  let session = null;
  let requestSeen = false;
  let requestRejected = false;
  let clock = Date.now();
  const encrypted = codec();
  let state = {};
  const io = {
    dataDir: path.join(root, "desktop"), ...encrypted,
    getState: () => state,
    updateState(fn) { const next = structuredClone(state); fn(next); state = next; },
    // Retain the actual Desktop SignClient so the smoke can close its relay.
    SignClient: { init: async (opts) => { desktopClient = await SignClient.init(opts); return desktopClient; } },
    now: () => clock,
  };
  const wallet = createWalletConnect(io);
  const receipt = {
    schema: "agoragentic.wallet-connect-relay-smoke.v1",
    status: "blocked",
    relay: "walletconnect-sign-client",
    projectIdSource: "packaged-publishable-config",
    native: process.platform,
    network: "Base Sepolia synthetic namespace only",
    realFunds: false,
    privateKey: false,
    providerCalls: false,
    transactionSubmitted: false,
    checks: [],
    errors: [],
  };
  const watchdog = setTimeout(() => {
    receipt.status = "blocked";
    receipt.errors.push({ stage: "overall-timeout", error: { message: "Relay qualification exceeded its total deadline." } });
    fs.writeFileSync(path.join(root, "receipt.json"), JSON.stringify(receipt, null, 2));
    process.exit(2);
  }, timeoutMs * 3);
  try {
    const peerCodec = codec();
    const peerCore = new Core({ projectId, customStoragePrefix: `agoragentic-relay-peer-${process.pid}`, telemetryEnabled: false,
      storage: fileStorage(path.join(root, "peer-core.json"), peerCodec) });
    peer = await SignClient.init({
      projectId, telemetryEnabled: false,
      core: peerCore,
      metadata: { name: "Agoragentic disposable relay peer", description: "Synthetic reject-only qualification", url: "https://agoragentic.com", icons: [] },
      storage: fileStorage(path.join(root, "peer-sign.json"), peerCodec),
    });
    peer.on("session_proposal", async (proposal) => {
      try {
        const approved = await peer.approve({ id: proposal.id, namespaces: { eip155: {
          accounts: [`eip155:84532:${account}`], methods: ["eth_signTypedData_v4"], events: ["accountsChanged", "chainChanged"],
        } } });
        session = await approved.acknowledged();
      } catch (error) { receipt.errors.push({ stage: "synthetic-approve", error: safeError(error) }); }
    });
    peer.on("session_request", async ({ topic, id, params }) => {
      requestSeen = true;
      try {
        await peer.respond({ topic, response: { id, jsonrpc: "2.0", error: { code: 4001, message: "Synthetic user rejected signing" } } });
        requestRejected = true;
      } catch (error) { receipt.errors.push({ stage: "synthetic-reject-response", error: safeError(error) }); }
    });
    const pairing = await wallet.rpc("connect");
    receipt.checks.push("desktop-connect-created-uri");
    await peer.pair({ uri: pairing.uri });
    await waitFor("session proposal approval", () => Boolean(session));
    await waitFor("Desktop session", () => wallet.status().connected === true);
    receipt.checks.push("actual-relay-session-approved");
    const observed = await wallet.verify();
    const sessionExpiry = observed.expiry;
    assert(sessionExpiry > Math.floor(Date.now() / 1000), "relay session did not carry a future expiry");
    receipt.checks.push("session-expiry-observed");
    await wallet.signTypedData({ domain: { name: "Synthetic", version: "1", chainId: 84532 }, types: { Ping: [{ name: "value", type: "uint256" }] }, primaryType: "Ping", message: { value: 1 } }, "eip155:84532").then(() => { throw new Error("synthetic peer unexpectedly accepted signing"); }).catch((error) => {
      if (error?.code !== 4001 && !/reject/i.test(String(error?.message || ""))) throw error;
    });
    await waitFor("synthetic rejection response", () => requestSeen && requestRejected);
    receipt.checks.push("actual-relay-signing-rejected-4001");
    clock = sessionExpiry * 1000 + 1000;
    assert.equal((await wallet.rpc("status")).connected, false);
    receipt.checks.push("local-expiry-fail-closed");
    clock = Date.now();
    await wallet.rpc("disconnect");
    receipt.checks.push("desktop-disconnect-cleanup");
    receipt.status = "passed";
  } catch (error) {
    receipt.errors.push({ stage: receipt.checks.at(-1) || "relay-start", error: safeError(error) });
  } finally {
    try { if (session && peer) await peer.disconnect({ topic: session.topic, reason: { code: 6000, message: "Synthetic qualification complete" } }); } catch {}
    try { await wallet.rpc("disconnect"); } catch {}
    await closeClient(peer);
    await closeClient(desktopClient);
    fs.writeFileSync(path.join(root, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
    clearTimeout(watchdog);
  }
  console.log(JSON.stringify(receipt, null, 2));
  if (receipt.status !== "passed") process.exitCode = 2;
  // SDK relay timers can remain referenced after transportClose; the receipt
  // is durable and all synthetic sessions are closed, so terminate this probe.
  setTimeout(() => process.exit(receipt.status === "passed" ? 0 : 2), 100);
}

function createEvidenceDirectory(parent) {
  if (!path.isAbsolute(parent)) throw Error("Relay evidence requires an absolute directory.");
  fs.mkdirSync(parent, { recursive: true });
  return fs.mkdtempSync(path.join(parent, "agoragentic-wallet-relay-"));
}
if (require.main === module) main().catch((error) => { console.error(JSON.stringify({ status: "blocked", error: safeError(error) }, null, 2)); process.exitCode = 2; });
module.exports = { safeError, createEvidenceDirectory };
