"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {assignPortraits,createRoomTurns}=require("../src/room-agents.cjs");
const {openStore}=require("../src/store.cjs");
const {createUsage}=require("../src/usage.cjs");
test("new agents keep distinct stable serials even after all six portraits have appeared",()=>{
  const a=Array.from({length:16},(_,i)=>({id:String(i)}));assignPortraits(a);
  const before=a.map(x=>[x.avatarSerial,x.portrait]);assert.equal(new Set(a.map(x=>x.avatarSerial)).size,16);assert.equal(new Set(a.map(x=>x.portrait)).size,6);
  assert.deepEqual(assignPortraits(a.reverse()).reverse().map(x=>[x.avatarSerial,x.portrait]),before);
});
test("two room members reply locally in order; second sees first and working state is real",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira"},{id:"b",name:"Orbit"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a","b"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}]};
  const seen=[],runner=async(_signal,agent)=>({model:agent?.id==="a"?"starter-a":"starter-b",modelRouting:agent?.id==="b"?{automatic:true,reason:"test",toLabel:"Work"}:null,complete:async msgs=>{seen.push([turns.active("c").agentId,JSON.parse(msgs[1].content)]);return "turn "+seen.length;}});
  const turns=createRoomTurns({getState:()=>structuredClone(state),updateState:fn=>fn(state),runner});
  const result=await turns.send("c","Plan the review");assert.deepEqual(seen.map(x=>x[0]),["a","b"]);
  assert.equal(seen[1][1].earlierReplies[0].text,"turn 1");assert.deepEqual(result.messages.slice(1).map(x=>x.agentName),["Mira","Orbit"]);assert.deepEqual(result.messages.slice(1).map(x=>x.model),["starter-a","starter-b"]);assert.equal(result.messages[2].modelRouting.toLabel,"Work");assert.equal(turns.active("c"),null);
});
test("room vision attachments are transient model parts and are rechecked",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}]};
  let rechecks=0,received;
  const runner=async()=>({complete:async messages=>{received=messages[1].content;return "I see the diagram.";}});
  const turns=createRoomTurns({getState:()=>structuredClone(state),updateState:fn=>fn(state),runner,
    resolveAttachments:()=>[{id:"img",name:"diagram.png",mime:"image/png",size:12,context:"Image metadata only"}],
    resolveImages:async()=>({images:[{id:"img",name:"diagram.png",mime:"image/png",size:12,sha256:"digest",data:Buffer.from([1,2,3])}],recheck:async()=>{rechecks++;}})});
  const result=await turns.send("c","Describe this",{attachmentIds:["img"]});
  assert.equal(rechecks,1);assert.ok(Array.isArray(received));assert.equal(received[0].type,"text");
  assert.equal(received[1].type,"image");assert.equal(received[1].mimeType,"image/png");assert.equal(received[1].data,"AQID");
  const persisted=result.messages.find(message=>message.role==="user");
  assert.deepEqual(persisted.attachments,[{id:"img",name:"diagram.png",mime:"image/png",size:12}]);
  assert.equal(JSON.stringify(persisted).includes("AQID"),false);
});
test("room goals persist bounded resource waiting and clear it on readiness",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[]};
  let waited=false,phaseDuringWait;
  const runner=async(_signal,_agent,options={})=>({model:"starter",complete:async()=>{
    if(!waited){waited=true;options.onResourceWait({reason:"GPU pressure"});phaseDuringWait=turns.activity("c")[0]?.phase;assert.equal(turns.activity("c")[0]?.waitingMemory,true);assert.equal(state.roomGoals[0].resourceWait.phase,"before-inference");options.onResourceReady();}
    return "Room result.";
  }});
  const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner});
  const started=turns.startGoal("c","Summarize the room",{skillId:"skill-1",methodText:"Summarize"});
  const done=await waitForGoal(state,started.id);
  assert.equal(done.status,"completed");assert.equal(phaseDuringWait,"waiting-memory");assert.equal(done.resourceWait,undefined);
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

