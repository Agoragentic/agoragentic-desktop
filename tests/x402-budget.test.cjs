"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { generatePrivateKey, privateKeyToAccount } = require("viem/accounts");
const crypto = require("node:crypto");
const { createX402, USDC } = require("../src/x402-pay.cjs");

const PAY_TO = "0x1111111111111111111111111111111111111111";
const NETWORK = "eip155:84532";
const URL = "http://synthetic.local/data";

function response(status, body, extra = {}) {
  const headers = new Headers(extra);
  return { status, ok: status >= 200 && status < 300, headers, text: async () => body,
    clone() { return { json: async () => JSON.parse(body) }; } };
}
function loopback({ amount = "10000", settle = true, status = 200, settlementOverride = {}, deliveryError = null } = {}) {
  const calls = []; let payer = PAY_TO;
  const required = { x402Version: 2, error: "Payment required", resource: { url: URL }, accepts: [{ scheme: "exact", network: NETWORK, amount, asset: USDC[NETWORK], payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USDC", version: "2" } }] };
  return { calls, fetchImpl: async (_url, init) => {
    calls.push(init);
    if (!init.headers["PAYMENT-SIGNATURE"] && !init.headers["payment-signature"] && !init.headers["x-payment"]) return response(402, JSON.stringify(required), { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(required)).toString("base64"), "content-type": "application/json" });
    if (deliveryError) throw deliveryError;
    const headers = settle ? { "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: true, transaction: "0x" + "a".repeat(64), network: NETWORK, payer, ...settlementOverride })).toString("base64") } : {};
    return response(status, JSON.stringify({ ok: status === 200 }), headers);
  }, setPayer(value) { payer = value; } };
}
function harness({ budget = null, allowed = true, limits, loop = loopback(), signTypedData, signDelay, signerAddress } = {}) {
  const account = privateKeyToAccount(generatePrivateKey());
  const address = signerAddress || account.address;
  let state = { wallet: { ...(limits ? { limits } : {}), ...(budget ? { agentBudgets: { worker: budget(address) } } : {}) } };
  const signer = { address, signTypedData: signTypedData || (async (args) => { if (signDelay) await signDelay(); return account.signTypedData(args); }) };
  loop.setPayer(address);
  const x = createX402({ wallet: { signer: () => signer }, getState: () => state,
    updateState: (fn) => { const next = structuredClone(state); fn(next); state = next; },
    trustCheck: async () => ({ decision: "allow" }), fetchImpl: loop.fetchImpl,
    allowed: () => allowed });
  return { x, account, loop, state: () => state, address, signer, updateState: fn => {const next=structuredClone(state);fn(next);state=next;} };
}
const budget = (address, monthlyUsd = 1, perPaymentUsd = 1) => ({ address, chain: NETWORK, monthlyUsd, perPaymentUsd });

test("agent budget binds permission, address, network, and durable paid receipt", async () => {
  const h = harness({ budget: (a) => budget(a, 1, 0.01) });
  const r = await h.x.pay({ url: URL, who: { agentId: "worker", agentName: "Worker" } });
  assert.equal(r.outcome, "paid"); assert.equal(r.paid, 0.01);
  const receipt = h.state().wallet.payments[0];
  assert.equal(receipt.agentId, "worker"); assert.equal(receipt.address.toLowerCase(), h.address.toLowerCase());
  assert.equal(receipt.network, NETWORK); assert.equal(receipt.amountMicros, "10000"); assert.equal(receipt.tx, "0x" + "a".repeat(64));
});

test("denied or mismatched agents never sign", async () => {
  const denied = harness({ budget: (a) => budget(a), allowed: false });
  await assert.rejects(denied.x.pay({ url: URL, who: { agentId: "worker" } }), /not currently allowed/);
  assert.equal(denied.loop.calls.length, 0);
  const other = "0x2222222222222222222222222222222222222222";
  const mismatch = harness({ budget: () => budget(other) });
  const result = await mismatch.x.pay({ url: URL, who: { agentId: "worker" } });
  assert.match(result.refused, /does not match/); assert.equal(mismatch.loop.calls.length, 1);
});

test("agent budget cannot widen the global per-payment cap", async () => {
  const h = harness({ budget: (a) => budget(a, 5, 5), limits: { perPaymentUsd: 1, monthlyUsd: 10 }, loop: loopback({ amount: "2000000" }) });
  const r = await h.x.pay({ url: URL, who: { agentId: "worker" } });
  assert.match(r.refused, /over your limit of \$1\.00 per payment/); assert.equal(h.loop.calls.length, 1);
});

test("host identity wins over forged queued agent identity and approved address is bound", async () => {
  const account = privateKeyToAccount(generatePrivateKey()); const queued = [];
  const loop = loopback(); let state = { wallet: { agentBudgets: { worker: budget(account.address) } } };
  const x = createX402({ wallet: { signer: () => ({ address: account.address, signTypedData: (a) => account.signTypedData(a) }) }, getState: () => state,
    updateState: (fn) => { const next = structuredClone(state); fn(next); state = next; }, trustCheck: async () => ({ decision: "ask" }), queueApproval: (p) => { queued.push(p); return "card"; }, fetchImpl: loop.fetchImpl, allowed: (id) => id === "worker" });
  await x.pay({ url: URL, who: { agentId: "worker" } });
  assert.equal(queued[0].args.address, account.address);
  const forged = { ...queued[0].args, agentId: "other", address: "0x3333333333333333333333333333333333333333" };
  await assert.rejects(x.runApproved("pay", forged, { agentId: "worker" }), /approved wallet address changed/);
  assert.equal(loop.calls.length, 1);
});

test("reservation is written before signing and prevents concurrent monthly overspend", async () => {
  const loop = loopback(); let release; let signs = 0;
  const h = harness({ budget: (a) => budget(a, 0.01, 0.01), loop, signDelay: async () => { signs++; if (signs === 1) await new Promise((resolve) => { release = resolve; }); } });
  const first = h.x.pay({ url: URL, who: { agentId: "worker" } });
  while (!release) await new Promise((r) => setImmediate(r));
  assert.match((await h.x.pay({ url: URL+"?different-intent", who: { agentId: "worker" } })).refused, /monthly/);
  release(); await first; assert.equal(h.state().wallet.payments.length, 1);
});

test("HTTP 200 without settlement is unknown and retained, never paid", async () => {
  const h = harness({ loop: loopback({ settle: false }) });
  const r = await h.x.pay({ url: URL });
  assert.equal(r.outcome, "unknown"); assert.equal(r.paid, 0); assert.equal(h.state().wallet.payments[0].outcome, "unknown");
  assert.equal(h.state().wallet.paymentReservations?.length || 0, 0);
});

test("explicit wallet refusal releases the pre-submit reservation", async () => {
  const h = harness({ signTypedData: async () => { const e = Error("User rejected request"); e.code = 4001; throw e; } });
  await assert.rejects(h.x.pay({ url: URL }), /User rejected/);
  assert.equal(h.state().wallet.paymentReservations[0].status, "released");
});

test("malformed approvals and exact amounts are rejected before signing", async () => {
  const h = harness();
  await assert.rejects(h.x.runApproved("pay", { url: URL, payTo: PAY_TO, network: NETWORK, amountUsd: 0 }), /approval amount is invalid/);
  await assert.rejects(h.x.runApproved("pay", { url: URL, payTo: PAY_TO, network: NETWORK, amountUsd: 0.02 }), /price or recipient changed/);
  assert.equal(h.loop.calls.length, 2); // both requests only fetched the unpaid offer
});

test("manual approval requires the currently connected wallet address", async () => {
  const h = harness();
  const r = await h.x.runApproved("pay", { url: URL, payTo: PAY_TO, network: NETWORK, amountUsd: 0.01 });
  assert.match(r, /fresh quote/); assert.equal(h.loop.calls.length, 1);
});

test("restart recovers submitted intent as unknown and refuses an automatic retry", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const fingerprint = crypto.createHash("sha256").update(JSON.stringify({ agentId: null, address: account.address.toLowerCase(), network: NETWORK, method: "GET", url: URL, body: null, payTo: PAY_TO, amountMicros: "10000" })).digest("hex");
  const loop = loopback(); let state = { wallet: { paymentReservations: [{ id: "old", status: "submitted", outcome: "submitted", at: new Date().toISOString(), intentFingerprint: fingerprint }] } };
  const x = createX402({ wallet: { signer: () => ({ address: account.address, signTypedData: (args) => account.signTypedData(args) }) }, getState: () => state,
    updateState: (fn) => { const next = structuredClone(state); fn(next); state = next; }, trustCheck: async () => ({ decision: "allow" }), fetchImpl: loop.fetchImpl });
  const r = await x.pay({ url: URL });
  assert.equal(r.outcome, "unknown"); assert.equal(r.receipt_id, "old"); assert.equal(loop.calls.length, 1); assert.equal(state.wallet.paymentReservations[0].status, "unknown");
});

test("actual unknown payment retains fingerprint and blocks retry across restart", async () => {
  let signs=0;
  const h=harness({loop:loopback({settle:false}),signDelay:async()=>{signs++;}});
  const first=await h.x.pay({url:URL});
  assert.match(h.state().wallet.payments[0].intentFingerprint,/^[a-f0-9]{64}$/);
  const restored=JSON.parse(JSON.stringify(h.state()));
  const restarted=createX402({wallet:{signer:()=>h.signer},getState:()=>restored,updateState:fn=>fn(restored),fetchImpl:h.loop.fetchImpl,trustCheck:async()=>({decision:'allow'})});
  const retry=await restarted.pay({url:URL});
  assert.equal(retry.receipt_id,first.receipt_id);assert.match(retry.refused,/already has/);assert.equal(signs,1);
});

test("concurrent identical intent returns the held receipt before a second signature",async()=>{
  let release,signs=0;
  const h=harness({signDelay:async()=>{signs++;await new Promise(r=>release=r);}});
  const first=h.x.pay({url:URL});
  while(!release)await new Promise(r=>setImmediate(r));
  const retry=await h.x.pay({url:URL});
  assert.match(retry.refused,/already has/);assert.equal(signs,1);
  release();await first;
});

test("reduced or removed agent budgets and global caps stop dispatch after signing",async()=>{
  for(const change of [s=>s.wallet.agentBudgets.worker.perPaymentUsd=0,s=>s.wallet.agentBudgets.worker.monthlyUsd=0,s=>delete s.wallet.agentBudgets.worker,s=>s.wallet.limits={perPaymentUsd:0,monthlyUsd:0}]){
    const h=harness({budget:a=>budget(a),signDelay:async()=>change(h.state())});
    const result=await h.x.pay({url:URL,who:{agentId:'worker'}});
    assert.equal(result.outcome,'unknown');assert.equal(h.loop.calls.length,1);assert.equal(h.state().wallet.paymentReservations[0].status,'unknown');
  }
});

test("disconnected signer after signature cannot dispatch",async()=>{
  const account=privateKeyToAccount(generatePrivateKey()),loop=loopback();let state={},connected=true;
  const signer={address:account.address,signTypedData:async a=>{connected=false;return account.signTypedData(a);}};
  const x=createX402({wallet:{signer:()=>connected?signer:null},getState:()=>state,updateState:fn=>fn(state),fetchImpl:loop.fetchImpl,trustCheck:async()=>({decision:'allow'})});
  const r=await x.pay({url:URL});assert.equal(r.outcome,'unknown');assert.equal(loop.calls.length,1);
});

test("HTTP errors and misleading post-dispatch refusals keep budget held",async()=>{
  for(const spec of [{settle:false,status:500},{deliveryError:Object.assign(Error('User rejected request'),{code:4001})}]){
    const h=harness({loop:loopback(spec)});
    try{await h.x.pay({url:URL});}catch(e){assert.equal(e.code,4001);}
    const state=await h.x.rpc('payments');assert.equal(state.spentThisMonth,0.01);
    assert.equal([...state.payments,...state.reservations][0].status,'unknown');
  }
  const paid=harness({loop:loopback({status:500})});const r=await paid.x.pay({url:URL});
  assert.equal(r.outcome,'paid');assert.equal(paid.state().wallet.payments[0].resourceOutcome,'failed');
});

test("settlement mismatches never count as a confirmed payment",async()=>{
  for(const settlementOverride of [{network:'eip155:8453'},{payer:PAY_TO},{transaction:'0xabc'},{success:false}]){
    const h=harness({loop:loopback({settlementOverride})});const r=await h.x.pay({url:URL});
    assert.equal(r.outcome,'unknown');assert.equal(r.paid,0);assert.equal(r.tx,null);
  }
});

test("explicit global and agent caps above the SDK default permit only the checked offer",async()=>{
  const h=harness({budget:a=>budget(a,3,2),limits:{perPaymentUsd:2,monthlyUsd:3},loop:loopback({amount:'2000000'})});
  const r=await h.x.pay({url:URL,who:{agentId:'worker'}});assert.equal(r.outcome,'paid');assert.equal(r.paid,2);
  const next=await h.x.pay({url:URL+'?second',who:{agentId:'worker'}});assert.match(next.refused,/monthly/);assert.equal(h.state().wallet.payments.length,1);
});
