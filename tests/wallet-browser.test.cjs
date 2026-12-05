"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createBrowserWallet } = require("../src/wallet-browser.cjs");

// Repeated-nibble identities below are manufactured fixtures, never user wallets.

const assets = { "index.html": { body: "<!doctype html><script src='wallet.js'></script>", contentType: "text/html; charset=utf-8" }, "wallet.js": { body: "console.log('fixture')", contentType: "text/javascript; charset=utf-8" }, "sdk.bin": { body: Buffer.from([0, 1, 2, 255]), contentType: "application/javascript" } };
function harness() { const opened = []; let state = {}; let clock = 100000; let changes = 0; const io = { getState: () => state, updateState: (fn) => { const next = structuredClone(state); fn(next); state = next; } }; const w = createBrowserWallet({ ...io, assets, now: () => clock, openExternal: async (url) => opened.push(url), onChange: () => { changes++; } }); return { w, io, state: () => state, opened, changes: () => changes, tick: (n) => { clock += n; } }; }
async function request(url, token, method, value, headers = {}) { const u = new URL(url); const body = value === undefined ? undefined : JSON.stringify(value); return await new Promise((resolve, reject) => { const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { Authorization: "Bearer " + token, Origin: u.origin, Host: u.host, ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}), ...headers } }, (res) => { const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => { const raw = Buffer.concat(chunks); const text = raw.toString("utf8"); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; } resolve({ status: res.statusCode, headers: res.headers, body: parsed, raw }); }); }); req.on("error", reject); if (body) req.end(body); else req.end(); }); }
function sessionUrl(h) { const u = new URL(h.opened.at(-1)); return { base: u.origin, token: u.hash.match(/token=([^&]+)/)[1], chain: decodeURIComponent(u.hash.match(/chain=([^&]+)/)[1]) }; }

test("Coinbase SDK can probe static assets with HEAD without exposing wallet state", async t => {
  const h = harness(); t.after(() => h.w.dispose());
  await h.w.rpc("connect", { chain: "eip155:84532" });
  const s = sessionUrl(h);
  for (const pathname of ["/browser-wallet", "/browser-wallet/", "/browser-wallet/index.html", "/browser-wallet/sdk.bin"]) {
    // Coinbase checks the current page with an unauthenticated HEAD request.
    const head = await fetch(s.base + pathname, { method: "HEAD" });
    const get = await fetch(s.base + pathname);
    assert.equal(head.status, 200, pathname);
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("cross-origin-opener-policy"), "same-origin-allow-popups");
    for (const key of ["content-type", "content-security-policy", "cache-control", "referrer-policy", "x-content-type-options"])
      assert.equal(head.headers.get(key), get.headers.get(key), pathname + " " + key);
    assert.ok((await get.arrayBuffer()).byteLength > 0);
  }
  assert.equal((await request(s.base + "/browser-wallet/", "", "HEAD", undefined, { Host: "invalid.example" })).status, 403);
  for (const pathname of ["/browser-wallet/not-allowlisted", "/browser-wallet/session", "/browser-wallet/connect", "/browser-wallet/sign-result", "/browser-wallet/cancel"]) {
    const head = await request(s.base + pathname, s.token, "HEAD");
    assert.equal(head.status, 404, pathname);
    assert.equal(head.raw.length, 0);
  }
  assert.equal(h.w.status().pairing, true);
  assert.equal(h.w.status().connected, false);
  assert.deepEqual(h.state(), {});
});

test("wrong-chain clones and expired sessions never advertise payment authority", async t => {
  const h = harness(); t.after(() => h.w.dispose());
  await h.w.rpc("connect", { chain: "eip155:8453" }); const s = sessionUrl(h);
  await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: "0x" + "3".repeat(40), chain: s.chain });
  const input = { domain: { chainId: 84532 }, types: {}, primaryType: "T", message: {} };
  const pending = h.w.signTypedData(input, s.chain); input.domain.chainId = 8453;
  await assert.rejects(pending, /network/);
  assert.equal((await request(s.base + "/browser-wallet/session", s.token, "POST", {})).body.pending, null);
  assert.equal(h.w.signer("eip155:84532"), null);
  assert.ok(h.w.signer(s.chain)); h.tick(31001);
  assert.equal(h.w.signer(s.chain), null); assert.equal(h.w.status().connected, false);
});

test("concurrent lazy startup opens only one valid URL and disposal cancels delayed startup", async t => {
  let release, loads = 0; const gate = new Promise(resolve => { release = resolve; }), opened = [];
  const w = createBrowserWallet({ assets: async () => { loads++; await gate; return assets; }, openExternal: async url => opened.push(url) });
  t.after(() => w.dispose());
  const attempts = [w.rpc("connect"), w.rpc("connect")]; release();
  const results = await Promise.allSettled(attempts);
  assert.equal(loads, 1); assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(opened.length, 1); assert.equal(new URL(opened[0]).hostname, "127.0.0.1");
  let releaseDisposed; const delayed = new Promise(resolve => { releaseDisposed = resolve; });
  const stopped = createBrowserWallet({ assets: async () => { await delayed; return assets; }, openExternal: async () => assert.fail("disposed adapter opened a browser") });
  const connect = stopped.rpc("connect"); connect.catch(() => {});
  const ending = stopped.dispose(); releaseDisposed(); await ending;
  await assert.rejects(connect, /closed|canceled/);
});

