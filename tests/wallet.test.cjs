"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createWallet } = require("../src/wallet.cjs");
function transport(name) { const calls = [], gates = []; let connected = false, address = "0x" + (name === "browser" ? "b" : "a").repeat(40); return { calls, gates, status: () => ({ connected, address: connected ? address : null, walletName: name }), async rpc(action) { calls.push(action); if (action === "disconnect") { connected = false; return; } if (action === "connect") { const gate = gates.shift(); if (gate) await gate; connected = true; return { name }; } if (action === "status") return this.status(); return {}; }, async verify() { if (!connected) throw Error("not connected"); return { kind: name, topic: name, address, chain: "eip155:84532" }; }, signer(chain) { return connected ? { address, sessionKey: name, signTypedData: (args, options) => this.signTypedData(args, chain, options) } : null; }, async signTypedData(args, chain, options) { const gate = gates.shift(); if (gate) await gate; if (!connected) throw Error("disconnected"); return name + "-signature"; }, async dispose() { connected = false; }, connectGate() { let release; const promise = new Promise((resolve) => { release = resolve; }); gates.push(promise); return release; } }; }
function harness() { let state = {}; const updateState = (fn) => { const next = structuredClone(state); fn(next); state = next; }; const wc = transport("wc"), browser = transport("browser"), wallet = createWallet({ getState: () => state, updateState, walletConnect: wc, browserWallet: browser }); return { wallet, wc, browser, state: () => state }; }

test("shutdown notification permits a disconnected funding snapshot without reviving transport", async () => {
  const { createWalletFunding } = require("../src/wallet-funding.cjs");
  let state = {}, finalRead;
  const wc = transport("wc");
  const io = { getState: () => state, updateState: fn => fn(state) };
  const wallet = createWallet({ ...io, walletConnect: wc,
    onChange: () => { finalRead = funding.rpc("snapshot"); finalRead.catch(() => {}); } });
  const funding = createWalletFunding({ ...io, wallet });
  await wallet.dispose();
  const snapshot = await finalRead;
  assert.equal(snapshot.wallet.connected, false); assert.equal(snapshot.wallet.pairing, false);
  assert.equal(snapshot.wallet.address, null); assert.equal(snapshot.wallet.chain, null);
  assert.deepEqual(wc.calls, [], "shutdown status must not initialize or revoke WalletConnect");
  assert.equal(wallet.signer("eip155:84532"), null);
  await assert.rejects(wallet.rpc("connectBrowser"), /changed/);
  await assert.rejects(wallet.verify(), /changed/);
});
test("late WalletConnect completion cannot erase the browser session from the shared store", async t => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agora-wallet-facade-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let state = {}, opened, release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const wallet = createWallet({ dataDir: directory, getState: () => state,
    updateState: fn => { const next = structuredClone(state); fn(next); state = next; },
    encrypt: value => value, decrypt: value => value,
    assets: { "/": "<!doctype html>synthetic only" }, openExternal: async url => { opened = new URL(url); },
    SignClient: { init: async () => ({ on() {}, connect: async () => { entered(); await gate; return { uri: "wc:synthetic", approval: async () => { throw Error("Stale approval must not be used"); } }; } }) },
  });
  t.after(() => wallet.dispose());
  const first = wallet.rpc("connect"); first.catch(() => {}); await started;
  await wallet.rpc("connectBrowser");
  const response = await fetch(opened.origin + "/browser-wallet/connect", { method: "POST",
    headers: { "Content-Type": "application/json", Origin: opened.origin, Authorization: "Bearer " + new URLSearchParams(opened.hash.slice(1)).get("token") },
    body: JSON.stringify({ chain: "eip155:84532", address: "0x" + "b".repeat(40) }),
  });
  assert.equal(response.status, 200);
  const winner = state.wallet.session.topic;
  release(); await assert.rejects(first, /canceled|changed/);
  assert.equal(state.wallet.session.topic, winner);
  assert.equal(wallet.status().method, "browser"); assert.equal(wallet.status().connected, true);
  assert.equal((await wallet.verify()).topic, winner);
});
test("invalid project IDs do not disconnect an active wallet", async () => { const h = harness(); await h.wallet.rpc("connectBrowser"); await assert.rejects(h.wallet.rpc("setProjectId", { projectId: "bad" }), /32 hexadecimal/); assert.equal(h.browser.status().connected, true); });

test("normal quit preserves a WalletConnect session while explicit disconnect removes it", async t => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agora-wallet-restart-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let state = {}, revocations = 0;
  const fixture = { topic: "persistent-qr-session", expiry: Math.floor(Date.now() / 1000) + 3600,
    namespaces: { eip155: { accounts: ["eip155:84532:0x" + "a".repeat(40)], methods: ["eth_signTypedData_v4"] } }, peer: { metadata: { name: "Fixture" } } };
  const options = { dataDir: directory, getState: () => state, updateState: fn => { const next = structuredClone(state); fn(next); state = next; }, encrypt: value => value, decrypt: value => value,
    SignClient: { init: async () => ({ on() {}, session: { get: () => fixture },
      connect: async () => ({ uri: "wc:synthetic", approval: async () => fixture }), disconnect: async () => { revocations++; },
    }) },
  };
  const first = createWallet(options); await first.rpc("connect");
  assert.equal((await first.rpc("status")).connected, true);
  await first.dispose();
  assert.equal(state.wallet.session.topic, fixture.topic); assert.equal(revocations, 0);
  const restarted = createWallet(options); t.after(() => restarted.dispose());
  assert.equal((await restarted.rpc("status")).connected, true);
  assert.equal((await restarted.verify()).topic, fixture.topic);
  await restarted.rpc("disconnect"); assert.equal(state.wallet.session, undefined); assert.equal(revocations, 1);
});
test("captured signers fail closed across a reconnect", async () => { const h = harness(); await h.wallet.rpc("connectBrowser"); const signer = h.wallet.signer("eip155:84532"); const release = h.browser.connectGate(); const signing = signer.signTypedData({}); await new Promise((r) => setImmediate(r)); await h.wallet.rpc("disconnect"); release(); await assert.rejects(signing, /changed|disconnected/); assert.equal(h.wallet.signer("eip155:84532"), null); });
test("signer preserves AbortSignal through the facade", async () => { const h = harness(); await h.wallet.rpc("connectBrowser"); const controller = new AbortController(); let seen; h.browser.signTypedData = async (_args, _chain, options) => { seen = options.signal; return "ok"; }; const signer = h.wallet.signer("eip155:84532", { signal: controller.signal }); assert.equal(await signer.signTypedData({}), "ok"); assert.equal(seen, controller.signal); });
