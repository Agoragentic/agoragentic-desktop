"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { createMessagingService } = require("../src/messaging-service.cjs");
const { createProviders } = require("../src/providers.cjs");
const { createSlackAdapter, createDiscordAdapter } = require("../src/messaging-adapters.cjs");

function fixture(t, platform, hosted = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ag-messaging-composition-"));
  let store = openStore(directory), service, clock = 1000000, failSend = false, hold = null;
  const inbound = [], posts = [], prompts = [], routes = [];
  const model = hosted ? {provider:"openai",model:"test-model"} : {provider:"starter"};
  store.updateState(s => { s.settings=model; s.personalAgents={agents:[{id:"agent",name:"Agent",instructions:"PRIVATE AGENT INSTRUCTIONS"}]};s.conversations=[{id:"private",messages:[{role:"user",content:"PRIVATE USER HISTORY"}]}]; });
  const fetchImpl = async (url, init = {}) => {
    if (url.startsWith("https://api.openai.com/")) {
      const body=JSON.parse(init.body); prompts.push(body);assert.equal(body.tools,undefined);
      return Response.json({choices:[{message:{content:"First line\n"+"x".repeat(2300)}}]});
    }
    if (init.method === "POST") { posts.push(JSON.parse(init.body));if(failSend)throw Error("Synthetic response lost after request");return Response.json(platform==="slack"?{ok:true,ts:"100.1"}:{id:"100"}); }
    return Response.json(platform==="slack"?{ok:true,messages:inbound,response_metadata:{next_cursor:""}}:inbound);
  };
  const localRunner = async (...args) => { routes.push(args);return {model:"test-local",complete:async messages=>{prompts.push({messages});if(hold)await hold;return "First line\n"+"x".repeat(2300);}}; };
  function create() {
    service=createMessagingService({...store,encrypt:v=>"encrypted:"+v,decrypt:v=>v.slice(10),localRunner,
      providers:createProviders({getKey:()=>"synthetic-api-key",setKey:()=>{},fetchImpl}),now:()=>clock,
      adapters:{[platform]:token=>(platform==="slack"?createSlackAdapter:createDiscordAdapter)({token,fetchImpl})}});
  }
  create(); t.after(async()=>{await service.close();store.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {
    posts,prompts,routes,state:()=>store.getState(),update:fn=>store.updateState(fn),service:()=>service,
    add(id, text = "hello") { inbound.push(platform==="slack"?{ts:id,user:"77",text:"/agora "+text}:{id,channel_id:"123",author:{id:"77"},content:"/agora "+text});clock+=61000; },
    wait:async()=>{let release;hold=new Promise(r=>release=r);return()=>{hold=null;release();};},
    fail:()=>{failSend=true;}, advance:()=>{clock+=61000;},
    async enable(){await service.start();const snapshot=await service.rpc("snapshot");await service.rpc("enable",{platform,channelId:"123",ownerId:"77",agentId:"agent",token:"t".repeat(24),confirmOwnerChannel:true,replyModel:snapshot.agentModels.agent.model});await service.rpc("poll",{platform});},
    async restart(){await service.close();store.close();store=openStore(directory);create();await service.start();clock+=61000;},
  };
}
for(const platform of ["slack","discord"]) test(platform+" actual adapters persist exact delivered text and restart without replay",async t=>{
 const f=fixture(t,platform,platform==="slack");await f.enable();assert.equal(f.posts.length,0);f.add("2");await f.service().rpc("poll",{platform});
 assert.equal(f.posts.length,1);const chat=f.state().conversations.find(c=>c.messagingContext),answer=chat.messages.find(m=>m.kind==="gateway-reply");
 assert.equal(answer.content,f.posts[0][platform==="slack"?"text":"content"]);assert.ok(answer.content.includes("\n"));assert.equal(answer.gatewayDelivery,"confirmed");
 assert.equal(chat.messages.at(-1).kind,"gateway-receipt");assert.equal(Object.values(f.state().messagingGateways.ledger)[0].receiptProjected,true);
 assert.ok(!JSON.stringify(f.prompts).includes("PRIVATE"));if(platform==="discord"){assert.equal(f.routes[0][1],false);assert.equal(f.routes[0][2].resourceFallback,false);}
 await f.restart();await f.service().rpc("poll",{platform});assert.equal(f.posts.length,1);assert.equal(f.state().conversations.find(c=>c.messagingContext).messages.length,3);
});
for(const platform of ["slack","discord"]) test(platform+" long multiline commands pass through the actual adapter and reply bridge",async t=>{
 const f=fixture(t,platform);await f.enable();
 const command="First line\r\n"+"x".repeat(3880);assert.ok(command.length>3800);
 f.add("2",command);await f.service().rpc("poll",{platform});
 assert.equal(f.posts.length,1);assert.equal(f.prompts[0].messages.at(-1).content,command.replace(/\r\n/g,"\n"));
 assert.equal(f.state().messagingGateways.configs[platform].paused,false);
 const chat=f.state().conversations.find(c=>c.messagingContext);assert.equal(chat.messages[0].content,command.replace(/\r\n/g,"\n"));
 assert.equal(chat.messages[0].privateMemory,true);assert.equal(chat.messages[0].kind,"gateway-input");
});
test("uncertain post and interrupted reservation survive restart; reconcile never resends",async t=>{
 const f=fixture(t,"discord");await f.enable();f.fail();f.add("2");await f.service().rpc("poll",{platform:"discord"});
 let chat=f.state().conversations.find(c=>c.messagingContext);assert.equal(chat.messages[1].gatewayDelivery,"unknown");assert.equal(f.posts.length,1);
 await f.restart();await f.service().rpc("poll",{platform:"discord"});assert.equal(f.posts.length,1);
 await f.service().rpc("reconcile",{id:"discord:123:2",decision:"accept-unknown"});assert.equal(f.state().conversations.find(c=>c.messagingContext).messages[1].gatewayDelivery,"skipped");
 f.update(s=>{const c=s.messagingGateways.configs.discord;s.messagingGateways.ledger.interrupted={id:"interrupted",runId:"interrupted-run",state:"reserved",platform:"discord",channelId:c.channelId,ownerId:c.ownerId,revision:c.revision,messageId:"3",at:1};});
 await f.restart();assert.equal(f.state().messagingGateways.ledger.interrupted.state,"unknown");assert.equal(f.state().messagingGateways.configs.discord.paused,true);assert.equal(f.posts.length,1);
});
test("pinned destination and no-tool local runner survive model picker changes",async t=>{
 const f=fixture(t,"discord");await f.enable();f.update(s=>{s.settings={provider:"openai",model:"new"};s.personalAgents.agents[0].model={provider:"subscription",runtime:"codex"};});
 f.add("2");await f.service().rpc("poll",{platform:"discord"});assert.equal(f.routes[0][2].provider,"starter");assert.equal(f.prompts.length,1);
 const snapshot=await f.service().rpc("snapshot");assert.match(snapshot.agentModels.agent.error,/CLI/);
 await assert.rejects(f.service().rpc("enable",{platform:"discord",agentId:"agent",replyModel:{provider:"subscription",model:"x"}}),/CLI/);
});
test("stop while inference is pending prevents late output and provider delivery",async t=>{
 const f=fixture(t,"discord");await f.enable();const release=await f.wait();f.add("2");const running=f.service().rpc("poll",{platform:"discord"});
 for(let i=0;i<100&&!f.prompts.length;i++)await new Promise(r=>setImmediate(r));assert.equal(f.prompts.length,1);
 await f.service().rpc("stop",{platform:"discord"});release();await running;assert.equal(f.posts.length,0);assert.equal(f.state().conversations.length,1);
});

test("disabled tick uses selected state without reading any conversation history",async()=>{
 const state={messagingGateways:{configs:{},ledger:{}}};Object.defineProperty(state,"conversations",{get(){throw Error("Idle history read");}});
 const service=createMessagingService({getState:()=>{throw Error("Full idle workspace clone");},readState:pick=>pick(state),updateState:fn=>fn(state),encrypt:x=>x,decrypt:x=>x,localRunner:()=>{throw Error("No inference");},providers:{}});
 await service.rpc("tick");await service.close();
});
