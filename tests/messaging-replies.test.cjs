"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createMessagingReplies,syncMessagingReceipts,resolveMessagingModel}=require("../src/messaging-replies.cjs");
function fixture(runner){let state={settings:{provider:"starter"},personalAgents:{agents:[{id:"a",name:"Agent",instructions:"PRIVATE INSTRUCTIONS",memory:["PRIVATE MEMORY"]}]},conversations:[{id:"private",messages:[{role:"user",content:"PRIVATE HISTORY"}]}],messagingGateways:{configs:{discord:{enabled:true,revision:"v1",channelId:"c",ownerId:"o",agentId:"a",replyModel:{provider:"starter",model:"agoragentic-starter"}}}}};const reply=createMessagingReplies({getState:()=>structuredClone(state),updateState:fn=>{const next=structuredClone(state);fn(next);state=next;},runnerFor:runner});return{reply,state:()=>state,request:()=>({agentId:"a",text:"hello",runId:randomUUID(),source:{platform:"discord",revision:"v1",channelId:"c",ownerId:"o",messageId:"10"},signal:new AbortController().signal})};}
test("gateway reply includes only isolated history and records preparation, not sent delivery",async()=>{
 let messages;const f=fixture(async()=>({model:"test",complete:async m=>{messages=m;return"A bounded answer";}}));const r=f.request(),result=await f.reply(r);
 assert.ok(!JSON.stringify(messages).includes("PRIVATE"));assert.match(messages[0].content,/no tools/);assert.equal(f.state().conversations.length,2);assert.equal(f.state().conversations[1].agentId,undefined);assert.equal(f.state().conversations[1].messages[1].gatewayDelivery,"prepared");assert.equal(result.text,"A bounded answer");await assert.rejects(f.reply(r),/already recorded/);
});
test("external gateway turns never enter personal memory inference or saved notes",async()=>{
 const {createOwnerMemory}=require("../src/owner-memory.cjs");
 const f=fixture(async()=>({complete:async()=>"A channel-only answer"}));f.state().conversations=[];
 const request=f.request();request.text="I prefer external-channel meetings at midnight";await f.reply(request);
 let backgroundCalls=0;
 const memory=createOwnerMemory({getState:f.state,updateState:fn=>fn(f.state()),runner:async()=>{backgroundCalls++;return{complete:async()=>JSON.stringify({notes:[{area:"preferences",text:"Prefers morning meetings",quote:"I prefer morning meetings"}]})};}});
 // Older local candidate rows already have gateway provenance, but lacked
 // kind/privateMemory. They also must not become a background-model input.
 f.state().conversations.push({id:"old-gateway",messages:[{role:"user",content:"I prefer external-channel meetings every night",privateWork:true,gatewayRunId:randomUUID(),gatewaySource:{platform:"slack"}}]});
 assert.equal(await memory.learn(),0);assert.equal(backgroundCalls,0);assert.deepEqual((await memory.rpc("snapshot")).notes,[]);
 const external=f.state().conversations[0];assert.equal(external.messages[0].kind,"gateway-input");assert.ok(external.messages.every(message=>message.privateMemory));
 // The exclusion must not disable ordinary user-authored memory learning.
 f.state().conversations.push({id:"ordinary",messages:[{role:"user",content:"I prefer morning meetings"}]});
 assert.equal(await memory.learn(),1);assert.equal(backgroundCalls,1);
 const notes=(await memory.rpc("snapshot")).notes;assert.equal(notes.length,1);assert.equal(notes[0].conversationId,"ordinary");
});
test("bridge accepts the adapter's bounded command range and rejects larger input before inference",async()=>{
 let calls=0,last;const f=fixture(async()=>({complete:async messages=>{calls++;last=messages.at(-1).content;return"answer";}}));
 const request=f.request();request.text="x".repeat(3900);await f.reply(request);assert.equal(last,request.text);assert.equal(calls,1);
 const oversized=f.request();oversized.text="x".repeat(4001);await assert.rejects(f.reply(oversized),/Invalid gateway message/);assert.equal(calls,1);
});
test("abort and grant replacement block model results from entering chat",async()=>{
 for(const change of ["abort","replace"]){let release,enter;const began=new Promise(r=>enter=r);const f=fixture(async()=>({complete:async()=>{enter();await new Promise(r=>release=r);return"late";}}));const controller=new AbortController(),r={...f.request(),signal:controller.signal};const pending=f.reply(r);await began;if(change==="abort")controller.abort();else f.state().messagingGateways.configs.discord.revision="v2";release();await assert.rejects(pending);assert.equal(f.state().conversations.length,1);}
});
test("unknown agents and mismatched channels never invoke inference",async()=>{let calls=0;const f=fixture(async()=>{calls++;return{complete:async()=>"reply"};});const r=f.request();r.source.channelId="other";await assert.rejects(f.reply(r),/grant/);const q=f.request();f.state().personalAgents.agents=[];await assert.rejects(f.reply(q),/existing/);assert.equal(calls,0);});