test("a late browser-launch failure is sanitized and cannot cancel its successor", async t => {
  const opened = []; let rejectOld, calls = 0;
  const w = createBrowserWallet({ assets, openExternal: url => { opened.push(url); return ++calls === 1 ? new Promise((_resolve, reject) => { rejectOld = reject; }) : Promise.resolve(); } });
  t.after(() => w.dispose());
  const old = w.rpc("connect"); old.catch(() => {});
  while (!rejectOld) await new Promise(resolve => setImmediate(resolve));
  await w.rpc("disconnect"); await w.rpc("connect");
  rejectOld(Error("Launch failed: " + opened[0]));
  await assert.rejects(old, error => error.message === "Could not open the browser wallet. Try again.");
  assert.equal(w.status().pairing, true);
  const s = sessionUrl({ opened });
  const connected = await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: "0x" + "5".repeat(40), chain: s.chain });
  assert.equal(connected.status, 200); assert.equal(w.status().connected, true);
});

test("disconnect still retires a pending signature when persisting the removal fails", async t => {
  let state = {}, fail = false; const opened = [];
  const w = createBrowserWallet({ assets, getState: () => state, updateState: fn => { if (fail) throw Error("fixture storage failure"); const next = structuredClone(state); fn(next); state = next; }, openExternal: async url => opened.push(url) });
  t.after(() => w.dispose());
  await w.rpc("connect"); const s = sessionUrl({ opened });
  await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: "0x" + "6".repeat(40), chain: s.chain });
  const signing = w.signTypedData({ domain: { chainId: 84532 }, types: {}, primaryType: "T", message: {} }, s.chain); signing.catch(() => {});
  await new Promise(resolve => setImmediate(resolve)); fail = true;
  await w.rpc("disconnect"); await assert.rejects(signing, /disconnected/);
  await assert.rejects(w.verify(), /Connect/); assert.equal(w.signer(s.chain), null);
});