async function waitForGoal(state,id){
  for(let i=0;i<100;i++){
    const goal=(state.roomGoals||[]).find(g=>g.id===id);
    if(goal && ["completed","failed","interrupted","stopped"].includes(goal.status)) return goal;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  throw Error("room goal did not settle");
}

test("scheduled and event room goals use background allowance while manual stays foreground",async()=>{
  for(const [trigger,expectedSource] of [["schedule","routines"],["event","background"],["source-change","background"]]){
    const state={workspace:{agents:[{id:"a",name:"Mira"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[],usage:{}};
    const usage=createUsage({getState:()=>state,updateState:fn=>fn(state)}),usageCalls=[];
    const runner=async()=>({complete:async()=>"Background result."});
    const usageTask=async(source,fn,id)=>{
      usageCalls.push({source,id});
      return usage.runTask({id,source,limit:0.10,backgroundAllowance:0.05},async()=>{
        const reservation=usage.guard("openai",0.14);reservation.release();
        return fn();
      });
    };
    const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner,usageTask});
    const started=turns.startGoal("c","Run the saved room skill",{trigger});
    const done=await waitForGoal(state,started.id);
    assert.equal(done.status,"completed");
    assert.deepEqual(usageCalls,[{source:expectedSource,id:"room:"+started.id}]);
  }
  const state={workspace:{agents:[{id:"a",name:"Mira"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[],usage:{}};
  const usage=createUsage({getState:()=>state,updateState:fn=>fn(state)}),usageCalls=[];
  const usageTask=async(source,fn,id)=>{usageCalls.push({source,id});return usage.runTask({id,source,limit:0.10,backgroundAllowance:0.05},async()=>{const reservation=usage.guard("openai",0.14);reservation.release();return fn();});};
  const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner:async()=>({complete:async()=>"Manual result."}),usageTask});
  const started=turns.startGoal("c","Run manually");
  const done=await waitForGoal(state,started.id);
  assert.equal(done.status,"failed");
  assert.match(done.error,/hosted cost cap of \$0\.10 would be exceeded/);
  assert.deepEqual(usageCalls,[{source:"projects",id:"room:"+started.id}]);
});

test("skill/source goal final result records the successful synthesis model",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[]};
  let calls=0;
  const runner=async()=>({model:"qwen3-8b-q4km",modelRouting:{automatic:true,reason:"difficult work",toLabel:"Qwen3 8B"},complete:async()=>{calls++;return "A grounded skill result.";}});
  const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner});
  const started=turns.startGoal("c","Summarize the selected source",{skillId:"skill-1",methodText:"Read and summarize",sourceContext:{sourceKeys:[],snapshots:[]}});
  const done=await waitForGoal(state,started.id);
  assert.equal(done.status,"completed");assert.ok(calls>=2);
  assert.equal(done.model,"qwen3-8b-q4km");assert.equal(done.modelRouting.toLabel,"Qwen3 8B");
  const message=state.conversations[0].messages.find(m=>m.kind==="room-goal-result");
  assert.equal(message.model,done.model);assert.equal(message.modelRouting.toLabel,"Qwen3 8B");
  assert.ok(done.contributions.every(c=>c.model==="qwen3-8b-q4km"));
});

test("workflow replay contributions preserve successful runner metadata",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira"},{id:"b",name:"Orbit"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a","b"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[]};
  const runner=async(_signal,agent)=>({model:agent.id==="a"?"qwen3-14b-q4km":"qwen3-8b-q4km",modelRouting:agent.id==="a"?{automatic:true,reason:"difficult work",toLabel:"Qwen3 14B"}:null,complete:async()=>"workflow output"});
  const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner});
  const started=turns.startGoal("c","Run the saved workflow",{workflow:{tools:[],steps:["contribute","synthesize"],leadId:"a"}});
  const done=await waitForGoal(state,started.id);
  assert.equal(done.status,"completed");assert.ok(done.contributions.length>0);
  assert.ok(done.contributions.every(c=>typeof c.model==="string"));
  assert.ok(done.modelExecutions?.length>=2);
  assert.equal(state.conversations[0].messages.find(m=>m.kind==="room-goal-result").model,done.model);
});

test("a failed runner does not publish successful model metadata",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[]};
  const runner=async()=>({model:"qwen3-14b-q4km",modelRouting:{automatic:true,reason:"difficult work"},complete:async()=>{throw Error("synthetic runner failure");}});
  const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner});
  const started=turns.startGoal("c","Fail before a result",{skillId:"skill-1",methodText:"Read and summarize"});
  const done=await waitForGoal(state,started.id);
  assert.equal(done.status,"failed");assert.equal(done.model,undefined);assert.equal(done.modelRouting,undefined);assert.equal(done.modelExecutions,undefined);
  assert.equal(state.conversations[0].messages.some(m=>m.kind==="room-goal-result"),false);
});

