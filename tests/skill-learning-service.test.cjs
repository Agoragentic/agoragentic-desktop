"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {sourceCatalog}=require("../src/room-skill-sources.cjs");
const {feedbackCases,createSkillLearning}=require("../src/skill-learning.cjs");

function fixture({cases=3}={}){
  const pageId="a".repeat(32),stamp="2026-11-28T04:00:00.000Z";
  const sourceChat={id:"source",title:"Selected sources",updated:stamp,messages:[],githubRepo:{selectionId:"sel",account:{id:8,login:"fixture"},repo:{id:77,fullName:"fixture/repo",url:"https://github.com/fixture/repo"}},workSources:{selectionId:"sel",revision:1,selected:[{provider:"gmail",accountKey:"acct:gmail",id:"thread",title:"Launch thread",url:"https://mail.google.com/thread"},{provider:"notion",accountKey:"acct:notion",id:pageId,title:"Launch page",url:"https://www.notion.so/"+pageId}]}};
  const room={id:"room",title:"Learning room",roomId:"room",messages:[]};
  const state={version:1,settings:{provider:"starter",model:"fixture"},conversations:[sourceChat,room],roomLibrary:{rooms:[{id:"room",name:"Learning",memberAgentIds:["researcher","planner"]}],pages:[]},roomSkills:[],roomSkillRuns:[],roomGoals:[]};
  const keys=sourceCatalog(state).map(row=>row.key);
  const skill={id:"skill",roomId:"room",conversationId:"room",name:"Release review",objective:"Prepare a release review",method:{text:"Review current evidence and prepare the owner update."},memberAgentIds:["researcher","planner"],roles:[],sourceKeys:keys,sourceTrigger:{enabled:false},enabled:true,revision:1,learning:{enabled:true,version:1,history:[]}};
  state.roomSkills.push(skill);
  for(let index=0;index<cases;index++){
    const runId="run-"+index,goalId="goal-"+index,receiptId="receipt-"+index;
    const goal={id:goalId,skillId:skill.id,skillRunId:runId,conversationId:"room",roomId:"room",memberAgentIds:skill.memberAgentIds,objective:"Prepare release review "+index,status:"completed",result:"Reviewer synthesis: owner update "+index,contributions:[{agentName:"Reviewer",content:"Evidence revision "+index},{agentName:"Planner",content:"Next action "+index}]};
    const run={id:runId,skillId:skill.id,conversationId:"room",roomGoalId:goalId,memberAgentIds:skill.memberAgentIds,sourceKeys:keys,status:"completed",methodRevision:"old",learningDecisionId:null};
    state.roomGoals.push(goal);state.roomSkillRuns.push(run);
    state.conversations[1].messages.push({kind:"room-goal-result",role:"assistant",roomSkillId:skill.id,skillRunId:runId,roomGoalId:goalId,privateWork:true,draftId:"draft-"+index,draftRevision:1,draftFromSynthesis:true,followUpDraft:"Draft "+index,sentPreviews:{[receiptId]:{provider:"notion",body:"Approved update "+index}},skillSourceKeys:keys});
    state.conversations[1].actionReceipts??=[];state.conversations[1].actionReceipts.push({id:receiptId,draftId:"draft-"+index,status:"confirmed",provider:"notion",remoteId:"remote-"+index,finished:stamp});
  }
  return {state,skill,keys};
}

function store(state){return {getState:()=>structuredClone(state),updateState(fn){const next=structuredClone(state),result=fn(next);Object.assign(state,next);return result;}};}

test("feedbackCases uses only confirmed exact receipts and survives later draft edits",()=>{
  const {state,skill}=fixture({cases:3});
  const chat=state.conversations[1];
  chat.messages[0].followUpDraft="Edited later and must not replace the sent payload.";
  const tentative=structuredClone(state);
  tentative.conversations[1].actionReceipts[2].status="unconfirmed";
  assert.equal(feedbackCases(tentative,tentative.roomSkills[0],tentative.conversations[1]).length,2);
  chat.messages.push({kind:"room-goal-result",roomSkillId:skill.id,skillRunId:"unconfirmed",roomGoalId:"goal-0",privateWork:true,draftId:"draft-u",draftRevision:2,draftFromSynthesis:true,followUpDraft:"pending",skillSourceKeys:skill.sourceKeys});
  chat.actionReceipts.push({id:"pending-receipt",draftId:"draft-u",status:"unconfirmed",provider:"notion",remoteId:null});
  const cases=feedbackCases(state,skill,chat);
  assert.equal(cases.length,3);assert.equal(cases[0].approved,"Approved update 0");assert.doesNotMatch(cases[0].approved,/Edited later/);
});