test("connect serves only the fixed asset allowlist and accepts a supported browser session", async () => { const h = harness(); await h.w.rpc("connect", { chain: "eip155:84532" }); const s = sessionUrl(h); const asset = await request(s.base + "/browser-wallet/index.html", s.token, "GET"); assert.equal(asset.status, 200); assert.match(asset.body, /error|doctype/i); const binary = await request(s.base + "/browser-wallet/sdk.bin", s.token, "GET"); assert.deepEqual(binary.raw, Buffer.from([0, 1, 2, 255])); assert.equal(binary.headers["content-type"], "application/javascript"); assert.equal((await request(s.base + "/browser-wallet/not-allowlisted", s.token, "GET")).status, 404); const connected = await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: ("0x" + "1".repeat(40)), chain: s.chain }); assert.equal(connected.status, 200); assert.equal(h.state().wallet.session.kind, "browser"); assert.equal((await h.w.verify()).kind, "browser"); assert.equal(h.w.status().chain, "eip155:84532"); const restarted = createBrowserWallet({ ...h.io, assets, now: () => 100000, openExternal: async () => {} }); assert.equal(restarted.status().connected, false); assert.equal(h.state().wallet.session, undefined); await h.w.dispose(); await restarted.dispose(); });
test("mutations require exact origin and bearer, and invalid address/chain cannot connect", async () => { const h = harness(); await h.w.rpc("connect"); const s = sessionUrl(h); const badOrigin = await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: ("0x" + "1".repeat(40)), chain: "eip155:8453" }, { Origin: "http://127.0.0.1:1" }); assert.equal(badOrigin.status, 403); const bad = await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: "0x0", chain: "eip155:1" }); assert.equal(bad.status, 400); const noToken = await request(s.base + "/browser-wallet/connect", "wrong", "POST", { address: ("0x" + "1".repeat(40)), chain: "eip155:8453" }); assert.equal(noToken.status, 401); await h.w.dispose(); });
test("typed data is exposed only as a bounded explicit pending request and result is epoch/account/chain fenced", async () => { const h = harness(); await h.w.rpc("connect", { chain: "eip155:8453" }); const s = sessionUrl(h); await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: ("0x" + "2".repeat(40)), chain: s.chain }); const sign = h.w.signTypedData({ domain: { chainId: 8453 }, types: { T: [{ name: "x", type: "uint256" }] }, primaryType: "T", message: { x: 1 } }, s.chain); await new Promise((r) => setImmediate(r)); const pending = await request(s.base + "/browser-wallet/session", s.token, "GET"); assert.equal(pending.status, 200); assert.equal(pending.body.pending.address, ("0x" + "2".repeat(40))); const wrong = await request(s.base + "/browser-wallet/sign-result", s.token, "POST", { id: pending.body.pending.id, epoch: 0, address: pending.body.pending.address, chain: s.chain, signature: "0x12" }); assert.equal(wrong.status, 409); const ok = await request(s.base + "/browser-wallet/sign-result", s.token, "POST", { id: pending.body.pending.id, epoch: pending.body.pending.epoch, address: pending.body.pending.address, chain: s.chain, signature: "0x" + "ab".repeat(65) }); assert.equal(ok.status, 200); assert.equal(await sign, "0x" + "ab".repeat(65)); await h.w.dispose(); });
test("short signatures are rejected and an AbortSignal cancels the pending browser request", async () => { const h = harness(); await h.w.rpc("connect", { chain: "eip155:8453" }); const s = sessionUrl(h); await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: ("0x" + "4".repeat(40)), chain: s.chain }); const sign = h.w.signTypedData({ domain: { chainId: 8453 }, types: { T: [] }, primaryType: "T", message: {} }, s.chain); sign.catch(() => {}); await new Promise((r) => setImmediate(r)); const pending = await request(s.base + "/browser-wallet/session", s.token, "GET"); const bad = await request(s.base + "/browser-wallet/sign-result", s.token, "POST", { id: pending.body.pending.id, epoch: pending.body.pending.epoch, address: pending.body.pending.address, chain: pending.body.pending.chain, signature: "0x12" }); assert.equal(bad.status, 200); await assert.rejects(sign, /invalid signature/); const controller = new AbortController(); const second = h.w.signTypedData({ domain: { chainId: 8453 }, types: { T: [] }, primaryType: "T", message: {} }, s.chain, { signal: controller.signal }); controller.abort(); await assert.rejects(second, /canceled/); await h.w.dispose(); });
test("clones typed data before awaits, rejects wrong networks, and emits popup-safe CSP", async () => { const h = harness(); await h.w.rpc("connect", { chain: "eip155:8453" }); const s = sessionUrl(h); await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: ("0x" + "5".repeat(40)), chain: s.chain }); const input = { domain: { chainId: 8453 }, types: { T: [] }, primaryType: "T", message: { value: "before" } }; const sign = h.w.signTypedData(input, s.chain); sign.catch(() => {}); input.message.value = "after"; await new Promise((r) => setImmediate(r)); const pending = await request(s.base + "/browser-wallet/session", s.token, "GET"); assert.equal(pending.body.pending.request.message.value, "before"); assert.match(pending.headers["content-security-policy"], /frame-ancestors 'none'/); await h.w.rpc("disconnect"); await assert.rejects(sign, /disconnected|changed/); const h2 = harness(); await h2.w.rpc("connect", { chain: "eip155:8453" }); const s2 = sessionUrl(h2); await request(s2.base + "/browser-wallet/connect", s2.token, "POST", { address: ("0x" + "7".repeat(40)), chain: s2.chain }); await assert.rejects(h2.w.signTypedData({ domain: { chainId: 84532 }, types: {}, primaryType: "T", message: {} }, "eip155:8453"), /network/); await h2.w.dispose(); await h.w.dispose(); });
test("open failure and persistence failure fail closed without leaving a usable session", async () => { const opened = []; const failingOpen = createBrowserWallet({ assets, openExternal: async (url) => { opened.push(url); throw Error("secret-bearing provider detail"); } }); await assert.rejects(failingOpen.rpc("connect"), /Could not open/); assert.equal(failingOpen.status().pairing, false); await failingOpen.dispose(); let state = {}; const persistOpened = []; const persistFail = createBrowserWallet({ assets, openExternal: async (url) => persistOpened.push(url), getState: () => state, updateState: () => { throw Error("storage unavailable"); } }); await persistFail.rpc("connect"); const s = sessionUrl({ opened: persistOpened }); const result = await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: ("0x" + "6".repeat(40)), chain: s.chain }); assert.equal(result.status, 500); assert.equal(persistFail.status().connected, false); await persistFail.dispose(); });
test("heartbeat expiry, cancellation, late results and restart do not restore a session", async () => { const h = harness(); await h.w.rpc("connect"); const s = sessionUrl(h); await request(s.base + "/browser-wallet/connect", s.token, "POST", { address: ("0x" + "3".repeat(40)), chain: s.chain }); const signing = h.w.signTypedData({ domain: { chainId: 84532 }, types: { T: [] }, primaryType: "T", message: {} }, s.chain); signing.catch(() => {}); await new Promise((r) => setImmediate(r)); const p = await request(s.base + "/browser-wallet/session", s.token, "GET"); await h.w.rpc("disconnect"); assert.equal((await request(s.base + "/browser-wallet/sign-result", s.token, "POST", { id: p.body.pending.id, epoch: p.body.pending.epoch, address: p.body.pending.address, chain: p.body.pending.chain, signature: "0x" + "ab".repeat(65) })).status, 401); await assert.rejects(signing, /disconnected/); await h.w.rpc("connect"); assert.equal(h.w.status().pairing, true); await h.w.rpc("disconnect"); h.tick(31001); assert.equal(h.w.status().connected, false); const fresh = harness(); assert.equal(fresh.w.status().connected, false); await h.w.dispose(); await fresh.w.dispose(); });
