"use strict";
const {randomUUID}=require("node:crypto");
const {cleanActivity}=require("./tool-activity.cjs");

// These mutations run inside the workspace store's atomic transaction.
function reserveTool(state, runId, {identity,name,callId,readOnly}) {
  if (readOnly) return;
  state.primeToolJournal ||= {};
  const prior=state.primeToolJournal[identity];
  if (prior) throw Error("This tool operation has an unconfirmed prior outcome or completed in an unfinished turn. Verify the source before attempting it again.");
  if (Object.keys(state.primeToolJournal).length>=256) throw Error("Prime has reached its unresolved operation limit. Review the saved receipts.");
  state.primeToolJournal[identity]={identity,name,callId,runId,state:"requested"};
}
function saveProgress(state, runId, progress) {
  for (const row of progress.receipts || []) {
    const reserved=state.primeToolJournal?.[row.identity];
    if (reserved?.runId!==runId || reserved.callId!==row.id) continue;
    reserved.state=row.state;
    if (row.resultDigest) reserved.resultDigest=row.resultDigest;
  }
}
function commitRun(state, runId) {
  for (const [identity,row] of Object.entries(state.primeToolJournal || {})) {
    if (row.runId===runId && row.state==="completed") delete state.primeToolJournal[identity];
  }
}
function recoverJournal(state) {
  for (const row of Object.values(state.primeToolJournal || {})) if (row.state==="requested") row.state="unknown";
}

async function runRoomPrime({store,run,conversationId,agentId,agentName,input,notifyActivity,riskFork=null}) {
  const runId=randomUUID();let progress=null;
  const turn=await run({...input,riskFork,conversationId,agentId,
    reserveTool:request=>store.updateState(state=>reserveTool(state,runId,request)),
    onProgress:value=>{
      progress=value;
      return store.updateState(state=>{
        saveProgress(state,runId,value);
        state.primeRoomRuns ||= {};
        state.primeRoomRuns[runId]={runId,conversationId,agentId,progress:value};
      });
    },
    activityRunId:runId,
    onToolActivity:async event=>{
      const item=cleanActivity({...event,runId:event?.runId||runId,agentId,agentName});
      if(!item)return;
      let saved;
      await store.updateState(state=>{
        const chat=state.conversations?.find(c=>c.id===conversationId);
        if(!chat)throw Error("The room disappeared before its tool activity could be saved.");
        chat.activityTrail=Array.isArray(chat.activityTrail)?chat.activityTrail:[];
        const existing=chat.activityTrail.find(row=>row.id===item.id&&row.runId===item.runId);
        if(existing)Object.assign(existing,item);else chat.activityTrail.push(item);
        chat.activityTrail=chat.activityTrail.slice(-60);
        saved={...chat.activityTrail.find(row=>row.id===item.id&&row.runId===item.runId)};
      });
      try{await notifyActivity?.(conversationId,saved);}catch{/* UI notification is advisory; durable activity is authoritative. */}
    },
  }).catch(error=>{
    progress=error.primeProgress||progress;
    store.updateState(state=>{
      if(progress)saveProgress(state,runId,progress);
      const chat=state.conversations.find(c=>c.id===conversationId);
      if(chat&&progress){
        const at=new Date().toISOString();
        chat.messages.push({role:"assistant",kind:"prime-room-receipt",agentId,agentName,created:at,
          content:"The room agent stopped. Review the saved tool outcomes before retrying.",
          primeProgress:progress,toolReceipts:(progress.receipts||[]).map(row=>({name:row.name,status:row.state,identity:row.identity,callId:row.id}))});
        chat.updated=at;
      }
      if(state.primeRoomRuns)delete state.primeRoomRuns[runId];
    });
    throw error;
  });
  store.updateState(state=>{
    if(!state.conversations.some(c=>c.id===conversationId))throw Error("The room disappeared before its Prime receipt could be saved.");
    state.primeRoomRuns ||= {};
    state.primeRoomRuns[runId]={runId,conversationId,agentId,agentName,status:"completed",progress:turn.progress,result:turn.text};
  });
  return {...turn,runId};
}

function commitRoomRun(state,runId){commitRun(state,runId);if(state.primeRoomRuns)delete state.primeRoomRuns[runId];}

function publishHeldRoomReceipts(state,conversationId){
  const chat=state.conversations.find(c=>c.id===conversationId);if(!chat)return;
  for(const run of Object.values(state.primeRoomRuns||{})){
    if(run.conversationId!==conversationId||run.posted||!run.progress)continue;
    const at=new Date().toISOString();
    chat.messages.push({role:"assistant",kind:"prime-room-receipt",agentId:run.agentId,agentName:run.agentName,created:at,
      content:run.result?`Saved before the room stopped:\n\n${run.result}`:"The room stopped with held tool outcomes. Review these receipts before retrying.",
      primeProgress:run.progress,toolReceipts:(run.progress.receipts||[]).map(row=>({name:row.name,status:row.state,identity:row.identity,callId:row.id}))});
    chat.updated=at;run.posted=true;
  }
}

function acknowledgeOutcome(state,chat,{identity,callId,outcome}){
  if(!["completed","not-applied"].includes(outcome))throw Error("Confirm the outcome after checking the affected source.");
  const row=state.primeToolJournal?.[identity];
  if(!row||row.callId!==callId||!["completed","unknown","failed"].includes(row.state))throw Error("The held operation changed or is still running. Refresh its receipt.");
  const receipt=chat.messages.flatMap(message=>message.toolReceipts||[]).find(r=>r.identity===identity&&r.callId===callId);
  if(!receipt)throw Error("This conversation does not contain that operation receipt.");
  delete state.primeToolJournal[identity];
  for(const message of chat.messages)for(const r of message.toolReceipts||[])if(r.identity===identity&&r.callId===callId)r.reconciled=outcome;
  const at=new Date().toISOString();chat.updated=at;
  chat.messages.push({role:"assistant",kind:"prime-outcome-confirmation",created:at,
    content:`You confirmed that ${row.name} was ${outcome==="completed"?"already completed":"not applied"}. The hold is cleared. No operation was retried.`,
    primeOutcome:{identity,callId,outcome,confirmedBy:"user",at}});
  return chat;
}
module.exports={reserveTool,saveProgress,commitRun,recoverJournal,runRoomPrime,commitRoomRun,publishHeldRoomReceipts,acknowledgeOutcome};
