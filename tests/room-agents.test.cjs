"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {assignPortraits,createRoomTurns}=require("../src/room-agents.cjs");
test("new agents keep distinct stable serials even after all six portraits have appeared",()=>{
  const a=Array.from({length:16},(_,i)=>({id:String(i)}));assignPortraits(a);
  const before=a.map(x=>[x.avatarSerial,x.portrait]);assert.equal(new Set(a.map(x=>x.avatarSerial)).size,16);assert.equal(new Set(a.map(x=>x.portrait)).size,6);
  assert.deepEqual(assignPortraits(a.reverse()).reverse().map(x=>[x.avatarSerial,x.portrait]),before);
});
test("two room members reply locally in order; second sees first and working state is real",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira"},{id:"b",name:"Orbit"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a","b"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}]};
  const seen=[],runner=async()=>({complete:async msgs=>{seen.push([turns.active("c").agentId,JSON.parse(msgs[1].content)]);return "turn "+seen.length;}});
  const turns=createRoomTurns({getState:()=>structuredClone(state),updateState:fn=>fn(state),runner});
  const result=await turns.send("c","Plan the review");assert.deepEqual(seen.map(x=>x[0]),["a","b"]);
  assert.equal(seen[1][1].earlierReplies[0].text,"turn 1");assert.deepEqual(result.messages.slice(1).map(x=>x.agentName),["Mira","Orbit"]);assert.equal(turns.active("c"),null);
});
test("opted-in room goal asks peer with only original objective and reuses advice",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[]};
  const peerCalls=[],messages=[];
  const runner=async()=>({complete:async msgs=>{messages.push(msgs);return "local result";}});
  const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner,peerContribution:async goal=>{peerCalls.push(goal);return "peer recommendation";}});
  const started=turns.startGoal("c","Original user goal",{peerEnabled:true});
  for(let i=0;i<50 && !state.roomGoals.find(g=>g.id===started.id&&g.status==="completed");i++) await new Promise(resolve=>setTimeout(resolve,5));
  const done=state.roomGoals.find(g=>g.id===started.id);assert.equal(done.status,"completed");assert.equal(peerCalls.length,1);
  assert.deepEqual(Object.keys(peerCalls[0]).sort(),["automatic","conversationId","id","objective","peerEnabled","roomId"]);
  assert.equal(peerCalls[0].automatic,false);
  assert.equal(peerCalls[0].objective,"Original user goal");assert.equal(done.peerContribution,"peer recommendation");
  assert.ok(messages.some(batch=>batch[1].content.includes("peer recommendation")));
});
test("each room agent replies with its own model, others with the shared one",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira",model:{provider:"subscription",runtime:"codex",model:"gpt-5.6-terra"}},{id:"b",name:"Orbit"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a","b"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}]};
  const used=[];
  const runner=async(signal,agent)=>({complete:async()=>{used.push([agent?.name,agent?.model?.model||"shared"]);return "ok";}});
  const turns=createRoomTurns({getState:()=>structuredClone(state),updateState:fn=>fn(state),runner});
  await turns.send("c","Plan the review");
  assert.deepEqual(used,[["Mira","gpt-5.6-terra"],["Orbit","shared"]]);
});
test("a room agent's model is stored and cleared",async()=>{
  const {createProjects}=require("../src/projects.cjs");
  let state={workspace:{agents:[{id:"a",name:"Mira"}],projects:[],tasks:[],handoffs:[]}};
  const projects=createProjects({getState:()=>state,updateState:fn=>fn(state)});
  const set=await projects("setAgentModel",{id:"a",model:{provider:"subscription",runtime:"codex",model:"gpt-5.6-sol",effort:"low"}});
  assert.equal(set.model.model,"gpt-5.6-sol");assert.equal(state.workspace.agents[0].model.effort,"low");
  await assert.rejects(projects("setAgentModel",{id:"a",model:{provider:"bad one!"}}),/Unknown model/);
  await projects("setAgentModel",{id:"a",model:null});assert.equal(state.workspace.agents[0].model,undefined);
});
test("room goal workflow steps, review and summary run on each agent's own model",async()=>{
  const {normalizeWorkflow,replayWorkflow}=require("../src/room-workflow.cjs");
  const roster=[{id:"a",name:"Mira",model:{provider:"subscription",model:"gpt-5.6-terra"}},{id:"b",name:"Orbit"}];
  const workflow=normalizeWorkflow({tools:[],steps:["contribute","review","synthesize"],leadId:"a"},roster);
  const used=[];
  const out=await replayWorkflow({workflow,roster,objective:"Plan the launch",room:"Launch",
    generate:async(messages,signal,agent)=>{used.push(agent?.name+":"+(agent?.model?.model||"shared"));return "Step by "+(agent?.name||"?")+". Launch plan: test, sign, publish.";}});
  assert.ok(out.synthesis);
  assert.deepEqual(used.slice(0,2),["Mira:gpt-5.6-terra","Orbit:shared"],"each contributor on its own model");
  assert.ok(used.slice(2).every(x=>x==="Mira:gpt-5.6-terra"),"review and summary on the lead's model: "+used.join(", "));
});
test("a sequential room goal's summary runs on the lead agent's model",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira",model:{provider:"subscription",model:"gpt-5.6-terra"}},{id:"b",name:"Orbit"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a","b"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[]};
  const used=[];
  const runner=async(signal,agent)=>({complete:async()=>{used.push(agent?.name||"shared");return "Result from "+(agent?.name||"shared")+".";}});
  const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner});
  const goal=await turns.startGoal("c","Plan the launch");
  await turns.waitForGoal?.(goal.id);
  for(let i=0;i<50&&!(state.roomGoals||[]).some(g=>g.status==="completed"||g.status==="failed");i++)await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(used,["Mira","Mira","Orbit","Mira"],"the lead's plan, each member's part, then the lead's final result: "+used.join(", "));
});
