"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createRoomTurns,parseAgentDelegation}=require("../src/room-agents.cjs");
const {createRoomDelegation}=require("../src/room-delegation.cjs");
function setup(reply="Room response"){
  let state={conversations:[{id:"chat",roomId:"room",messages:[]},{id:"other",roomId:"other-room",messages:[]}],
    workspace:{agents:[{id:"a",name:"Alex"}]},roomLibrary:{rooms:[{id:"room",name:"Planning",ownerAgentId:"a",memberAgentIds:["a"]}],pages:[]}};
  let link={id:"link1",name:"Blackbox Prime",peerId:"node1",allowAutomatic:true},phase="queued";
  const calls=[],prompts=[],answer="A signed checklist is the final deliverable.",store={getState:()=>structuredClone(state),updateState:f=>{const next=structuredClone(state),v=f(next);state=next;return structuredClone(v);}};
  function start(){
    let turns;
    const delegation=createRoomDelegation({...store,pollMs:999999,notify:()=>{},onSettled:id=>{setImmediate(()=>turns.runGoal(id));},
      tailnet:{stepLink:()=>link,exchangeStep:async(action,step)=>{
        calls.push([action,step.id,step.instruction]);
        if(action==="ackStep")return {id:step.id,acknowledged:true};
        return {id:step.id,status:phase,text:phase==="completed"?answer:"",busyAt:new Date(1000).toISOString()};
      }}});
    turns=createRoomTurns({...store,delegation,notify:()=>{},runner:async()=>({complete:async m=>{prompts.push(m);return reply;}})});
    return {delegation,turns};
  }
  return {start,state:()=>state,calls,prompts,answer,finish:()=>{phase="completed";},relink:()=>{link={...link,id:"replacement"};}};
}
const wait=()=>new Promise(resolve=>setTimeout(resolve,15));
test("the approved step survives restart and exactly one delivery resumes its original goal",async()=>{
  const f=setup(),a=f.start();
  const goal=a.turns.startGoal("chat","Finish the checklist",{delegateInstruction:"Review the milestone."});
  const step=()=>f.state().conversations[0].messages.find(m=>m.step).step;
  assert.equal(step().stage,"proposed");assert.equal(f.prompts.length,0);
  await a.delegation.pump();assert.equal(f.calls.length,0);
  assert.throws(()=>a.delegation.decide("approveStep",{conversationId:"other",id:step().id}),/belong/);
  a.delegation.decide("approveStep",{conversationId:"chat",id:step().id});
  await a.delegation.pump();assert.equal(step().stage,"queued");
  a.delegation.close();
  const b=f.start();await b.turns.runGoal(goal.id);assert.equal(f.prompts.length,0);
  f.finish();await b.delegation.pump();await wait();await b.delegation.pump();
  assert.equal(step().result,f.answer);assert.equal(f.state().roomGoals[0].status,"completed");
  assert.ok(JSON.stringify(f.prompts).includes(f.answer));
  assert.equal(f.calls.filter(([key])=>key==="submitStep").length,1);
  assert.equal(step().receipts.filter(r=>r.stage==="completed").length,1);
  assert.equal(f.state().conversations[1].messages.length,0);assert.equal(step().receiptPending,undefined);assert.ok(step().receiptSyncedAt);
  b.delegation.close();
});
test("replacing the peer after approval blocks disclosure",async()=>{
  const f=setup(),a=f.start();
  const goal=a.turns.startGoal("chat","Plan",{delegateInstruction:"Review plan"});
  a.delegation.decide("approveStep",{conversationId:"chat",id:goal.delegatedStepId});f.relink();
  await a.delegation.pump();await wait();assert.equal(f.calls.length,0);
  assert.equal(f.state().conversations[0].messages[0].step.stage,"cancelled");
  a.delegation.close();
});
test("agent proposals can select only a passage from the current user request",()=>{
  const response=(excerpt)=>"I suggest a review.\nAGORAGENTIC_DELEGATE "+JSON.stringify({operation:"review",excerpt});
  assert.equal(parseAgentDelegation(response("private-source"),"Check the dates").instruction,undefined);
  assert.equal(parseAgentDelegation(response("the dates"),"Check the dates").instruction,"Review this part of the request:\nthe dates");
});
test("a chat delegation proposal never sends before a decision",async()=>{
  const f=setup(),a=f.start();
  const chat=await a.turns.send("chat","/delegate Compare the options.");
  assert.equal(chat.messages.at(-1).step.instruction,"Compare the options.");
  a.delegation.decide("declineStep",{conversationId:"chat",id:chat.messages.at(-1).step.id});
  await a.delegation.pump();assert.equal(f.calls.length,0);
  a.delegation.close();
});

test("an ordinary room agent can propose an actionable, bounded peer step from a normal message",async()=>{
  const f=setup('I can ask for a second review.\nAGORAGENTIC_DELEGATE {"operation":"review","excerpt":"Review the dates"}');
  const {turns,delegation}=f.start();
  const chat=await turns.send("chat","Review the dates before launch.");
  const card=chat.messages.find(message=>message.kind==="delegated-step");
  assert.equal(card.step.stage,"proposed");assert.equal(card.step.instruction,"Review this part of the request:\nReview the dates");
  assert.ok(chat.messages.some(m=>m.content==="I can ask for a second review."));
  await delegation.pump();assert.equal(f.calls.length,0);delegation.close();
});
