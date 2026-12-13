"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), vm = require("node:vm"), fs = require("node:fs"), path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "../ui/wallet-browser/client.js"), "utf8");
const address = "0x" + "1".repeat(40), token = "x".repeat(43), chain = "eip155:84532";
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness({ invalid = false } = {}) {
  const nodes = new Map(), calls = [], walletCalls = [], events = {}, scripts = [], config = [];
  const node = id => { if (!nodes.has(id)) nodes.set(id, { id, textContent: "", disabled: false, hidden: false }); return nodes.get(id); };
  let serverSession = null, pending = null, canceled = false, interval, connectGate, sessionGate;
  const location = { hash: "#token=" + (invalid ? "bad" : token) + "&chain=" + chain, pathname: "/browser-wallet/", hostname: "127.0.0.1" };
  const provider = { on: (event, fn) => { events[event] = fn; }, request: async request => {
    walletCalls.push(request);
    if (["eth_requestAccounts", "eth_accounts"].includes(request.method)) return [address];
    if (request.method === "eth_chainId") return "0x14a34";
    if (request.method === "eth_signTypedData_v4") return "0x" + "aa".repeat(65);
    return null;
  } };
  const fetch = async (url, init) => {
    calls.push({ url, init, input: JSON.parse(init.body) });
    assert.equal(init.headers.Authorization, "Bearer " + token);
    const route = url.split("/").at(-1);
    if (route === "cancel") { canceled = true; serverSession = null; }
    if (route === "connect") { serverSession = { topic: "session-1", address, chain }; if (connectGate) await connectGate; }
    if (route === "sign-result") pending = null;
    const response = Response.json({ session: serverSession, pending, pairing: !serverSession && !canceled });
    if (route === "session" && sessionGate) await sessionGate;
    return response;
  };
  const context = { URLSearchParams, AbortSignal, fetch, location,
    history: { replaceState: (_s, _title, url) => { assert.equal(url, location.pathname); location.hash = ""; } },
    document: { getElementById: node, createElement: () => ({}), head: { append: script => { assert.equal(location.hash, ""); scripts.push(script); } } },
    setInterval: fn => { interval = fn; return 1; }, clearInterval: () => { interval = null; },
    window: { addEventListener: (event, fn) => { events[event] = fn; }, createBaseAccountSDK: options => { assert.equal(location.hash, ""); config.push(options); return { getProvider: () => provider }; } },
  };
  vm.runInNewContext(source, context);
  return { node, calls, walletCalls, events, scripts, config, provider, location,
    boot: async () => { scripts[0].onload(); await tick(); },
    poll: async () => { await interval?.(); },
    pending: value => { pending = value; },
    gateConnect: () => { let release; connectGate = new Promise(resolve => { release = resolve; }); return release; },
    gateSession: () => { let release; sessionGate = new Promise(resolve => { release = resolve; }); return release; },
    request: () => ({ id: "request-1", epoch: 1, address, chain, request: { domain: { name: "USDC", chainId: 84532 }, types: { T: [{ name: "value", type: "uint256" }] }, primaryType: "T", message: { value: "10000" } } }),
  };
}

test("one-use URL is removed before SDK loading; invalid links never load the SDK", async () => {
  const invalid = harness({ invalid: true });
  assert.equal(invalid.location.hash, ""); assert.equal(invalid.scripts.length, 0);
  assert.match(invalid.node("status").textContent, /invalid/);
  const h = harness(); await h.boot();
  assert.equal(h.scripts[0].src, "/browser-wallet/sdk.js");
  assert.equal(h.config[0].preference.telemetry, false);
  assert.equal(h.config[0].subAccounts.creation, "manual");
  assert.equal(h.config[0].subAccounts.funding, "manual");
  assert.equal(h.walletCalls.length, 0, "loading does not contact the wallet");
});

test("connect requests identity only; a pending signature waits for an explicit click", async () => {
  const h = harness(); await h.boot(); await h.node("connect").onclick();
  assert.deepEqual(h.walletCalls.map(c => c.method), ["eth_requestAccounts", "wallet_switchEthereumChain", "eth_accounts", "eth_chainId"]);
  h.pending(h.request()); await h.poll();
  assert.equal(h.node("request").hidden, false);
  assert.match(h.node("details").textContent, /10000/);
  assert.equal(h.walletCalls.filter(c => /sign/i.test(c.method)).length, 0);
  await h.node("reject").onclick();
  assert.equal(h.calls.at(-1).input.error, "user_rejected");
  assert.equal(h.walletCalls.filter(c => /sign/i.test(c.method)).length, 0);
});

