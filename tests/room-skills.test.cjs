"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createRoomSkills}=require("../src/room-skills.cjs");

function harness(){
  let clock=Date.parse("2026-01-05T09:00:00Z"); let child=0;
  let state={roomGoals:[{id:"goal-1",status:"completed",roomId:"room-1",conversationId:"chat-1",objective:"Prepare a launch brief",memberAgentIds:["a","b"],contributions:[{agentId:"a",agentName:"Researcher",content:"Evidence"},{agentId:"b",agentName:"Planner",content:"Plan"}],result:"Researcher synthesis: Evidence and plan"}],roomSkills:[],roomSkillRuns:[],workspace:{agents:[{id:"a",name:"Researcher",goal:"find evidence"},{id:"b",name:"Planner",goal:"make a plan"}]},roomLibrary:{rooms:[{id:"room-1",memberAgentIds:["a","b"]}],pages:[]}};
  const sources=[{key:"gmail:acct:thread-1",provider:"gmail",label:"Launch email",conversationId:"chat-1",selectionId:"sel",accountKey:"acct",sourceId:"thread-1",url:"https://mail.google.com/thread-1"}];
  const roomTurns={startGoal:(conversationId,objective,options)=>{const id="child-"+(++child);state.roomGoals.push({id,status:"queued",roomId:"room-1",conversationId,objective,memberAgentIds:["a","b"],skillId:options.skillId,skillRunId:options.skillRunId,delegateInstruction:options.delegateInstruction,peerEnabled:options.peerEnabled,contributions:[]});return {id};},stopGoal:id=>{const goal=state.roomGoals.find(row=>row.id===id);if(goal)goal.status="stopped";}};
  let sourceVersion=1,valid=true;
  const api=createRoomSkills({getState:()=>structuredClone(state),updateState:fn=>{const next=structuredClone(state);const result=fn(next);state=next;return result;},roomTurns,listSources:()=>sources,readSource:async key=>({key,version:key+"-"+sourceVersion,label:"Launch email",provider:"gmail",excerpt:"A launch decision changed.",url:sources[0].url}),sourceValid:()=>valid,now:()=>clock});
  return {api,get:()=>state,advance:(ms)=>clock+=ms,changeSource:()=>sourceVersion++,invalidate:()=>valid=false};
}
test("a completed room goal becomes a durable skill and a run links to its child goal",async()=>{
  const h=harness(),skill=await h.api.rpc("save",{goalId:"goal-1",name:"Launch brief",sourceKeys:["gmail:acct:thread-1"]});
  await h.api.rpc("sourceWatch",{id:skill.id,enabled:true});
  assert.equal(skill.enabled,true);assert.deepEqual(skill.roles.map(r=>r.agentName),["Researcher","Planner"]);
  const run=await h.api.rpc("run",{id:skill.id});assert.equal(run.status,"running");assert.equal(h.get().roomGoals.at(-1).skillRunId,run.id);
  assert.equal(h.get().roomSkillRuns[0].workflowInput.snapshots[0].key,"gmail:acct:thread-1");
  assert.equal((await h.api.rpc("runs"))[0].workflowInput,undefined);
  h.get().roomGoals.at(-1).status="completed";h.get().roomGoals.at(-1).result="Done";await h.api.tick();assert.equal((await h.api.rpc("runs"))[0].status,"completed");
  assert.equal(h.get().roomSkillRuns[0].workflowInput.snapshots[0].excerpt,"A launch decision changed.");
});
test("source trigger baselines, deduplicates, then launches exactly once on change",async()=>{
  const h=harness(),skill=await h.api.rpc("save",{goalId:"goal-1",name:"Launch brief",sourceKeys:["gmail:acct:thread-1"]});
  await h.api.rpc("sourceWatch",{id:skill.id,enabled:true});
  assert.ok(h.get().roomSkills[0].sourceTrigger.fingerprint);
  assert.deepEqual(await h.api.rpc("observe",{id:skill.id}),{changed:false});
  h.changeSource();const changed=await h.api.rpc("observe",{id:skill.id});assert.equal(changed.changed,true);assert.equal(changed.started,true);
  const duplicate=await h.api.rpc("observe",{id:skill.id});assert.deepEqual(duplicate,{changed:false});
  h.changeSource();const queued=await h.api.rpc("observe",{id:skill.id});assert.equal(queued.started,true);assert.equal(h.get().roomSkillRuns[0].status,"queued");
  h.get().roomGoals.at(-1).status="completed";await h.api.tick();assert.equal(h.get().roomSkillRuns[0].status,"running");
});
test("weekly schedule has one local slot and can be disabled",async()=>{
  const h=harness(),skill=await h.api.rpc("save",{goalId:"goal-1",name:"Launch brief"});
  const local=new Date("2026-01-05T09:00:00Z");
  await h.api.rpc("schedule",{id:skill.id,schedule:{kind:"weekly",hour:local.getHours(),minute:local.getMinutes(),weekdays:[local.getDay()]}});
  await h.api.tick();assert.equal((await h.api.rpc("runs")).length,1);await h.api.tick();assert.equal((await h.api.rpc("runs")).length,1);
  await h.api.rpc("disable",{id:skill.id});h.advance(7*24*60*60*1000);await h.api.tick();assert.equal((await h.api.rpc("runs")).length,1);
});
test("restart adopts an orphaned child and invalid source bindings become stale",async()=>{
  const h=harness(),skill=await h.api.rpc("save",{goalId:"goal-1",name:"Launch brief",sourceKeys:["gmail:acct:thread-1"]});
  const started=await h.api.rpc("run",{id:skill.id});const child=h.get().roomGoals.at(-1);h.get().roomSkillRuns[0].roomGoalId=null;child.status="completed";child.result="Done";await h.api.tick();assert.equal((await h.api.rpc("runs"))[0].roomGoalId,child.id);
  const h2=harness(),skill2=await h2.api.rpc("save",{goalId:"goal-1",name:"Launch brief",sourceKeys:["gmail:acct:thread-1"]});await h2.api.rpc("run",{id:skill2.id});h2.invalidate();await h2.api.tick();assert.equal((await h2.api.rpc("runs"))[0].status,"stale");
  assert.equal(h2.get().roomSkillRuns[0].workflowInput,undefined);
});

