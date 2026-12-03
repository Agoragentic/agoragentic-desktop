"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createPermissionRunner}=require("../src/permission-runner.cjs");
const {createTrustCheck}=require("../src/trust-check.cjs");

test("permission checking never queues behind the local tool turn it is deciding",async()=>{
  const state={settings:{provider:"library",model:"qwen3-14b"},conversations:[{id:"c1",messages:[{role:"user",content:"Email sam@example.com about lunch",created:new Date().toISOString()}]}],trust:{}};
  let modelCalls=0;
  const checker=createPermissionRunner({getState:()=>state,localBusy:()=>true,getLocalRunner:()=>{modelCalls++;throw Error("would deadlock behind the active turn");}});
  const trust=createTrustCheck({getState:()=>state,updateState:fn=>fn(state),checker});
  const result=await trust.check({conversationId:"c1",app:"Gmail",tool:"send_email",args:{to:"sam@example.com",subject:"Lunch",body:"Lunch Friday?"}});
  assert.equal(result.decision,"ask");
  assert.equal(modelCalls,0);
  assert.equal(state.trust.log[0].decision,"ask");
});

test("an idle permission checker cannot silently fall back to a smaller model",async()=>{
  let choice;
  const state={settings:{provider:"library",model:"qwen3-14b"}};
  const checker=createPermissionRunner({getState:()=>state,localBusy:()=>false,getLocalRunner:(_a,_b,c)=>{choice=c;return {model:c.model};}});
  assert.equal((await checker()).model,"qwen3-14b");
  assert.equal(choice.resourceFallback,false);
  state.settings.model="liquid-2b";
  assert.equal(await checker(),null);
});
