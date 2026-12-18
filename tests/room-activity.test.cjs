"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {roomActivity}=require("../src/room-activity.cjs");

test("activity combines live turns, approvals and peer queues only within the current room",()=>{
  const state={
    workspace:{agents:[{id:"a",name:"Editor"}]},
    roomLibrary:{rooms:[{id:"r",ownerAgentId:"a"},{id:"other"}]},
    conversations:[
      {id:"c",roomId:"r",messages:[
        {role:"user",content:"Check the draft"},
        {role:"assistant",kind:"room-agent-reply",agentId:"a",agentName:"Editor",created:"2026-01-01"},
        {kind:"room-plan",plan:{id:"p",status:"proposed",objective:"Review the release"}},
      ]},
      {id:"sibling",roomId:"r",messages:[{kind:"delegated-step",step:{id:"step",agentId:"a",stage:"queued",peerName:"Blackbox Prime",instruction:"Review evidence",goalId:"goal"}}]},
      {id:"separate",roomId:"other",messages:[{kind:"room-plan",plan:{id:"hidden",status:"proposed",objective:"Private"}}]},
    ],
    roomGoals:[{id:"goal",roomId:"r",conversationId:"sibling",status:"running",resourceWait:{reason:"GPU telemetry is stale"},objective:"Duplicate holding goal"}],
    roomSkillRuns:[],
  };
  const live=id=>id==="c"?[{kind:"chat",agentId:"a",agentName:"Editor",task:"Draft the reply"}]:[];
  const view=roomActivity(state,"c",live);
  assert.deepEqual(view.tasks.map(x=>[x.task,x.status]),[["Draft the reply","Working"],["Review the release","Needs approval"],["Review evidence","Queued"]]);
  assert.equal(view.tasks[2].target,"Blackbox Prime");
  assert.deepEqual(view.recent.map(x=>[x.owner,x.task,x.status]),[["Editor","Check the draft","Completed"]]);
  assert.throws(()=>roomActivity(state,"missing",live),/room conversation/);
});

test("room activity names a bounded resource wait",()=>{
  const state={workspace:{agents:[{id:"a",name:"Editor"}]},roomLibrary:{rooms:[{id:"r",ownerAgentId:"a"}]},
    conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[{id:"g",roomId:"r",conversationId:"c",status:"running",objective:"Render preview",resourceWait:{reason:"GPU telemetry is stale"}}],roomSkillRuns:[]};
  const view=roomActivity(state,"c");
  assert.equal(view.tasks[0].status,"Waiting for a fresh resource check");
  state.roomGoals[0].resourceWait = {code:"foreground-priority",reason:"internal details"};
  state.conversations[0].inFlight = {resourceWait:{code:"server-busy",reason:"internal details"}};
  const active = roomActivity(state,"c",()=>[{kind:"chat",waitingMemory:true,task:"Other job"}]);
  assert.deepEqual(active.tasks.map(row=>row.status).sort(),["Waiting for a local server slot","Waiting for foreground work to finish"]);
  assert.ok(!JSON.stringify(active).includes("internal details"));
});
