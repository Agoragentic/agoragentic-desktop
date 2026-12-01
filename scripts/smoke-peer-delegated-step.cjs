"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const bundleRoot = process.env.PEER_BUNDLE_ROOT || path.resolve(__dirname, "..");
const modulePath = name => fs.existsSync(path.join(bundleRoot, name)) ? path.join(bundleRoot, name) : path.join(bundleRoot, "peer", name);
const { createStepQueue } = require(modulePath("step-queue.cjs"));
const { createTailnetCompanion } = require(fs.existsSync(path.join(bundleRoot, "tailnet-companion.cjs")) ? path.join(bundleRoot, "tailnet-companion.cjs") : path.join(bundleRoot, "src", "tailnet-companion.cjs"));

const http=require("node:http");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const state = { workspace: { agents: [{ id: "prime" }] }, roomLibrary: { rooms: [{ id: "room", memberAgentIds: ["prime"] }] }, conversations: [{ roomId: "room" }] };
const status = () => ({ BackendState: "Running", Self: { Online: true, TailscaleIPs: ["100.100.1.2"] }, Peer: { peer: { Online: true, ID: "peer-a", TailscaleIPs: ["100.100.1.3"] } } });

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agora-peer-bundle-"));
  const token = "Z".repeat(43);
  let busy = true, executions=0;
  const execute=async payload=>{executions++;return "Completed "+payload.objective;};
  const server=http.createServer(async(req,res)=>{
    res.setHeader("content-type","application/json");
    if(req.url==="/health")return res.end(JSON.stringify({queue:{active:busy?1:0,waiting:0}}));
    let body="";for await(const chunk of req)body+=chunk;
    const data=JSON.parse(body);
    if(req.url!=="/v1/chat/completions" || data.tools || data.model!=="blackbox-prime-qwen:27b")return res.writeHead(400).end();
    executions++;res.end(JSON.stringify({choices:[{finish_reason:"stop",message:{role:"assistant",content:"Completed "+data.messages.at(-1).content}}]}));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  function buildQueue(){
    return process.env.PEER_BUNDLE_ROOT ?
      require(modulePath("blackbox-peer.cjs")).createDelegatedWorker({directory,endpoint:"http://127.0.0.1:"+server.address().port+"/v1",checkMs:25}):
      createStepQueue({directory,capacity:async()=>({active:busy?1:0,waiting:0}),run:execute,checkMs:25});
  }
  let queue=buildQueue();
  const make = () => createTailnetCompanion({ getState: () => state, testAdapter: true, execFile: async () => status(), delegatedQueue: queue, onPacket: async () => "legacy" });
  let receiver = make();
  const offer = await receiver.start({ roomIds: ["room"], token, port: 0 });
  let base = offer.offerUrl;
  const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };
  const call = async (route, body) => {
    const response = await fetch(base + route, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: response.status, value: await response.json() };
  };
  const packet = { id: "step-restart", goalId: "goal-restart", objective: "Review the queued milestone." };
  const accepted = await call("/v1/delegated-step", packet);
  assert.equal(accepted.status, 202, JSON.stringify(accepted)); assert.equal(accepted.value.status, "queued", JSON.stringify(accepted));
  assert.equal((await call("/v1/delegated-result", { id: packet.id })).value.status, "queued");
  for(let i=0;i<80 && !(await call("/v1/delegated-result",{id:packet.id})).value.busyAt;i++)await wait(25);
  assert.ok((await call("/v1/delegated-result",{id:packet.id})).value.busyAt);
  assert.equal(executions,0);
  await receiver.stop();await queue.close();busy=false;
  queue=buildQueue();
  receiver = make();
  const restarted = await receiver.start({ roomIds: ["room"], token, port: 0 });
  base = restarted.offerUrl;
  let result;
  for (let i = 0; i < 60; i++) { result = (await call("/v1/delegated-result", { id: packet.id })).value; if (result.status === "completed") break; await wait(25); }
  assert.equal(result.id,packet.id);assert.equal(result.status,"completed");assert.equal(result.text,"Completed Review the queued milestone.");assert.equal(executions,1);
  const duplicate = await call("/v1/delegated-step", packet); assert.equal(duplicate.value.status, "completed");
  assert.equal(await queue.status(packet.id, "other"), null);
  assert.equal((await call("/v1/delegated-receipt",{id:packet.id})).value.acknowledged,true);
  await receiver.stop(); await queue.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  console.log(JSON.stringify({ ok: true, accepted: accepted.value, restart: true, final: result, idempotent: duplicate.value.status === "completed", crossPeerHidden: true }));
}
main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
