"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createLocalProfile}=require("../src/profile-local.cjs");
const {saveModelSettings}=require("../src/model-settings.cjs");
function fixture(models){let state={settings:{provider:"openai",model:"remote"},workModels:models,connections:{records:[]}};return {getState:()=>structuredClone(state),updateState:f=>f(state)};}
test("actual profile service ignores hosted background and hosted backup destinations",async()=>{
 const store=fixture({background:{provider:"openai",model:"remote"},backup:{provider:"subscription",runtime:"codex"}}),calls=[];
 const profile=createLocalProfile({store,localRunner:async(signal,_managed,choice,kind)=>{calls.push({choice,kind});return {complete:async()=>JSON.stringify({facts:[]})};}});
 const source=await profile("addSource",{kind:"file",title:"sample",text:"Synthetic work profile for local privacy regression checks."});
 await profile("configure",{expectedRevision:0,consent:true,sources:[source.ref]});await profile("refresh",{expectedRevision:(await profile("snapshot")).revision});
 assert.ok(calls.length);assert.ok(calls.every(x=>x.choice.provider==="starter"&&x.kind==="background"));
});
test("a failed local profile cannot fall back to the configured hosted model",async()=>{
 const store=fixture({background:{provider:"library",model:"local"},backup:{provider:"openai",model:"remote"}}),choices=[];
 const profile=createLocalProfile({store,localRunner:async(_signal,_managed,choice)=>{choices.push(choice);return {complete:async()=>{throw Error("local failure");}};}});
 const source=await profile("addSource",{kind:"file",title:"sample",text:"Synthetic work profile for local privacy regression checks."});
 await profile("configure",{expectedRevision:0,consent:true,sources:[source.ref]});await assert.rejects(profile("refresh",{expectedRevision:(await profile("snapshot")).revision}),/local failure/);
 assert.deepEqual(choices,[{provider:"library",model:"local"}]);
});
test("model save preserves other preferences and existing credentials",()=>{
 const store=fixture({});store.updateState(s=>{s.settings.uiScale=1.3;s.settings.modelIdleMinutes=60;s.settings.powerSaving="smart";s.marketCredential="ciphertext";});
 saveModelSettings(store,{provider:"library",endpoint:"http://127.0.0.1:1234/v1",model:"local"});
 assert.equal(store.getState().settings.uiScale,1.3);assert.equal(store.getState().settings.modelIdleMinutes,60);assert.equal(store.getState().marketCredential,"ciphertext");
});
test("composer model switch preserves preferences and clears stale subscription options",()=>{
 const store=fixture({});store.updateState(s=>{s.settings.uiScale=1.3;s.settings.runtime="codex";s.settings.effort="high";});
 saveModelSettings(store,{provider:"starter",model:""});
 assert.equal(store.getState().settings.uiScale,1.3);assert.equal(store.getState().settings.runtime,undefined);assert.equal(store.getState().settings.effort,undefined);
});
