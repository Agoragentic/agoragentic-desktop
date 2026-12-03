"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createWalletConnect, fileStorage } = require("../src/wallet-connect.cjs");
const { randomBytes, createCipheriv, createDecipheriv } = require("node:crypto");
function codec() {
  const key = randomBytes(32);
  return { encrypt: (text) => { const iv=randomBytes(12), c=createCipheriv("aes-256-gcm",key,iv); const data=Buffer.concat([c.update(text,"utf8"),c.final()]); return Buffer.concat([iv,c.getAuthTag(),data]).toString("base64"); },
    decrypt: (value) => { const b=Buffer.from(value,"base64"), d=createDecipheriv("aes-256-gcm",key,b.subarray(0,12)); d.setAuthTag(b.subarray(12,28)); return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString("utf8"); } };
}

function fakeSignClient() {
  const calls = { init: [], connect: [], request: [], disconnect: [] };
  let approve; const sessions = new Map(), events = {};
  const client = { on(name,fn) { events[name]=fn; }, session: { get: (topic) => sessions.get(topic) }, async connect(o) { calls.connect.push(o); return { uri: "wc:abc@2?relay-protocol=irn&symKey=x", approval: () => new Promise((r) => (approve = r)) }; },
    async request(o) { calls.request.push(o); return "0xsigned"; }, async disconnect(o) { calls.disconnect.push(o); } };
  return { calls, client, events, sessions, approve: (s) => { s.expiry ??= Math.floor(Date.now()/1000)+3600; for(const n of Object.values(s.namespaces||{})) n.methods ??= ["eth_signTypedData_v4"]; sessions.set(s.topic,s); approve(s); }, SignClient: { init: async (o) => { calls.init.push(o); return client; } } };
}
function harness() {
  let s = {}; const f = fakeSignClient();
  const io = { ...codec(), dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "wc-")), getState: () => s, updateState: (fn) => { const n = structuredClone(s); fn(n); s = n; }, SignClient: f.SignClient };
  const w = createWalletConnect(io);
  return { w, f, io, state: () => s };
}

test("pairing uses the publishable Agoragentic default and stores the session from the wallet", async () => {
  const h = harness();
  await assert.rejects(h.w.rpc("setProjectId", { projectId: "nope" }), /32 hexadecimal/);
  const { uri } = await h.w.rpc("connect");
  assert.match(uri, /^wc:/);
  assert.deepEqual(h.f.calls.connect[0].optionalNamespaces.eip155.chains, ["eip155:8453", "eip155:84532"]);
  assert.equal(h.f.calls.init[0].projectId, "ef556ad17c939b999957f1ae4200be9c");
  assert.equal(h.w.status().usingDefaultProjectId, true);
  h.f.approve({ topic: "t1", namespaces: { eip155: { accounts: ["eip155:8453:0xAbC0000000000000000000000000000000000001"] } }, peer: { metadata: { name: "Rainbow" } } });
  await new Promise((r) => setTimeout(r, 10));
  const st = h.w.status();
  assert.equal(st.connected, true); assert.equal(st.address, "0xAbC0000000000000000000000000000000000001"); assert.equal(st.chainName, "Base"); assert.equal(st.walletName, "Rainbow");
  assert.equal(JSON.stringify(h.state()).includes("privateKey"), false);
});

test("advanced project override replaces the default and clearing returns to it", async () => {
  const h = harness();
  await h.w.rpc("setProjectId", { projectId: "0123456789abcdef0123456789abcdef" });
  assert.equal(h.w.status().usingDefaultProjectId, false);
  await h.w.rpc("setProjectId", { projectId: "" });
  assert.equal(h.w.status().usingDefaultProjectId, true);
  await h.w.rpc("connect");
  assert.equal(h.f.calls.init[0].projectId, "ef556ad17c939b999957f1ae4200be9c");
});

