"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createWalletConnect } = require("../src/wallet-connect.cjs");

function fakeSignClient() {
  const calls = { init: [], connect: [], request: [], disconnect: [] };
  let approve;
  const client = { on() {}, async connect(o) { calls.connect.push(o); return { uri: "wc:abc@2?relay-protocol=irn&symKey=x", approval: () => new Promise((r) => (approve = r)) }; },
    async request(o) { calls.request.push(o); return "0xsigned"; }, async disconnect(o) { calls.disconnect.push(o); } };
  return { calls, approve: (s) => approve(s), SignClient: { init: async (o) => { calls.init.push(o); return client; } } };
}
function harness() {
  let s = {}; const f = fakeSignClient();
  const w = createWalletConnect({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "wc-")), getState: () => s, updateState: (fn) => { const n = structuredClone(s); fn(n); s = n; }, SignClient: f.SignClient });
  return { w, f, state: () => s };
}

test("pairing needs the user's own project ID, then shows a link and stores the session from the wallet", async () => {
  const h = harness();
  await assert.rejects(h.w.rpc("connect"), /project ID/);
  await assert.rejects(h.w.rpc("setProjectId", { projectId: "nope" }), /32 letters/);
  await h.w.rpc("setProjectId", { projectId: "0123456789abcdef0123456789abcdef" });
  const { uri } = await h.w.rpc("connect");
  assert.match(uri, /^wc:/);
  assert.deepEqual(h.f.calls.connect[0].optionalNamespaces.eip155.chains, ["eip155:8453", "eip155:84532"]);
  assert.equal(h.f.calls.init[0].projectId, "0123456789abcdef0123456789abcdef");
  h.f.approve({ topic: "t1", namespaces: { eip155: { accounts: ["eip155:8453:0xAbC0000000000000000000000000000000000001"] } }, peer: { metadata: { name: "Rainbow" } } });
  await new Promise((r) => setTimeout(r, 10));
  const st = h.w.status();
  assert.equal(st.connected, true); assert.equal(st.address, "0xAbC0000000000000000000000000000000000001"); assert.equal(st.chainName, "Base"); assert.equal(st.walletName, "Rainbow");
  assert.equal(JSON.stringify(h.state()).includes("privateKey"), false);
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
