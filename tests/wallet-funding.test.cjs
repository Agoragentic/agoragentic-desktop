"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createWalletFunding, NETWORKS, decimalUnits } = require("../src/wallet-funding.cjs");
const { openStore } = require("../src/store.cjs");
const address = "0x1111111111111111111111111111111111111111", chain = "eip155:8453";
function harness(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "funding-"));
  const store = openStore(dir);
  store.updateState(s => { s.personalAgents = { agents: [{id:"a",name:"Prime",tools:[]}] }; s.conversations = [{id:"chat-a",agentId:"a",messages:[]}]; s.wallet = {session:{address,chain,topic:"t1"}}; });
  const seen = [];
  const wallet = { verify: async () => { const s = store.getState().wallet.session; if (!s) throw Error("Connect first"); return s; },
    rpc: async () => ({connected:!!store.getState().wallet.session,address,chain}) };
  const fetchImpl = async (url, init) => {
    const p = JSON.parse(init.body); seen.push({url,...p});
    const results = {eth_chainId:"0x2105",eth_blockNumber:"0x123",eth_call:"0x1312d00",eth_getBalance:"0x10"};
    return {ok:true,text:async()=>JSON.stringify({jsonrpc:"2.0",id:1,result:results[p.method]})};
  };
  const funding = createWalletFunding({...store,wallet,fetchImpl: options.fetchImpl || fetchImpl});
  return {funding,store,seen,dir,wallet};
}
test("receive instructions bind exact native USDC, network, address and units; never call the network or a signer", async () => {
  const h = harness();
  const r = await h.funding.rpc("receive",{amount:"12.345678"});
  assert.equal(r.address,address); assert.equal(r.token,NETWORKS[chain].token);
  assert.equal(r.uri,"ethereum:"+NETWORKS[chain].token+"@8453/transfer?address="+address+"&uint256=12345678");
  assert.match(r.qrSvg,/<svg/); assert.equal(h.seen.length,0);
  assert.equal(h.store.getState().wallet.payments,undefined);
  await assert.rejects(h.funding.rpc("receive",{amount:"0"}),/above zero/);
});
test("amounts reject scientific notation, signs, overprecision, nonfinite, excess and inherited keys", async () => {
  for(const x of ["-1","+1","1e3","1.0000001","NaN","Infinity","1001"," 1","01"]) assert.throws(()=>decimalUnits(x));
  assert.equal(decimalUnits("0.000001"),1n);
  const h=harness(); await assert.rejects(h.funding.rpc("setAgentBudget",{agentId:"__proto__",perPaymentUsd:"1",monthlyUsd:"10"}),/existing agent/);
});
test("balance checks fixed network and block, persists observation and restores from disk",async()=>{
  const h=harness(); const b=await h.funding.rpc("refreshBalance");
  assert.equal(b.usdc,"20.000000"); assert.equal(b.blockNumber,"291");
  assert.deepEqual(h.seen.map(s=>s.method),["eth_chainId","eth_blockNumber","eth_call","eth_getBalance"]);
  assert.ok(h.seen.every(s=>s.url===NETWORKS[chain].rpc));
  assert.equal(h.seen[2].params[1],"0x123"); assert.equal(h.seen[3].params[1],"0x123");
  const restarted=createWalletFunding({...openStore(h.dir),wallet:h.wallet});
  assert.equal((await restarted.rpc("snapshot")).balance.usdc,"20.000000");
  h.store.updateState(s=>{s.wallet.session.topic="t2";});
  assert.equal((await h.funding.rpc("snapshot")).balance,null,"same account new session hides prior observation");
});
test("wrong-chain, malformed and unavailable RPCs cannot write a balance",async()=>{
  for(const result of ["0x1","bad",null]) {
    const h=harness({fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({result})})});
    await assert.rejects(h.funding.rpc("refreshBalance")); assert.equal(h.store.getState().wallet.balance,undefined);
  }
});
test("account change while refresh is in flight rejects the observation",async()=>{
  let h;
  h=harness({fetchImpl:async(_,init)=>{
    const p=JSON.parse(init.body);
    if(p.method==="eth_call")h.store.updateState(s=>{s.wallet.session.topic="new";});
    return {ok:true,text:async()=>JSON.stringify({result:p.method==="eth_chainId"?"0x2105":"0x1"})};
  }});
  await assert.rejects(h.funding.rpc("refreshBalance"),/Wallet changed/); assert.equal(h.store.getState().wallet.balance,undefined);
});
test("per-agent budget is durable and zero pauses; saving never grants payment permission or transfers funds",async()=>{
  const h=harness();
  await h.funding.rpc("setAgentBudget",{agentId:"a",perPaymentUsd:"0.1",monthlyUsd:"0.3"});
  const state=openStore(h.dir).getState();
  assert.equal(state.wallet.agentBudgets.a.monthlyUsd,0.3);
  assert.deepEqual(state.personalAgents.agents[0].tools,[]);
  assert.equal(state.wallet.payments,undefined); assert.equal(h.seen.length,0);
  assert.match(state.conversations[0].messages[0].content,/No payment was made/);
  await h.funding.rpc("setAgentBudget",{agentId:"a",perPaymentUsd:"0",monthlyUsd:"0"});
  assert.equal(h.store.getState().wallet.agentBudgets.a.monthlyUsd,0);
  await assert.rejects(h.funding.rpc("setAgentBudget",{agentId:"a",perPaymentUsd:"2",monthlyUsd:"1"}),/cannot exceed/);
});
