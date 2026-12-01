"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createWorkInbox}=require("../src/work-inbox.cjs");
test("review applies to the current revision only and the inbox omits private excerpts",()=>{
  const draft={created:"2026-01-01",privateWork:true,followUpDraft:"private mail text"};
  const state={conversations:[{id:"a",githubRepo:{repo:{fullName:"org/app"}},workSources:{selected:[{}]},messages:[draft]}],primeGoals:[{id:"g",goal:"Build report",status:"complete",updatedAt:1}]};
  const rpc=createWorkInbox({getState:()=>structuredClone(state),updateState:fn=>fn(state)});
  const [first,goal]=rpc("snapshot");assert.equal(goal.title,"Goal result ready");assert.ok(!JSON.stringify(first).includes(draft.followUpDraft));
  rpc("review",first);assert.equal(rpc("snapshot").length,1);
  draft.followUpDraft="updated private text";assert.throws(()=>rpc("review",first),/changed/);assert.equal(rpc("snapshot").length,2);
});