test("enabling a future schedule does not backfill a slot before configuration, then catches up once",async()=>{
  const h=harness(),s=await h.api.rpc("save",{goalId:"goal-1"});
  const later=new Date("2026-01-05T10:00:00Z");
  await h.api.rpc("schedule",{id:s.id,schedule:{kind:"daily",hour:later.getHours(),minute:later.getMinutes()}});
  await h.api.tick();assert.equal(h.get().roomSkillRuns.length,0);
  h.advance(4*86400000);await h.api.tick({startup:true});await h.api.tick();assert.equal(h.get().roomSkillRuns.length,1);
});
test("room history and operations stay scoped and the renderer cannot override a skill's source keys",async()=>{
  const h=harness(),s=await h.api.rpc("save",{goalId:"goal-1",method:"Review new evidence",conversationId:"chat-1"});
  await assert.rejects(h.api.rpc("run",{id:s.id,conversationId:"other"}),/does not belong/);
  await assert.rejects(h.api.rpc("save",{goalId:"goal-1",conversationId:"other"}),/from this room/);
  const run=await h.api.rpc("run",{id:s.id,conversationId:"chat-1",sourceKeys:["injected"]});
  assert.deepEqual(run.sourceKeys,[]);assert.equal(run.methodText,"Review new evidence");
  assert.deepEqual(await h.api.rpc("runs",{conversationId:"other"}),[]);
});
test("concurrent checks consume the same changed snapshot once and the timer catches up on reopen",async()=>{
  const h=harness(),s=await h.api.rpc("save",{goalId:"goal-1",sourceKeys:["gmail:acct:thread-1"]});
  await h.api.rpc("sourceWatch",{id:s.id,enabled:true});h.changeSource();
  await Promise.all([h.api.tick({startup:true}),h.api.rpc("observe",{id:s.id})]);
  assert.equal(h.get().roomSkillRuns.length,1);assert.deepEqual(h.get().roomSkillRuns[0].changedSourceKeys,s.sourceKeys);
  await h.api.rpc("sourceWatch",{id:s.id,enabled:false});h.changeSource();
  await h.api.tick({startup:true});assert.equal(h.get().roomSkillRuns.length,1);
});
test("peer opt-in survives saved skill source and schedule triggers",async()=>{
  const h=harness();h.get().roomGoals[0].delegateInstruction="Check the plan.";const s=await h.api.rpc("save",{goalId:"goal-1",sourceKeys:["gmail:acct:thread-1"],peerEnabled:true});
  assert.equal(s.peerEnabled,true);await h.api.rpc("sourceWatch",{id:s.id,enabled:true});h.changeSource();await h.api.rpc("observe",{id:s.id});
  assert.equal(h.get().roomSkillRuns[0].peerEnabled,true);assert.equal(h.get().roomGoals.at(-1).peerEnabled,true);assert.equal(h.get().roomGoals.at(-1).delegateInstruction,"Check the plan.");
  h.get().roomGoals.at(-1).status="completed";await h.api.tick();
  const h2=harness();h2.get().roomGoals[0].delegateInstruction="Check the plan.";const s2=await h2.api.rpc("save",{goalId:"goal-1",peerEnabled:true});
  const at=new Date("2026-01-05T10:00:00Z");await h2.api.rpc("schedule",{id:s2.id,schedule:{kind:"daily",hour:at.getHours(),minute:at.getMinutes()}});h2.advance(86400000);await h2.api.tick();
  assert.equal(h2.get().roomSkillRuns[0].peerEnabled,true);assert.equal(h2.get().roomGoals.at(-1).peerEnabled,true);assert.equal(h2.get().roomGoals.at(-1).delegateInstruction,"Check the plan.");
});
