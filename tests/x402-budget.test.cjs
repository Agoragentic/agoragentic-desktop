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

test("changing sessions with the same address after signing cannot dispatch a payment", async () => {
  const loop = loopback(), account = privateKeyToAccount(generatePrivateKey());
  let sessionKey = "walletconnect:session-1", state = { wallet: {} }, observedSignal;
  const controller = new AbortController();
  const wallet = { signer: (_network, options = {}) => ({ address: account.address, sessionKey,
    signTypedData: async args => { observedSignal = options.signal; const signature = await account.signTypedData(args); sessionKey = "browser:session-2"; return signature; },
  }) };
  const x = createX402({ wallet, getState: () => state, updateState: fn => { const next = structuredClone(state); fn(next); state = next; },
    trustCheck: async () => ({ decision: "allow" }), fetchImpl: loop.fetchImpl });
  await assert.rejects(x.pay({ url: URL, signal: controller.signal }), /session changed/);
  assert.equal(observedSignal, controller.signal);
  assert.equal(loop.calls.length, 1, "the paid request is never sent");
  assert.equal(state.wallet.paymentReservations[0].status, "unknown");
});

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

test("a cancelled agent wallet request cannot start signing after an uncooperative quote ends", async () => {
  const fixture = loopback();
  let entered, release, signerCalls = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const delay = new Promise(resolve => { release = resolve; });
  const h = harness({
    signTypedData: async () => { signerCalls++; assert.fail("Cancelled request reached signing"); },
    loop: { ...fixture, fetchImpl: async (...args) => { entered(args[1].signal); await delay; return fixture.fetchImpl(...args); } },
  });
  const controller = new AbortController();
  const pending = h.x.tools({})[0].execute({ url: URL }, controller.signal);
  const transportSignal = await started;
  controller.abort();
  assert.equal(transportSignal.aborted, true);
  release();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(signerCalls, 0);
  assert.equal(h.state().wallet.paymentReservations?.length || 0, 0);
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].signal.aborted, true);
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

function postApprovalHarness({ loop = loopback(), allowed = () => true, now = Date.now, trust = "allow" } = {}) {
  const { createMcpConnectors } = require("../src/mcp-connectors.cjs");
  const account = privateKeyToAccount(generatePrivateKey());
  const who = { agentId: "worker", agentName: "Worker", conversationId: "c" };
  let state = { conversations: [{ id: "c", messages: [] }], wallet: { agentBudgets: { worker: budget(account.address) } } };
  let signs = 0;
  const io = { getState: () => structuredClone(state), updateState: fn => {
    const next = structuredClone(state); const result = fn(next); state = next; return result;
  } };
  loop.setPayer?.(account.address);
  function open() {
    let x;
    const mcp = createMcpConnectors({ ...io, now, builtins: { "builtin:x402": (tool, args, identity) => x.runApproved(tool, args, identity) } });
    x = createX402({ ...io, now, allowed, fetchImpl: loop.fetchImpl, queueApproval: mcp.queue,
      trustCheck: async () => ({ decision: trust }),
      wallet: { signer: () => ({ address: account.address, signTypedData: async args => { signs++; return account.signTypedData(args); } }) } });
    const tool = x.tools(who)[0];
    return { x, mcp, request: (body = '{"title":"Fixture"}') => tool.execute({ url: URL, method: "POST", body }),
      requestGet: () => tool.execute({ url: URL, method: "GET" }) };
  }
  return { open, loop, signs: () => signs, ...io };
}

