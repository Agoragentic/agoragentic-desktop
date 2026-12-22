"use strict";
// x402 payments with a throwaway test key on Base Sepolia (no funds): the price is read, limits and approval apply,
// and the signed authorization really pays the stated amount to the stated recipient.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { generatePrivateKey, privateKeyToAccount } = require("viem/accounts");
const { verifyTypedData } = require("viem");
const { createX402, USDC } = require("../src/x402-pay.cjs");

const PAY_TO = "0x1111111111111111111111111111111111111111";
const TEST_ACCOUNT = privateKeyToAccount("0x" + "11".repeat(32));
function paidApi({ amount = "10000" } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const header = req.headers["payment-signature"] || req.headers["x-payment"];
    if (!header) {
      const required = { x402Version: 2, error: "Payment required", resource: { url: "http://x/data", description: "Weather data", mimeType: "application/json" },
        accepts: [{ scheme: "exact", network: "eip155:84532", amount, asset: USDC["eip155:84532"], payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USDC", version: "2" } }] };
      res.writeHead(402, { "content-type": "application/json", "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(required)).toString("base64") });
      return res.end(JSON.stringify(required));
    }
    seen.push(JSON.parse(Buffer.from(header, "base64").toString("utf8")));
    res.writeHead(200, { "content-type": "application/json", "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: true, transaction: "0x" + "a".repeat(64), network: "eip155:84532", payer: TEST_ACCOUNT.address })).toString("base64") });
    res.end(JSON.stringify({ forecast: "sunny" }));
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, url: "http://127.0.0.1:" + server.address().port + "/data", seen })));
}
function harness({ allow = true, limits } = {}) {
  const account = TEST_ACCOUNT;
  let s = { wallet: limits ? { limits } : {} }; const queued = [];
  const x = createX402({
    wallet: { signer: () => ({ address: account.address, signTypedData: (a) => account.signTypedData(a) }) },
    getState: () => s, updateState: (fn) => { const n = structuredClone(s); fn(n); s = n; },
    trustCheck: async () => (allow ? { decision: "allow", quote: "buy the forecast" } : { decision: "ask", reason: "you didn't ask" }),
    queueApproval: (p) => { queued.push(p); return "card-1"; },
  });
  return { x, account, queued, state: () => s };
}

test("reservation recovery and tool discovery work without protocol SDK imports", async t => {
  const state = { wallet: { paymentReservations: [{ id: "held", status: "submitted" }] } };
  let requests = 0;
  const x = createX402({
    getState: () => state, updateState: fn => fn(state),
    fetchImpl: async () => { requests++; throw Error("Unexpected request"); },
  });
  assert.equal((await x.rpc("payments")).reservations[0].status, "unknown");
  assert.equal(x.tools({}).length, 1);
  for (const name of ["@x402/core/client", "@x402/evm", "@x402/evm/v1"]) {
    assert.equal(Object.hasOwn(require.cache, require.resolve(name)), false, name);
  }
  // If a runtime dependency is missing, stop before the initial request.
  const prototype = require("node:module").prototype;
  const original = prototype.require;
  t.mock.method(prototype, "require", function (name) {
    if (name === "@x402/evm/v1") throw Error("Missing protocol dependency");
    return original.call(this, name);
  });
  await assert.rejects(x.rpc("quote", { url: "https://example.invalid/" }), /Missing protocol dependency/);
  assert.equal(requests, 0);
  assert.equal(state.wallet.paymentReservations.length, 1);
});

test("a 402 is paid within limits after the trust check, with a signature that pays exactly what was shown", async () => {
  const api = await paidApi(); const h = harness();
  try {
    const r = await h.x.pay({ url: api.url, who: { agentName: "Prime" } });
    assert.equal(r.status, 200); assert.equal(r.paid, 0.01); assert.equal(r.tx, "0x" + "a".repeat(64)); assert.match(r.body, /sunny/);
    const sent = api.seen[0], auth = sent.payload.authorization;
    assert.equal(auth.to.toLowerCase(), PAY_TO); assert.equal(String(auth.value), "10000"); assert.equal(auth.from.toLowerCase(), h.account.address.toLowerCase());
    const ok = await verifyTypedData({ address: h.account.address, signature: sent.payload.signature, primaryType: "TransferWithAuthorization",
      domain: { name: "USDC", version: "2", chainId: 84532, verifyingContract: USDC["eip155:84532"] },
      types: { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
      message: { ...auth, value: BigInt(auth.value), validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore) } });
    assert.ok(ok, "the signature recovers to the wallet");
    assert.equal(h.state().wallet.payments[0].status, "paid");
  } finally { api.server.close(); }
});

test("without the user's words it waits for approval; nothing is signed or sent", async () => {
  const api = await paidApi(); const h = harness({ allow: false });
  try {
    const r = await h.x.pay({ url: api.url });
    assert.equal(r.needsApproval, true); assert.equal(h.queued[0].args.amountUsd, 0.01); assert.equal(api.seen.length, 0);
    const approved = await h.x.runApproved("pay", h.queued[0].args);
    assert.match(approved, /Paid \$0\.0100/); assert.equal(api.seen.length, 1);
  } finally { api.server.close(); }
});

test("over the per-payment or monthly limit it refuses, and a price rise after approval pays nothing", async () => {
  const api = await paidApi({ amount: "2500000" }); const h = harness();
  try {
    const r = await h.x.pay({ url: api.url });
    assert.match(r.refused, /over your limit of \$1\.00 per payment/); assert.equal(api.seen.length, 0);
    assert.match(await h.x.runApproved("pay", { url: api.url, payTo: PAY_TO, network: "eip155:84532", amountUsd: 2.5 }), /over your limit/);
    assert.equal(api.seen.length, 0);
  } finally { api.server.close(); }
  const api2 = await paidApi({ amount: "600000" }); const h2 = harness({ limits: { perPaymentUsd: 1, monthlyUsd: 1 } });
  try {
    assert.equal((await h2.x.pay({ url: api2.url })).paid, 0.6);
    assert.match((await h2.x.pay({ url: api2.url })).refused, /monthly wallet limit/);
  } finally { api2.server.close(); }
  // Approved at 1 cent, but the page now asks for 60 cents: nothing is paid.
  const api3 = await paidApi({ amount: "600000" }); const h3 = harness();
  try {
    await assert.rejects(h3.x.runApproved("pay", { url: api3.url, payTo: PAY_TO, network: "eip155:84532", amountUsd: 0.01 }), /price or recipient changed/);
    await assert.rejects(h3.x.runApproved("pay", { url: api3.url, payTo: "0x2222222222222222222222222222222222222222", network: "eip155:84532", amountUsd: 0.6 }), /price or recipient changed/);
    assert.equal(api3.seen.length, 0);
  } finally { api3.server.close(); }
});

test("a non-402 page is just read", async () => {
  const server = http.createServer((q, s) => s.end("free page"));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try { const r = await harness().x.pay({ url: "http://127.0.0.1:" + server.address().port + "/" }); assert.equal(r.paid, 0); assert.equal(r.body, "free page"); }
  finally { server.close(); }
});