test("explicit signing uses the exact displayed address and typed data", async () => {
  const h = harness(); await h.boot(); await h.node("connect").onclick();
  h.pending(h.request()); await h.poll(); await h.node("sign").onclick();
  const request = h.walletCalls.find(c => c.method === "eth_signTypedData_v4");
  assert.equal(request.params[0], address);
  const data = JSON.parse(request.params[1]);
  assert.equal(data.message.value, "10000"); assert.equal(data.domain.chainId, 84532);
  assert.ok(data.types.EIP712Domain.some(field => field.name === "chainId"));
  assert.equal(h.calls.at(-1).input.signature, "0x" + "aa".repeat(65));
});

test("disconnect during identity check prevents a wallet signature", async () => {
  const h = harness(); await h.boot(); await h.node("connect").onclick();
  h.pending(h.request()); await h.poll();
  const normal = h.provider.request; let release;
  h.provider.request = request => request.method === "eth_accounts" ? new Promise(resolve => { release = () => resolve([address]); }) : normal(request);
  const signing = h.node("sign").onclick();
  await h.node("disconnect").onclick(); release(); await signing;
  assert.equal(h.walletCalls.filter(c => /sign/i.test(c.method)).length, 0);
  assert.equal(h.calls.filter(c => c.url.endsWith("sign-result")).length, 0);
});

test("SDK 4001 can mean popup loss and stays uncertain even after a signature", async t => {
  for (const at of ["eth_accounts", "eth_signTypedData_v4"]) await t.test(at, async () => {
    const h = harness(); await h.boot(); await h.node("connect").onclick();
    h.pending(h.request()); await h.poll();
    const normal = h.provider.request;
    h.provider.request = request => request.method === at ? Promise.reject(Object.assign(Error("PRIVATE_PROVIDER_FAILURE"), { code: 4001 })) : normal(request);
    await h.node("sign").onclick();
    assert.equal(h.calls.at(-1).input.error, "disconnected");
    assert.doesNotMatch(h.node("status").textContent, /PRIVATE_PROVIDER_FAILURE/);
  });
  const h = harness(); await h.boot(); await h.node("connect").onclick(); h.pending(h.request()); await h.poll();
  const normal = h.provider.request; let signed = false;
  h.provider.request = async request => {
    if (request.method === "eth_signTypedData_v4") { signed = true; return normal(request); }
    if (signed && request.method === "eth_accounts") throw Object.assign(Error("Channel closed"), { code: 4001 });
    return normal(request);
  };
  await h.node("sign").onclick();
  assert.equal(signed, true); assert.equal(h.calls.at(-1).input.error, "disconnected");
});

test("account change after connect closes the local connection and retires pending signing", async () => {
  const h = harness(); await h.boot(); await h.node("connect").onclick();
  h.pending(h.request()); await h.poll(); h.events.accountsChanged(["0x" + "2".repeat(40)]); await tick();
  assert.equal(h.node("request").hidden, true); assert.equal(h.node("sign").disabled, true);
  assert.equal(h.node("details").textContent, ""); assert.equal(h.node("account").textContent, "");
  assert.equal(h.node("connect").disabled, true);
  assert.equal(h.node("connect").textContent, "Connection ended");
  assert.equal(h.calls.at(-1).url, "/browser-wallet/cancel");
});

test("account change during the local connection response cannot publish a stale wallet", async () => {
  const h = harness(); await h.boot(); const release = h.gateConnect();
  const connected = h.node("connect").onclick(); await tick();
  assert.ok(h.calls.some(call => call.url.endsWith("/connect")));
  h.events.accountsChanged(["0x" + "2".repeat(40)]); await tick(); release(); await connected;
  assert.equal(h.node("account").textContent, ""); assert.equal(h.node("connect").disabled, true);
  assert.doesNotMatch(h.node("status").textContent, /Connected to Desktop/);
  assert.ok(h.calls.some(call => call.url.endsWith("/cancel")));
});

test("a pre-connect poll cannot cancel a subsequently connected wallet", async () => {
  const h = harness(), release = h.gateSession(); await h.boot(); await h.node("connect").onclick();
  release(); await tick();
  assert.equal(h.node("account").textContent, address);
  assert.match(h.node("status").textContent, /Connected to Desktop/);
  assert.equal(h.calls.filter(call => call.url.endsWith("/cancel")).length, 0);
});