test("POST requires explicit request consent and separate exact charge consent without re-probing", async () => {
  const h = postApprovalHarness();
  const { mcp, request } = h.open();
  const first = await request();
  assert.equal(h.loop.calls.length, 0);
  const row = (await mcp.rpc("snapshot", { conversationId: "c" })).pending[0];
  assert.equal(row.id, first.pendingId);
  assert.equal(row.tool, "request");
  await mcp.rpc("approve", { pendingId: row.id });
  assert.equal(h.loop.calls.length, 1);
  assert.equal(h.loop.calls[0].method, "POST");
  assert.equal(h.loop.calls[0].body, '{"title":"Fixture"}');
  assert.equal(h.signs(), 0);
  const charge = (await mcp.rpc("snapshot", { conversationId: "c" })).pending[0];
  assert.equal(charge.tool, "pay");
  assert.equal(charge.args.amountUsd, 0.01);
  assert.equal((await request()).pendingId, charge.id);
  assert.equal(h.loop.calls.length, 1);
  const paid = await mcp.rpc("approve", { pendingId: charge.id });
  assert.equal(paid.status, "completed");
  assert.match(paid.output, /Paid/);
  assert.equal(h.signs(), 1);
  assert.equal(h.loop.calls.length, 2);
  assert.equal(h.loop.calls[1].method, "POST");
  assert.equal(h.loop.calls[1].body, h.loop.calls[0].body);
  assert.ok(h.loop.calls[1].headers["PAYMENT-SIGNATURE"]);
});

test("GET approval preserves ambiguous settlement and paid delivery in both journals", async () => {
  for (const loop of [loopback({ settle: false }), loopback({ deliveryError: Error("Synthetic socket closed after payment dispatch") })]) {
    const h = postApprovalHarness({ loop, trust: "ask" });
    const { mcp, requestGet } = h.open();
    const card = await requestGet();
    assert.equal(card.needsApproval, true);
    const result = await mcp.rpc("approve", { pendingId: card.pendingId });
    assert.equal(result.status, "unknown");
    const snapshot = await mcp.rpc("snapshot", { conversationId: "c" });
    assert.equal(snapshot.receipts.find(row => row.id === card.pendingId).status, "unknown");
    assert.equal(h.getState().conversations[0].messages.at(-1).mcpCall.status, "unknown");
    const wallet = h.getState().wallet;
    assert.equal([...(wallet.payments || []), ...(wallet.paymentReservations || [])].at(-1).status, "unknown");
    assert.equal(h.signs(), 1);
    await assert.rejects(mcp.rpc("approve", { pendingId: card.pendingId }), /already handled/);
    assert.equal(loop.calls.length, 3);
  }
});

test("a malformed payment challenge preserves the sent POST as uncertain", async () => {
  let requests = 0;
  const h = postApprovalHarness({ loop: { fetchImpl: async () => {
    requests++;
    return response(402, "{malformed", { "payment-required": "invalid challenge" });
  } } });
  const { mcp, request } = h.open();
  const card = await request();
  const result = await mcp.rpc("approve", { pendingId: card.pendingId });
  assert.equal(result.status, "unknown");
  assert.match(result.error, /POST was sent/);
  assert.equal((await request()).effectStatus, "unknown");
  assert.equal(requests, 1);
  assert.equal(h.signs(), 0);
});

test("denial and grant revocation stop the approved POST before dispatch", async () => {
  let allowed = true;
  const h = postApprovalHarness({ allowed: () => allowed });
  const { mcp, request } = h.open();
  const card = await request();
  await mcp.rpc("deny", { pendingId: card.pendingId });
  assert.equal(h.loop.calls.length, 0);
  const again = await request();
  allowed = false;
  const result = await mcp.rpc("approve", { pendingId: again.pendingId });
  assert.equal(result.status, "failed");
  assert.equal(h.loop.calls.length, 0);
  assert.equal(h.signs(), 0);
});

test("an ambiguous first POST survives restart and blocks another dispatch", async () => {
  const calls = [];
  const h = postApprovalHarness({ loop: { calls, fetchImpl: async (_url, init) => {
    calls.push(init);
    throw Error("Connection ended before a response arrived");
  } } });
  const { mcp, request } = h.open();
  const card = await request();
  assert.equal(calls.length, 0);
  assert.equal((await mcp.rpc("approve", { pendingId: card.pendingId })).status, "unknown");
  const resumed = h.open();
  assert.equal((await resumed.request()).effectStatus, "unknown");
  await assert.rejects(resumed.mcp.rpc("approve", { pendingId: card.pendingId }), /already handled/);
  assert.equal(calls.length, 1);
  assert.equal(h.signs(), 0);
});