test("signing goes to the wallet as eth_signTypedData_v4 with the domain types; disconnect forgets the session", async () => {
  const h = harness();
  await h.w.rpc("setProjectId", { projectId: "0123456789abcdef0123456789abcdef" });
  await h.w.rpc("connect");
  h.f.approve({ topic: "t1", namespaces: { eip155: { accounts: ["eip155:84532:0x00000000000000000000000000000000000000aa"] } } });
  await new Promise((r) => setTimeout(r, 10));
  const sig = await h.w.signer("eip155:84532").signTypedData({ domain: { name: "USDC", version: "2", chainId: 84532, verifyingContract: "0x036cbd53842c5426634e7929541ec2318f3dcf7e" },
    types: { TransferWithAuthorization: [{ name: "value", type: "uint256" }] }, primaryType: "TransferWithAuthorization", message: { value: 10000n } });
  assert.equal(sig, "0xsigned");
  const req = h.f.calls.request[0];
  assert.equal(req.request.method, "eth_signTypedData_v4"); assert.equal(req.chainId, "eip155:84532");
  const typed = JSON.parse(req.request.params[1]);
  assert.deepEqual(typed.types.EIP712Domain.map((x) => x.name), ["name", "version", "chainId", "verifyingContract"]);
  assert.equal(typed.message.value, "10000");
  await h.w.rpc("disconnect");
  assert.equal(h.w.status().connected, false); assert.equal(h.w.signer(), null);
});

const account = "eip155:8453:0x1111111111111111111111111111111111111111";
const turn = () => new Promise(r=>setImmediate(r));
async function paired() {
  const h=harness(); await h.w.rpc("setProjectId",{projectId:"0123456789abcdef0123456789abcdef"});
  await h.w.rpc("connect"); h.f.approve({topic:"t1",namespaces:{eip155:{accounts:[account]}}}); await turn(); return h;
}
test("restart validates SDK session, expiry and signing methods instead of trusting saved metadata",async()=>{
  const h=await paired(), restarted=createWalletConnect(h.io);
  assert.equal(restarted.status().connected,false);
  assert.equal((await restarted.rpc("status")).connected,true);
  assert.equal(h.f.calls.init[0].telemetryEnabled,false);
  h.f.sessions.get("t1").expiry=1;
  assert.equal((await restarted.rpc("status")).connected,false);
  const j=await paired(); j.f.sessions.get("t1").namespaces.eip155.methods=[];
  await assert.rejects(j.w.verify(),/did not approve/);
});
test("disconnect cancels a pending pairing and late approval cannot restore it",async()=>{
  const h=harness(); await h.w.rpc("setProjectId",{projectId:"0123456789abcdef0123456789abcdef"});
  await h.w.rpc("connect"); await assert.rejects(h.w.rpc("connect"),/already waiting/);
  await h.w.rpc("disconnect"); h.f.approve({topic:"late",namespaces:{eip155:{accounts:[account]}}}); await turn();
  assert.equal(h.w.status().connected,false); assert.equal(h.state().wallet.session,undefined);
  assert.equal(h.f.calls.disconnect[0].topic,"late");
});
test("unsupported accounts and expiry reject pairing; unrelated session deletion does not disconnect active wallet",async()=>{
  const h=await paired(); h.f.events.session_delete({topic:"other"}); assert.equal(h.w.status().connected,true);
  h.f.events.session_event({topic:"t1",params:{event:{name:"accountsChanged"}}}); assert.equal(h.w.status().connected,false);
  await h.w.rpc("connect"); h.f.approve({topic:"bad",namespaces:{eip155:{accounts:["eip155:1:0x1111111111111111111111111111111111111111"]}}}); await turn();
  assert.equal(h.w.status().connected,false); assert.match(h.w.status().error,/unsupported/);
});
test("wallet cannot sign for another chain or after account revocation",async()=>{
  const h=await paired();
  await assert.rejects(h.w.signTypedData({domain:{chainId:84532},types:{},primaryType:"T",message:{}},"eip155:84532"),/network/);
  assert.equal(h.f.calls.request.length,0);
  h.f.sessions.get("t1").namespaces.eip155.accounts=[];
  await assert.rejects(h.w.signTypedData({domain:{chainId:8453},types:{},primaryType:"T",message:{}}),/account or network/);
  assert.equal(h.f.calls.request.length,0);
});
test("SDK secrets migrate from plaintext to encrypted atomic storage and corruption fails closed",async()=>{
  const h=harness(), file=path.join(h.io.dataDir,"walletconnect.json");
  fs.writeFileSync(file,JSON.stringify({sessionSecret:"fixture-only-secret"}));
  const storage=fileStorage(file,h.io);
  assert.equal(await storage.getItem("sessionSecret"),"fixture-only-secret");
  assert.equal(fs.readFileSync(file,"utf8").includes("fixture-only-secret"),false);
  await storage.setItem("next",{n:1}); assert.deepEqual(await fileStorage(file,h.io).getItem("next"),{n:1});
  fs.writeFileSync(file,"corrupt"); assert.throws(()=>fileStorage(file,h.io));
  assert.throws(()=>fileStorage(file),/Secure/);
});
