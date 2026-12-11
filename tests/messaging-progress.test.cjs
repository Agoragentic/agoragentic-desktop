"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMessagingGateways } = require("../src/messaging-gateways.cjs");
const { createMessagingService } = require("../src/messaging-service.cjs");

const command = { id:"1", channelId:"C1", authorId:"U1", text:"/agora check" };
function state() {
  return { conversations:[], personalAgents:{ agents:[{ id:"a", name:"Agent", model:{ provider:"starter", model:"agoragentic-starter" } }] }, settings:{}, modelLibrary:{ models:{} }, messagingGateways:{ configs:{ slack:{ enabled:true, paused:false, channelId:"C1", ownerId:"U1", agentId:"a", replyModel:{ provider:"starter", model:"agoragentic-starter" }, token:"enc:t", revision:"r", baselineInitialized:true, checkpointMessageId:"0" } }, ledger:{} } };
}
function gateway(overrides = {}) {
  const current = state();
  const base = { getState:()=>current, updateState:fn=>fn(current), encrypt:async v=>"enc:"+v, decrypt:async v=>v.slice(4), agentTimeoutMs:8,
    adapters:{ slack:()=>({ history:async()=>({ messages:[command] }), send:async()=>({ id:"provider-1" }) }) }, send:async()=>({ text:"reply" }) };
  const g=createMessagingGateways({ ...base, ...overrides });
  return { current, g };
}
async function poll(g) { return g.rpc("poll", { platform:"slack" }); }

test("service forwards bounded progress callbacks from local runner", async () => {
  const current=state(); current.messagingGateways.configs={};
  let options, release; const gate=new Promise(resolve=>{release=resolve;});
  const service=createMessagingService({ getState:()=>current, updateState:fn=>fn(current), encrypt:async v=>"enc:"+v, decrypt:async v=>v.slice(4), providers:{}, adapters:{ slack:()=>({ history:async()=>({ messages:[command] }), send:async()=>({id:"provider-1"}) }) },
    localRunner:async (_signal,_agent,_model,_kind,passed)=>{ options=passed; return { model:"starter", complete:async()=>{ passed.onResourceWait?.({ reason:"GPU VRAM headroom" }); await gate; passed.onResourceReady?.({}); return "reply"; } }; } });
  const model={ provider:"starter", model:"agoragentic-starter", label:"Included Qwen starter", destination:"This computer" };
  await service.rpc("enable", { platform:"slack", channelId:"C1", ownerId:"U1", agentId:"a", token:"t".repeat(20), confirmOwnerChannel:true, replyModel:model });
  current.messagingGateways.configs.slack.baselineInitialized=true; current.messagingGateways.configs.slack.checkpointMessageId="0";
  const running=service.rpc("poll", { platform:"slack" });
  for(let i=0; i<10&&!options; i++) await new Promise(resolve=>setImmediate(resolve));
  assert.equal(typeof options.onResourceWait, "function");
  assert.equal(typeof options.onResourceReady, "function");
  const waiting=await service.rpc("snapshot");
  assert.equal(waiting.receipts[0].state,"reserved"); assert.equal(waiting.receipts[0].progress.stage,"resource-wait"); assert.equal(waiting.receipts[0].progress.reasonCode,"memory-headroom");
  release(); await running;
  const done=await service.rpc("snapshot");
  assert.equal(done.receipts[0].state,"completed"); assert.equal(done.receipts[0].providerMessageId,"provider-1"); assert.equal(done.receipts[0].progress.stage,"sending");
});

test("resource wait timeout is classified without retaining raw reason", async () => {
  let late; const { current, g }=gateway({ send:async ({onProgress})=>{ late=onProgress; onProgress({type:"resource-wait",details:{reason:"GPU VRAM headroom unavailable; secret-token-should-not-persist"}}); return new Promise(()=>{}); } });
  await poll(g);
  const row=current.messagingGateways.ledger["slack:C1:1"];
  assert.equal(row.state,"unknown"); assert.equal(row.failureStage,"resource-wait");
  assert.deepEqual(row.progress,{stage:"resource-wait",reasonCode:"memory-headroom",at:row.progress.at});
  assert.doesNotMatch(JSON.stringify(current),/secret-token|VRAM headroom unavailable/);
  late({type:"model-request"}); assert.equal(row.progress.stage,"resource-wait");
  const restarted=createMessagingGateways({getState:()=>current,updateState:fn=>fn(current),encrypt:async v=>"enc:"+v,decrypt:async v=>v.slice(4),adapters:{slack:()=>({history:async()=>({messages:[command]})})},send:async()=>({text:"must not retry"})});
  await restarted.rpc("recover"); assert.equal(current.messagingGateways.ledger["slack:C1:1"].failureStage,"resource-wait");
});

test("model failure and provider-send failure retain distinct stages", async () => {
  const model=gateway({ send:async ({onProgress})=>{ onProgress({type:"model-request"}); throw Error("model failed"); } });
  await poll(model.g); assert.equal(model.current.messagingGateways.ledger["slack:C1:1"].failureStage,"model-request");
  const delivery=gateway({ send:async ({onProgress})=>{ onProgress({type:"model-request"}); return {text:"reply"}; }, adapters:{ slack:()=>({ history:async()=>({messages:[command]}), send:async()=>{ throw Error("provider failed"); } }) } });
  await poll(delivery.g); assert.equal(delivery.current.messagingGateways.ledger["slack:C1:1"].failureStage,"sending");
});

test("successful receipt clears failure stage and ignores late progress", async () => {
  let late;
  const { current, g }=gateway({ send:async ({onProgress})=>{ late=onProgress; onProgress({type:"model-request"}); return {text:"reply"}; } });
  await poll(g); const row=current.messagingGateways.ledger["slack:C1:1"];
  assert.equal(row.state,"completed"); assert.equal(row.failureStage,undefined); assert.equal(row.progress.stage,"sending");
  late({type:"resource-wait",details:{reason:"memory"}});
  assert.equal(current.messagingGateways.ledger["slack:C1:1"].progress.stage,"sending");
});

test("a stop during provider send preserves confirmed delivery without advancing the replaced grant", async () => {
  let release; const gate=new Promise(resolve=>{release=resolve;});
  const { current, g }=gateway({ send:async()=>({text:"reply"}), adapters:{slack:()=>({history:async()=>({messages:[command]}),send:async()=>{await gate;return {id:"provider-late"};}})} });
  const running=poll(g); for(let i=0; i<10 && current.messagingGateways.ledger["slack:C1:1"]?.progress?.stage!=="sending"; i++) await new Promise(resolve=>setImmediate(resolve));
  const oldRevision=current.messagingGateways.configs.slack.revision; await g.rpc("stop",{platform:"slack"}); release(); await running;
  const row=current.messagingGateways.ledger["slack:C1:1"];
  assert.equal(row.state,"completed"); assert.equal(row.providerMessageId,"provider-late"); assert.notEqual(current.messagingGateways.configs.slack.revision,oldRevision); assert.equal(current.messagingGateways.configs.slack.checkpointMessageId,"0");
});