test("room goal final result retains bounded member tool receipts with attribution",async()=>{
  const state={workspace:{agents:[{id:"a",name:"Mira"},{id:"b",name:"Orbit"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a","b"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[]};
  const runner=async(_signal,agent)=>({lastPrimeProgress:{status:"completed"},lastToolReceipts:[{name:agent.id+".read",status:"completed"}],complete:async()=>"Contribution"});
  const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner});
  const started=turns.startGoal("c","Summarize the room");
  for(let i=0;i<100;i++){const goal=state.roomGoals.find(x=>x.id===started.id);if(["completed","failed","interrupted"].includes(goal?.status))break;await new Promise(r=>setTimeout(r,5));}
  const message=state.conversations[0].messages.find(m=>m.kind==="room-goal-result");
  assert.ok(message);assert.deepEqual(message.memberToolReceipts.map(x=>[x.name,x.agentId,x.agentName]),[["a.read","a","Mira"],["b.read","b","Orbit"]]);
  assert.deepEqual(state.conversations[0].messages.filter(m=>m.kind==="room-goal-step").map(m=>m.toolReceipts[0].name),["a.read","b.read"]);
});

test("room final unknown receipts survive an openStore restart without replay",async(t)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"agora-room-receipt-restart-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=openStore(dir);store.updateState(state=>{state.workspace={agents:[{id:"a",name:"Mira"}]};state.roomLibrary={rooms:[{id:"r",name:"Planning",memberAgentIds:["a"]}],pages:[]};state.conversations=[{id:"c",roomId:"r",messages:[]}];state.roomGoals=[];});
  let calls=0;const runner=async()=>({lastPrimeProgress:{status:"aborted"},lastToolReceipts:[{name:"write",status:"unknown",identity:"synthetic"}],complete:async()=>{calls++;return "Unconfirmed contribution.";}});
  const turns=createRoomTurns({...store,runner});const started=turns.startGoal("c", "Record status");
  for(let i=0;i<100;i++){const goal=store.getState().roomGoals.find(x=>x.id===started.id);if(["completed","failed","interrupted"].includes(goal?.status))break;await new Promise(r=>setTimeout(r,5));}
  const before=store.getState().conversations[0].messages.find(m=>m.kind==="room-goal-result");assert.equal(before.memberToolReceipts[0].status,"unknown");const callsBefore=calls;assert.ok(callsBefore>0);
  const reopened=openStore(dir);const after=reopened.getState().conversations[0].messages.find(m=>m.kind==="room-goal-result");assert.deepEqual(after.memberToolReceipts,before.memberToolReceipts);assert.equal(reopened.getState().roomGoals[0].status,"completed");assert.equal(calls,callsBefore);
});

function teamState(agents){return {workspace:{agents},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:agents.map(a=>a.id)}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomGoals:[]};}
test("team checker and synthesis retain every runner model",async()=>{
  const state=teamState([{id:"a",name:"Mira"},{id:"b",name:"Orbit",goal:"reviewer"}]);
  const models=["plan-model","member-a","member-b","checker-model","synthesis-model"];let calls=0;
  const runner=async()=>{const model=models[calls++];return {model,complete:async()=>model==="plan-model"?JSON.stringify({pattern:"adversarial-verification",assignments:[{name:"Mira",task:"Draft the first part."},{name:"Orbit",task:"Check the second part."}],checker:"Orbit",deliverable:["a checked result"]}):model==="checker-model"?"No issues.":model+" output"};};
  const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner});
  const started=turns.startGoal("c","Produce an accurate checked result");const done=await waitForGoal(state,started.id);
  assert.equal(done.status,"completed");assert.deepEqual(done.modelExecutions.map(x=>x.model),models);
  const messages=state.conversations[0].messages;assert.equal(messages.find(m=>m.kind==="room-goal-check").model,"checker-model");assert.equal(messages.find(m=>m.kind==="room-goal-result").model,"synthesis-model");
});
test("team revision and tournament runners retain their model metadata",async()=>{
  const loopState=teamState([{id:"a",name:"Mira"},{id:"b",name:"Orbit"}]);const loopModels=["plan","member-a","member-b","review-1","revision","review-2","synthesis"];let loopCalls=0;
  const loopRunner=async()=>{const model=loopModels[loopCalls++];return {model,complete:async()=>model==="plan"?JSON.stringify({pattern:"loop-until-done",assignments:[{name:"Mira",task:"Draft."},{name:"Orbit",task:"Improve."}]}):model==="review-1"?"Needs revision.":model==="review-2"?"No issues.":model+" output"};};
  const loopTurns=createRoomTurns({getState:()=>loopState,updateState:fn=>fn(loopState),runner:loopRunner});const loop=loopTurns.startGoal("c","Refine the draft");const loopDone=await waitForGoal(loopState,loop.id);assert.equal(loopDone.status,"completed");assert.ok(loopDone.modelExecutions.some(x=>x.model==="revision"));assert.ok(loopState.conversations[0].messages.some(m=>m.model==="review-1"));
  const tournamentState=teamState([{id:"a",name:"Mira"},{id:"b",name:"Orbit"},{id:"c",name:"Nova"}]);const tournamentModels=["plan","candidate-b","candidate-c","judge","synthesis"];let tournamentCalls=0;
  const tournamentRunner=async()=>{const model=tournamentModels[tournamentCalls++];return {model,complete:async()=>model==="plan"?JSON.stringify({pattern:"tournament",assignments:[{name:"Orbit",task:"Candidate."},{name:"Nova",task:"Candidate."}]}):model==="judge"?JSON.stringify({winner:"Orbit",why:"Best fit."}):model+" output"};};
  const tournamentTurns=createRoomTurns({getState:()=>tournamentState,updateState:fn=>fn(tournamentState),runner:tournamentRunner});const tournament=tournamentTurns.startGoal("c","Pick the best title");const tournamentDone=await waitForGoal(tournamentState,tournament.id);assert.equal(tournamentDone.status,"completed");assert.ok(tournamentDone.modelExecutions.some(x=>x.model==="judge"));assert.equal(tournamentState.conversations[0].messages.find(m=>m.kind==="room-goal-verdict").model,"judge");
});