test("identical frozen inputs are counted once even when receipt IDs differ",()=>{
  const f=fixture({cases:3}),a=f.state.roomGoals[1],b=f.state.roomGoals[2];
  b.objective=a.objective;b.contributions=structuredClone(a.contributions);
  assert.equal(feedbackCases(f.state,f.skill,f.state.conversations[1]).length,2);
});

test("service refuses adoption when a bound source is revoked during replay",async()=>{
  const f=fixture({cases:3}),saved=store(f.state);let release;
  const pause=new Promise(resolve=>{release=resolve;});
  const service=createSkillLearning({...saved,getRunner:async()=>({model:"fixture"}),evaluate:async()=>{await pause;return {accepted:true,candidateMethod:"Improved owner update."};}});
  const pending=service.rpc("learn",{id:f.skill.id,conversationId:"room"});
  await new Promise(resolve=>setTimeout(resolve,5));
  f.state.conversations[0].workSources.selected=[];release();await pending;
  const result=await service.rpc("learning",{id:f.skill.id,conversationId:"room"});
  assert.equal(result.version,1);assert.equal(result.history.length,0);assert.equal(f.skill.method.text,"Review current evidence and prepare the owner update.");
  service.close();
});

test("learning is singleflight, pauses, promotes, and restores across store reload",async()=>{
  const f=fixture({cases:3}),saved=store(f.state),calls=[];
  const service=createSkillLearning({...saved,getRunner:async()=>({model:"fixture"}),evaluate:async input=>{calls.push(input);return {accepted:true,candidateMethod:"Prefer concise owner and next-action headings."};}});
  const first=service.rpc("learn",{id:f.skill.id,conversationId:"room"}),second=service.rpc("learn",{id:f.skill.id,conversationId:"room"});
  await Promise.all([first,second]);
  let learning=await service.rpc("learning",{id:f.skill.id,conversationId:"room"});assert.equal(calls.length,1);assert.equal(learning.version,2);assert.equal(learning.history.length,1);
  await service.rpc("learningToggle",{id:f.skill.id,conversationId:"room",enabled:false});assert.equal((await service.rpc("learning",{id:f.skill.id,conversationId:"room"})).status,"paused");
  const restore={id:f.skill.id,conversationId:"room",version:2,decisionId:learning.history[0].id};
  await assert.rejects(service.rpc("restoreMethod",{...restore,decisionId:"other-receipt"}),/Refresh this skill/);
  await service.rpc("restoreMethod",restore);
  await assert.rejects(service.rpc("restoreMethod",restore),/Refresh this skill/);
  const reloaded=createSkillLearning({...store(f.state),getRunner:async()=>({model:"fixture"}),evaluate:async()=>{throw Error("should not replay");}});
  learning=await reloaded.rpc("learning",{id:f.skill.id,conversationId:"room"});assert.equal(learning.version,3);assert.equal(learning.enabled,false);assert.equal(learning.history.length,2);assert.match(learning.method,/Review current evidence/);
  reloaded.close();service.close();
});

test("approved learning cases retain the peer recommendation used by that historical goal", () => {
  const {state,skill,keys} = fixture({cases:1});
  state.roomGoals[0].peerContribution = "Review the prior checkpoint.";
  state.roomSkillRuns[0].workflowInput = {roster:skill.memberAgentIds.map(id=>({id})), snapshots:keys.map(key=>({key,version:"1"}))};
  assert.equal(feedbackCases(state,skill,state.conversations[1])[0].peerAdvice,"Review the prior checkpoint.");
});
