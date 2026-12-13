"use strict";
const {createHash,randomUUID}=require("node:crypto");
const {sourceCatalog}=require("./room-skill-sources.cjs");
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const minimum=3;
const providers=new Set(["gmail","github","notion"]);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const version=skill=>skill.learning?.version||1;
const allowed=skill=>skill.enabled && skill.learning?.enabled!==false;
const history=skill=>skill.learning?.history||[];
const learningFor=skill=>(skill.learning??={version:1,enabled:true,history:[]});
function lookup(state,id,conversationId){
  const chat=state.conversations.find(c=>c.id===conversationId && c.roomId);
  const skill=state.roomSkills?.find(s=>s.id===id && s.conversationId===conversationId && s.roomId===chat?.roomId);
  if(!chat || !skill)throw Error("Open the room that owns this skill.");
  return {skill,chat};
}

// Join the immutable original result, frozen contributions, and exact confirmed provider payload.
// Edits to a draft after submission must never rewrite what the user approved.
function feedbackCases(state,skill,chat){
  const roster=state.roomLibrary?.rooms?.find(r=>r.id===skill.roomId)?.memberAgentIds;
  if(!same(roster,skill.memberAgentIds))return [];
  const valid=new Set(sourceCatalog(state).map(r=>r.key));
  const runs=new Map((state.roomSkillRuns||[]).filter(r=>r.skillId===skill.id && r.conversationId===chat.id && r.status==="completed").map(r=>[r.id,r]));
  const goals=new Map((state.roomGoals||[]).filter(g=>g.skillId===skill.id && g.conversationId===chat.id && g.status==="completed").map(g=>[g.skillRunId,g]));
  const messages=new Map(chat.messages.filter(m=>m.kind==="room-goal-result" && m.roomSkillId===skill.id && m.draftId && m.privateWork).map(m=>[m.draftId,m]));
  const seenRuns=new Set(),inputs=new Set(),cases=[];
  const receipts=(chat.actionReceipts||[]).filter(r=>r.status==="confirmed" && r.remoteId && providers.has(r.provider))
    .slice().sort((a,b)=>String(a.finished||a.approved).localeCompare(String(b.finished||b.approved)) || a.id.localeCompare(b.id));
  for(const receipt of receipts){
    const message=messages.get(receipt.draftId),run=runs.get(message?.skillRunId),goal=goals.get(run?.id);
    const op=message?.sentPreviews?.[receipt.id];
    if(!goal || !run || seenRuns.has(run.id) || !op || op.provider!==receipt.provider || typeof op.body!=="string" || !op.body.trim())continue;
    if(message.roomGoalId!==goal.id || (run.roomGoalId && run.roomGoalId!==goal.id) ||
       !same(run.memberAgentIds,roster) || !same(goal.memberAgentIds,roster) ||
       !run.sourceKeys?.length || !same(run.sourceKeys,message.skillSourceKeys) ||
       !run.sourceKeys.every(key=>valid.has(key) && skill.sourceKeys.includes(key)))continue;
    const original=Number.isSafeInteger(message.draftOffset)?goal.result?.slice(message.draftOffset):goal.result;
    if(typeof original!=="string" || !original.trim())continue;
    const context=(goal.contributions||[]).map(c=>String(c.agentName||"Agent")+": "+String(c.content||"").slice(0,2000));
    if(!context.length)continue;
    const objective=String(goal.objective||skill.objective).slice(0,4000);
    const input=run.workflowInput;
    const workflowInput=input && Array.isArray(input.snapshots) && same(input.roster?.map(a=>a.id),roster) &&
      input.snapshots.length===run.sourceKeys.length && same(input.snapshots.map(s=>s.key),run.sourceKeys) &&
      input.snapshots.every(s=>valid.has(s.key) && s.version) ? input : null;
    const contributions=goal.contributions.map(c=>({agentId:c.agentId,content:String(c.content||"").slice(0,2000)}));
    const peerAdvice=workflowInput ? String(run.peerAdvice || goal.peerContribution || "").slice(0,4800) : "";
    const fingerprint=digest([objective,context,peerAdvice,workflowInput?.snapshots.map(s=>[s.key,s.version])]);
    seenRuns.add(run.id);
    if(inputs.has(fingerprint))continue;
    inputs.add(fingerprint);
    cases.push({id:run.id,receiptId:receipt.id,objective,context,lead:goal.contributions[0].agentName||"Room lead",original:original.slice(0,12000),approved:op.body.slice(0,12000),
      workflowInput,peerAdvice,contributions,changedSourceKeys:run.changedSourceKeys||[],provider:receipt.provider,used:!!run.learningDecisionId});
  }
  return cases;
}
function batchFor(state,id,conversationId){
  const {skill,chat}=lookup(state,id,conversationId);
  const cases=feedbackCases(state,skill,chat);
  const fresh=cases.filter(c=>!c.used).slice(0,6);
  const pivot=Math.max(1,Math.floor(fresh.length/2));
  const train=fresh.slice(0,pivot),holdout=fresh.slice(pivot);
  const anchor=history(skill).find(r=>r.accepted && r.kind==="trial");
  const protectedIds=new Set(anchor?.holdoutRunIds||[]);
  const guards=cases.filter(c=>protectedIds.has(c.id) && c.used).slice(-2).map(c=>({...c,regressionOnly:true}));
  // Pin all replay inputs, the user's scope and both model and method configuration until commit.
  const signature=digest([id,skill.revision,version(skill),skill.method.text,skill.method.memberText,skill.workflow,skill.learning?.epoch||0,
    state.settings?.provider,state.settings?.model,state.settings?.endpoint,state.modelLibrary?.selected,state.agentRuntime,
    [...train,...holdout,...guards].map(c=>[c.id,c.receiptId,c.objective,c.context,c.original,c.approved,c.provider,c.workflowInput,c.peerAdvice,c.contributions,c.changedSourceKeys])]);
  return {skill,chat,cases,fresh,train,holdout,guards,signature};
}
function forgetInputs(state,id){
  for(const run of state.roomSkillRuns||[])if(run.skillId===id)delete run.workflowInput;
}
function post(chat,skill,receipt){
  const result=receipt.workflowTrial?(receipt.accepted?"Updated":"Kept the current version of"):receipt.kind==="restore"?"Restored":receipt.accepted?"Kept the improved method for":"Kept the current method for";
  chat.updated=receipt.at;
  chat.messages.push({role:"assistant",kind:"room-skill-learning",roomSkillId:skill.id,privateWork:true,
    created:receipt.at,content:result+" "+skill.name+" Â· version "+receipt.version+". "+receipt.reason,learningReceipt:receipt.id});
}
function createSkillLearning({getState,updateState,getRunner,notify=()=>{},now=Date.now,evaluate}){
  const evaluateReplay=evaluate||require("./skill-replay.cjs").evaluateSkillReplay;
  const jobs=new Map(),stopper=new AbortController();
  const stamp=()=>new Date(now()).toISOString();
  function describe(id,conversationId){
    const {skill,cases,fresh}=batchFor(getState(),id,conversationId);
    const error=skill.learning?.failure;
    const status=!allowed(skill)?"paused":jobs.has(id)?"testing":error?"retry":fresh.length>=minimum?"ready":"collecting";
    return {enabled:skill.learning?.enabled!==false,version:version(skill),method:skill.method.text,methodRevision:digest(skill.method.text),status,examples:cases.length,
      pending:cases.filter(c=>!c.used).length,minimum,history:history(skill),error:error?.message||null};
  }
  async function compare(id,conversationId,signal){
    const initial=batchFor(getState(),id,conversationId);
    if(!allowed(initial.skill) || initial.fresh.length<minimum)return;
    const valid=state=>{
      signal.throwIfAborted();
      const latest=batchFor(state,id,conversationId);
      if(!allowed(latest.skill) || latest.signature!==initial.signature)
        throw Error("Room feedback, model or permissions changed. The current method was kept.");
      return latest;
    };
    try{
      const runner=await getRunner(signal);
      valid(getState());
      const generate=async(messages,modelSignal=signal)=>{
        valid(getState());
        const answer=await runner.complete(messages,modelSignal);
        valid(getState());
        return answer;
      };
      const holdout=[...initial.holdout,...initial.guards];
      const result=await evaluateReplay({method:initial.skill.method.text,baseMethod:initial.skill.method.memberText??initial.skill.method.text,
        train:initial.train,holdout,generate,signal});
      const workflowTrial=await require("./workflow-replay.cjs").evaluateWorkflowReplay({skill:initial.skill,train:initial.train,holdout,
        method:result.accepted?result.candidateMethod:initial.skill.method.text,generate,signal});
      updateState(state=>{
        const {skill,chat}=valid(state),settings=learningFor(skill),fromVersion=version(skill);
        const take=result.accepted===true;
        if(take && (typeof result.candidateMethod!=="string" || !result.candidateMethod.trim() || result.candidateMethod.length>6000 ||
          result.candidateMethod===skill.method.text))throw Error("The replay returned an invalid method.");
        const receipt={id:randomUUID(),kind:"trial",at:stamp(),model:runner.model||"local",accepted:take||workflowTrial?.accepted===true,fromVersion,version:fromVersion+((take||workflowTrial?.accepted)?1:0),
          reason:[result.reason,workflowTrial?.reason].filter(Boolean).join(" "),methodAccepted:take,workflowTrial,scores:result.scores,previousMethod:skill.method.text,candidateMethod:result.candidateMethod||skill.method.text,
          trainingRunIds:initial.train.map(c=>c.id),holdoutRunIds:initial.holdout.map(c=>c.id),protectedRunIds:initial.guards.map(c=>c.id),
          providerReceipts:initial.fresh.map(c=>({runId:c.id,receiptId:c.receiptId,provider:c.provider}))};
        if(take)skill.method={...skill.method,memberText:skill.method.memberText??skill.method.text,text:receipt.candidateMethod};
        if(workflowTrial?.accepted)skill.workflow=workflowTrial.candidate;
        if(receipt.accepted){settings.version=receipt.version;skill.revision=(skill.revision||0)+1;}
        const consumed=new Set(initial.fresh.map(c=>c.id));
        for(const run of state.roomSkillRuns)if(consumed.has(run.id))run.learningDecisionId=receipt.id;
        delete settings.failure;settings.history.unshift(receipt);post(chat,skill,receipt);
      });
      notify(conversationId);
    }catch(error){
      if(signal.aborted && stopper.signal.aborted)return;
      // Changed permissions or a changed batch invalidate the trial without consuming its examples.
      updateState(state=>{
        const current=batchFor(state,id,conversationId);
        if(current.signature===initial.signature && allowed(current.skill)){
          const reason=error.name==="TimeoutError"?"Local replay timed out.":"Local replay could not finish.";
          learningFor(current.skill).failure={message:reason+" Your current method is active.",retryAt:now()+15*60*1000};
        }
      });
      notify(conversationId);
    }
  }
  function start(id,conversationId){
    lookup(getState(),id,conversationId);
    if(jobs.has(id))return jobs.get(id).promise;
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,stopper.signal,AbortSignal.timeout(10*60000)]);
    const promise=Promise.resolve().then(()=>compare(id,conversationId,signal)).finally(()=>jobs.delete(id));
    jobs.set(id,{promise,controller});return promise;
  }
  // One local replay at a time. A receipt or restart wakes this scan; timer retries recoverable failures.
  async function tick(){
    if(jobs.size || stopper.signal.aborted)return;
    const state=getState();
    for(const skill of state.roomSkills||[]){
      if(!allowed(skill) || (skill.learning?.failure?.retryAt||0)>now())continue;
      const chat=state.conversations.find(c=>c.id===skill.conversationId && c.roomId===skill.roomId);
      if(chat && feedbackCases(state,skill,chat).filter(c=>!c.used).length>=minimum){
        await start(skill.id,chat.id);return;
      }
    }
  }
  async function rpc(action,input){
    const {id,conversationId}=input;
    lookup(getState(),id,conversationId);
    if(action==="learning")return describe(id,conversationId);
    if(action==="learn"){
      if(jobs.size && !jobs.has(id))throw Error("Another room is testing its method. Try again after it finishes.");
      await start(id,conversationId);return describe(id,conversationId);
    }
    if(!["learningToggle","restoreMethod"].includes(action))throw Error("Unknown learning action.");
    if(action==="learningToggle" && typeof input.enabled!=="boolean")throw Error("Choose whether the skill should learn.");
    updateState(state=>{
      const {skill,chat}=lookup(state,id,conversationId),settings=learningFor(skill);
      if(action==="learningToggle"){settings.enabled=input.enabled;settings.epoch=(settings.epoch||0)+1;delete settings.failure;if(!input.enabled)forgetInputs(state,skill.id);return;}
      const current=version(skill),decision=settings.history.find(r=>r.kind==="restore" || r.accepted);
      if(input.version!==current || decision?.kind!=="trial" || decision.version!==current || !decision.accepted ||
        (input.decisionId !== undefined && input.decisionId !== decision.id))
        throw Error("Refresh this skill to review the current version.");
      if(decision.workflowTrial?.accepted)skill.workflow=decision.workflowTrial.previous;
      forgetInputs(state,skill.id);
      skill.method={...skill.method,text:decision.previousMethod};skill.revision=(skill.revision||0)+1;
      settings.version=current+1;settings.enabled=false;delete settings.failure;
      const receipt={id:randomUUID(),kind:"restore",at:stamp(),accepted:false,fromVersion:current,version:settings.version,
        reason:"The previous method was restored and learning was paused.",restoredDecision:decision.id};
      settings.history.unshift(receipt);post(chat,skill,receipt);
    });
    jobs.get(id)?.controller.abort();
    notify(conversationId);
    if(action==="learningToggle" && input.enabled)void tick().catch(()=>{});
    return describe(id,conversationId);
  }
  return {rpc,tick,active:()=>jobs.size>0,close:()=>stopper.abort()};
}
module.exports={createSkillLearning,feedbackCases};