test("an approved POST with a plain 200 response runs once and never creates a charge", async () => {
  const calls = [];
  const h = postApprovalHarness({ loop: { calls, fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return response(200, "Saved");
  } } });
  const { mcp, request } = h.open();
  const card = await request();
  assert.equal(calls.length, 0);
  const result = await mcp.rpc("approve", { pendingId: card.pendingId, args: { url: "http://changed.invalid" } });
  assert.equal(result.status, "completed");
  assert.match(result.output, /HTTP 200.*No charge/);
  assert.deepEqual(calls.map(c => [c.url, c.init.method]), [[URL, "POST"]]);
  assert.equal((await mcp.rpc("snapshot", { conversationId: "c" })).pending.length, 0);
  assert.equal(h.signs(), 0);
});

test("a POST charge is blocked after a restart if its first request's outcome was unknown", async () => {
  const h = postApprovalHarness();
  const { mcp, request, x } = h.open();
  const card = await request();
  await mcp.rpc("approve", { pendingId: card.pendingId });
  const charge = h.getState().mcpConnectors.pending.find(row => row.tool === "pay");
  assert.equal(charge.args.requestApprovalId, card.pendingId);
  h.updateState(s => { s.mcpConnectors.pending.find(row => row.id === card.pendingId).status = "running"; });
  await assert.rejects(x.runApproved("pay", charge.args, charge), /no matching completed request receipt/);
  const resumed = h.open();
  assert.equal((await resumed.mcp.rpc("snapshot", { conversationId: "c" })).pending.length, 0);
  assert.equal((await resumed.request()).effectStatus, "unknown");
  assert.equal(h.loop.calls.length, 1);
  assert.equal(h.signs(), 0);
});

test("ambiguous paid POST delivery is retained without an unsigned replay", async () => {
  const h = postApprovalHarness({ loop: loopback({ deliveryError: Error("Connection ended after sending") }) });
  const { mcp, request } = h.open();
  const card = await request();
  await mcp.rpc("approve", { pendingId: card.pendingId });
  const charge = (await mcp.rpc("snapshot", { conversationId: "c" })).pending[0];
  assert.equal((await mcp.rpc("approve", { pendingId: charge.id })).status, "unknown");
  assert.equal(h.getState().wallet.paymentReservations[0].status, "unknown");
  assert.equal(h.loop.calls.length, 2);
  assert.equal(h.signs(), 1);
  assert.equal((await h.open().request()).effectStatus, "unknown");
  assert.equal(h.loop.calls.length, 2);
});

test("legacy POST charge approvals cannot send a request or sign", async () => {
  const h = postApprovalHarness();
  const { x } = h.open();
  await assert.rejects(x.runApproved("pay", { url: URL, method: "POST", body: "fixture" }), /no initial request receipt/);
  assert.equal(h.loop.calls.length, 0);
  assert.equal(h.signs(), 0);
});

test("an expired waiting POST is replaced only with a fresh approval card", async () => {
  let time = Date.parse("2026-12-01T00:00:00Z");
  const h = postApprovalHarness({ now: () => time });
  const { mcp, request } = h.open();
  const old = await request();
  time += 24 * 3600000;
  const fresh = await request();
  assert.notEqual(fresh.pendingId, old.pendingId);
  const snap = await mcp.rpc("snapshot", { conversationId: "c" });
  assert.deepEqual(snap.pending.map(row => row.id), [fresh.pendingId]);
  assert.equal(snap.receipts.find(row => row.id === old.pendingId).status, "expired");
  assert.equal(h.loop.calls.length, 0);
  assert.equal(h.signs(), 0);
});
