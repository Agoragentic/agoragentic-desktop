"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createRoomTurns}=require("../src/room-agents.cjs");

function harness({failAt=-1}={}) {
  let state={workspace:{agents:[{id:"a",name:"Researcher",goal:"find facts",portrait:0},{id:"b",name:"Planner",goal:"make a plan",portrait:1}]},roomLibrary:{rooms:[{id:"r",name:"Launch",memberAgentIds:["a","b"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]} ]};
  let calls=0;
  const runner=async()=>({complete:async()=>{if(calls++===failAt)throw Error("model unavailable");return "evidence, status: ready, next action: continue";}});
  const turns=createRoomTurns({getState:()=>structuredClone(state),updateState:fn=>{const next=structuredClone(state),result=fn(next);state=next;return result;},runner});
  return {turns,get:()=>state};
}

test("room goal persists cooperative contributions and final result",async()=>{
  const h=harness(); const goal=h.turns.startGoal("c","Prepare a launch plan");
  for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,5));if(h.get().roomGoals?.[0]?.status==="completed")break;}
  const row=h.get().roomGoals[0]; assert.equal(row.status,"completed"); assert.equal(row.contributions.length,2); assert.ok(row.result.trim()); assert.ok(row.team.assignments.length===2);
  const kinds=h.get().conversations[0].messages.map(m=>m.kind||m.role); assert.deepEqual(kinds,["user","room-team-plan","room-goal-step","room-goal-step","room-goal-result"]);
});

test("failed room goal resumes from the next uncompleted member",async()=>{
  const h=harness({failAt:2}); const goal=h.turns.startGoal("c","Recover this plan"); // call 0 is the plan, 1 the first member, 2 the second
  for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,5));if(h.get().roomGoals?.[0]?.status==="failed")break;}
  assert.equal(h.get().roomGoals[0].nextMemberIndex,1); const resumed=h.turns.resumeGoal(goal.id);
  for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,5));if(h.get().roomGoals?.[0]?.status==="completed")break;}
  const row=h.get().roomGoals[0]; assert.ok(["queued","running","completed"].includes(resumed.status)); assert.equal(row.status,"completed"); assert.equal(row.contributions.length,2);
});