test("reply model is pinned at enable and CLI routes cannot enter the text-only context",async()=>{
 let used;const f=fixture(async(_signal,model)=>{used=model;return{complete:async()=>"reply"};});
 f.state().personalAgents.agents[0].model={provider:"openai",model:"different"};f.state().settings={provider:"subscription",runtime:"codex"};
 await f.reply(f.request());assert.equal(used.provider,"starter");assert.equal(used.resourceFallback,false);
 f.state().messagingGateways.configs.discord.replyModel={provider:"subscription",model:"codex"};await assert.rejects(f.reply(f.request()),/supported reply model/);
 f.state().personalAgents.agents[0].model=null;assert.throws(()=>resolveMessagingModel(f.state(),"a"),/CLI and custom server/);
 f.state().settings={provider:"library"};f.state().modelLibrary={selected:"local-model",models:{"local-model":{label:"Local model"}}};assert.equal(resolveMessagingModel(f.state(),"a").model,"local-model");
});

test("prepared Discord text equals the bounded normalized delivery text and keeps line breaks",async()=>{
 const f=fixture(async()=>({complete:async()=>"  First line\n"+"x".repeat(2200)}));const result=await f.reply(f.request());
 assert.equal(result.text.length,2000);assert.ok(result.text.includes("\n"));assert.equal(f.state().conversations[1].messages[1].content,result.text);
});

test("reply normalization is idempotent when truncation lands on whitespace",()=>{
 const {normalizeReply}=require("../src/messaging-adapters.cjs");const text="x".repeat(1999)+" "+"trailing";
 const prepared=normalizeReply("discord",text);assert.equal(prepared.length,1999);assert.equal(normalizeReply("discord",prepared),prepared);
});
test("same-chat receipt follows provider ledger and survives repeated synchronization without replay",async()=>{
 const f=fixture(async()=>({complete:async()=>"prepared"})),request=f.request();await f.reply(request);const state=f.state();
 state.messagingGateways.ledger={one:{runId:request.runId,state:"unknown",platform:"discord",at:1}};const params={getState:()=>state,updateState:fn=>fn(state)};
 syncMessagingReceipts(params);syncMessagingReceipts(params);let chat=state.conversations[1];assert.equal(chat.messages.length,3);assert.match(chat.messages[2].content,/unconfirmed/);assert.equal(chat.messages[1].gatewayDelivery,"unknown");
 state.messagingGateways.ledger.one.state="skipped";state.messagingGateways.ledger.one.receiptProjected=false;syncMessagingReceipts(params);assert.equal(chat.messages.length,4);assert.match(chat.messages[3].content,/without resending/);
 const next=f.request();await f.reply(next);const nextState=f.state();nextState.messagingGateways.ledger.two={runId:next.runId,state:"completed",platform:"discord",providerMessageId:"234",completedAt:2};syncMessagingReceipts({getState:()=>nextState,updateState:fn=>fn(nextState)});chat=nextState.conversations[1];assert.match(chat.messages.at(-1).content,/confirmed by discord.*234/);assert.equal(chat.messages.at(-2).gatewayDelivery,"confirmed");
});
test("later external prompts include confirmed turns only, excluding unconfirmed answers and internal receipts",async()=>{
 let messages;const f=fixture(async()=>({complete:async m=>{messages=m;return"FIRST PRIVATE PREPARED";}}));const first=f.request();await f.reply(first);
 f.state().messagingGateways.ledger={one:{runId:first.runId,state:"unknown",platform:"discord",at:1}};syncMessagingReceipts({getState:f.state,updateState:fn=>fn(f.state())});
 f.state().messagingGateways.ledger.one.state="skipped";f.state().messagingGateways.ledger.one.receiptProjected=false;syncMessagingReceipts({getState:f.state,updateState:fn=>fn(f.state())});
 const second=f.request();second.text="new question";await f.reply(second);assert.equal(messages.length,2);assert.ok(!JSON.stringify(messages).includes("FIRST PRIVATE PREPARED"));assert.ok(!JSON.stringify(messages).includes("reconciled"));
 f.state().messagingGateways.ledger.two={runId:second.runId,state:"completed",platform:"discord",providerMessageId:"PRIVATE_RECEIPT_ID",at:2};syncMessagingReceipts({getState:f.state,updateState:fn=>fn(f.state())});
 await f.reply(f.request());assert.equal(messages.length,4);assert.equal(messages[1].content,"new question");assert.equal(messages[2].content,"FIRST PRIVATE PREPARED");assert.ok(!JSON.stringify(messages).includes("PRIVATE_RECEIPT_ID"));
});
