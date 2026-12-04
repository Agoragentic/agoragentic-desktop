"use strict";

const { randomUUID, createHash } = require("node:crypto");
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const {defaultWorkflow,normalizeWorkflow}=require("./room-workflow.cjs");
const pollInterval = 15 * 60 * 1000;
const pending = row => Boolean(row && ["queued", "running"].includes(row.status));
const peerEnabled = row => row?.peerEnabled === true || row?.peer?.enabled === true || row?.allowAutomaticPeer === true;

function scheduleSpec(input) {
  const {kind, hour, minute, weekdays = []} = input || {};
  if (!["daily","weekly"].includes(kind) || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
      !Number.isInteger(minute) || minute < 0 || minute > 59 ||
      !Array.isArray(weekdays) || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6) ||
      (kind === "weekly" && !weekdays.length)) throw Error("Choose a local time and valid weekdays for the schedule.");
  return {kind, hour, minute, weekdays:kind === "weekly" ? [...new Set(weekdays)].sort() : []};
}
function nextSlot(schedule, earliest) {
  const date = new Date(earliest);
  date.setHours(schedule.hour, schedule.minute, 0, 0);
  while (date.getTime() < earliest || (schedule.kind === "weekly" && !schedule.weekdays.includes(date.getDay()))) {
    date.setDate(date.getDate()+1);
    date.setHours(schedule.hour,schedule.minute,0,0);
  }
  return date.getTime();
}
function createRoomSkills({getState,updateState,roomTurns,notify=()=>{},listSources=()=>[],readSource,sourceValid=()=>true,now=()=>Date.now()}) {
  const rows = state => state.roomSkills || [];
  const runs = state => state.roomSkillRuns || [];
  const skill = (state,id) => rows(state).find(row => row.id===id);
  const stamp = () => new Date(now()).toISOString();
  const shutdown = new AbortController();
  const jobs = new Map();
  function edit(id,fn) {
    return updateState(state => {
      const row=skill(state,id);
      if (!row) throw Error("Skill not found.");
      return fn(row,state);
    });
  }
  function serial(id,fn) {
    const old = jobs.get(id) || Promise.resolve();
    const job = old.catch(()=>{}).then(fn);
    jobs.set(id,job);
    const release=()=>{if(jobs.get(id)===job)jobs.delete(id);};
    job.then(release,release);
    return job;
  }
  function validateKeys(keys,state=getState()) {
    if (!Array.isArray(keys) || keys.length>16 || new Set(keys).size!==keys.length)
      throw Error("Choose up to 16 distinct sources.");
    for (const key of keys) if (typeof key!=="string" || !sourceValid(key,state))
      throw Error("A selected source is unavailable. Choose its source again.");
    return keys.slice().sort();
  }
  async function capture(row) {
    const keys=validateKeys(row.sourceKeys);
    const records=await Promise.all(keys.map(async key=>{
      const data=await readSource(key,{signal:shutdown.signal});
      if (data?.key!==key || !data.version || typeof data.version!=="string") throw Error("A selected source returned an incomplete snapshot.");
      return {key,version:data.version,provider:data.provider,label:String(data.label||"Source").slice(0,180),
        excerpt:String(data.excerpt||"").slice(0,2400),url:data.url||null};
    }));
    shutdown.signal.throwIfAborted();
    return records;
  }
  function workflowInput(state,row,records,changedSourceKeys=[]) {
    const room=state.roomLibrary?.rooms?.find(item=>item.id===row.roomId);
    const agents=state.workspace?.agents||[];
    const roster=(room?.memberAgentIds||row.memberAgentIds||[]).map(id=>agents.find(agent=>agent.id===id)).filter(Boolean).map(agent=>({id:agent.id,name:agent.name,goal:agent.goal,capabilities:Array.isArray(agent.capabilities)?agent.capabilities.slice(0,16):[]}));
    const pages=(state.roomLibrary?.pages||[]).filter(page=>page.roomId===row.roomId).slice(0,8).map(page=>({id:page.id,title:String(page.title||"").slice(0,180),body:String(page.body||"").slice(0,600)}));
    return {room:room?.name||row.name,roster,snapshots:records.slice(0,16).map(source=>({key:source.key,version:source.version,provider:source.provider,label:source.label,url:source.url||null,excerpt:String(source.excerpt||"").slice(0,2400)})),changedSourceKeys:changedSourceKeys.slice(0,16),pages};
  }
  function pruneWorkflowInputs(state,skillId,keepCompleted=18) {
    const history=runs(state).filter(run=>run.skillId===skillId && run.status==="completed").sort((a,b)=>String(b.finishedAt||b.createdAt).localeCompare(String(a.finishedAt||a.createdAt)));
    const keep=new Set(history.slice(0,keepCompleted).map(run=>run.id));
    for(const run of runs(state).filter(item=>item.skillId===skillId && item.status==="completed")) if(!keep.has(run.id)) delete run.workflowInput;
  }
  function unchanged(original,current,state) {
    if (!current.enabled || current.revision!==original.revision) throw Error("The skill changed during this check. Run it again with its current settings.");
    validateKeys(current.sourceKeys,state);
  }
  function reserve(state,row,trigger,records,changedSourceKeys=[]) {
    const run={id:"roomskillrun_"+randomUUID(),skillId:row.id,sourceGoalId:row.sourceGoalId,conversationId:row.conversationId,
      skillName:row.name,objective:row.objective,methodVersion:row.learning?.version||1,memberMethodText:row.method.memberText??row.method.text,methodText:row.method.text,methodRevision:digest(row.method.text),
      memberAgentIds:row.memberAgentIds.slice(),roles:row.roles,workflow:normalizeWorkflow(row.workflow||defaultWorkflow(row.memberAgentIds.map(id=>({id}))),row.memberAgentIds.map(id=>({id}))),...(row.learning?.enabled!==false?{workflowInput:workflowInput(state,row,records,changedSourceKeys)}:{}),trigger,sourceKeys:row.sourceKeys.slice(),sourceContext:records,
      changedSourceKeys,delegateInstruction:peerEnabled(row)?row.delegateInstruction:undefined,peerEnabled:peerEnabled(row),createdAt:stamp(),roomGoalId:null,status:"queued"};
    (state.roomSkillRuns??=[]).unshift(run);
    return run.id;
  }
  function publicRun(run) {
    if(!run)return null;
    const copy=structuredClone(run);
    copy.sourceContext=copy.sourceContext.map(({excerpt,...info})=>info);
    delete copy.workflowInput;
    return copy;
  }
  function pump() {
    const snapshot=getState();
    const staleInputs=runs(snapshot).filter(run=>{
      if(!run.workflowInput || pending(run))return false;
      const current=skill(snapshot,run.skillId);
      return !current?.enabled || current.learning?.enabled===false || !run.sourceKeys.every(key=>current.sourceKeys.includes(key) && sourceValid(key,snapshot)) ||
        JSON.stringify(current.memberAgentIds)!==JSON.stringify(snapshot.roomLibrary?.rooms?.find(r=>r.id===current.roomId)?.memberAgentIds);
    }).map(run=>run.id);
    const overLimit=rows(snapshot).filter(row=>runs(snapshot).filter(run=>run.skillId===row.id && run.status==="completed" && run.workflowInput).length>18);
    if(staleInputs.length||overLimit.length)updateState(state=>{
      for(const run of runs(state))if(staleInputs.includes(run.id))delete run.workflowInput;
      for(const row of overLimit)pruneWorkflowInputs(state,row.id);
    });
    for(const initial of runs(getState()).filter(pending).reverse()){
      const state=getState(), row=runs(state).find(r=>r.id===initial.id);
      if(!row || !pending(row))continue;
      const goals=state.roomGoals||[],child=goals.find(g=>g.skillRunId===row.id && g.conversationId===row.conversationId);
      const record=(status,extra={})=>updateState(next=>{
        const live=runs(next).find(r=>r.id===row.id);
        if(!pending(live))return;
        Object.assign(live,{status},extra);
        if(!pending(live)){
          live.sourceContext=live.sourceContext.map(({excerpt,...meta})=>meta);
          if(status!=="completed") delete live.workflowInput;
          else pruneWorkflowInputs(next,live.skillId);
          const chat=next.conversations?.find(c=>c.id===live.conversationId);
          if(chat && live.error && !chat.messages.some(m=>m.skillRunReceipt?.id===live.id)){
            const receipt={id:live.id,skillId:live.skillId,status,finishedAt:live.finishedAt,error:live.error};
            chat.updated=live.finishedAt;
            chat.messages.push({kind:"room-skill-run-receipt",role:"assistant",created:live.finishedAt,skillRunId:live.id,roomSkillId:live.skillId,
              skillRunReceipt:receipt,privateWork:Boolean(live.sourceKeys.length),content:"Skill run "+status+". "+live.error});
          }
        }
      });
      const saved=skill(state,row.skillId);
      if(!saved || !row.sourceKeys.every(k=>saved.sourceKeys.includes(k) && sourceValid(k,state))){
        record("stale",{error:"A selected source was removed or replaced.",finishedAt:stamp()});
        if(child && pending(child))roomTurns.stopGoal(child.id,"A selected source was removed or replaced.");
        notify(row.conversationId);continue;
      }
      if(child){
        if(row.roomGoalId!==child.id || !pending(child))record(pending(child)?"running":child.status,
          {roomGoalId:child.id,...(pending(child)?{}:{finishedAt:child.finalizedAt||stamp(),error:child.error})});
        continue;
      }
      if(row.status==="running"){record("failed",{error:"The linked room goal could not be recovered.",finishedAt:stamp()});notify(row.conversationId);continue;}
      if(goals.some(g=>g.conversationId===row.conversationId && pending(g)))continue;
      try{
        const started=roomTurns.startGoal(row.conversationId,row.objective,{skillId:row.skillId,skillRunId:row.id,trigger:row.trigger,
          workflow:row.workflow,methodText:row.methodText,memberMethodText:row.memberMethodText??row.methodText,memberAgentIds:row.memberAgentIds,delegateInstruction:peerEnabled(row)?row.delegateInstruction:undefined,peerEnabled:peerEnabled(row),sourceContext:{sourceKeys:row.sourceKeys,changedSourceKeys:row.changedSourceKeys||[],snapshots:row.sourceContext}});
        record("running",{roomGoalId:started.id,startedAt:stamp()});
      }catch(error){record("failed",{error:error.message,finishedAt:stamp()});}
      notify(row.conversationId);
    }
  }
  async function checkSource(id) {
    const original=skill(getState(),id);
    if(!original?.enabled || !original.sourceTrigger.enabled)return null;
    const records=await capture(original);
    const versions=Object.fromEntries(records.map(r=>[r.key,r.version]));
    const fingerprint=digest(versions);
    const outcome=edit(id,(row,state)=>{
      unchanged(original,row,state);
      const watch=row.sourceTrigger,baseline=!watch.fingerprint,changed=!baseline && watch.fingerprint!==fingerprint;
      const changedKeys=Object.keys(versions).filter(k=>versions[k]!==watch.versions?.[k]);
      Object.assign(watch,{fingerprint,versions,lastCheckedAt:stamp(),nextPollAt:now()+pollInterval,lastError:null});
      if(baseline)return {baseline:true};
      if(!changed)return {changed:false};
      return {changed:true,started:true,runId:reserve(state,row,"source-change",records,changedKeys)};
    });
    pump();return outcome;
  }
  async function scheduled(id) {
    const original=skill(getState(),id);
    if(!original?.enabled || !original.schedule || original.nextRunAt>now())return;
    const records=await capture(original);
    edit(id,(row,state)=>{
      unchanged(original,row,state);
      if(row.nextRunAt!==original.nextRunAt)return;
      row.lastTriggeredAt=new Date(row.nextRunAt).toISOString();
      row.nextRunAt=nextSlot(row.schedule,now()+1);
      row.retryAt=null;row.scheduleError=null;
      reserve(state,row,"schedule",records);
    });
    pump();
  }
  async function safeCheck(row,source) {
    try{return await serial(row.id,()=>source?checkSource(row.id):scheduled(row.id));}
    catch(error){
      if(shutdown.signal.aborted)return;
      edit(row.id,current=>{
        if(current.revision!==row.revision)return;
        if(source)Object.assign(current.sourceTrigger,{lastError:error.message,nextPollAt:now()+pollInterval});
        else Object.assign(current,{scheduleError:error.message,retryAt:now()+pollInterval});
      });
      notify(row.conversationId);
    }
  }
  async function tick({startup=false}={}) {
    pump();
    await Promise.all(rows(getState()).filter(r=>r.enabled).map(async row=>{
      if(row.schedule && row.nextRunAt<=now() && (!row.retryAt || row.retryAt<=now()))await safeCheck(row,false);
      if(row.sourceTrigger?.enabled && (startup || !(row.sourceTrigger.nextPollAt>now())))await safeCheck(row,true);
    }));
    pump();
  }
  function save(input) {
    const state=getState(),goal=state.roomGoals?.find(g=>g.id===input.goalId && (!input.conversationId || g.conversationId===input.conversationId));
    if(goal?.status!=="completed")throw Error("Choose a completed goal from this room.");
    const keys=validateKeys(input.sourceKeys||[],state);
    const name=String(input.name||goal.objective).trim().slice(0,120);
    const roles=(goal.contributions||[]).map(c=>({agentId:c.agentId,agentName:c.agentName}));
    const method=String(input.method||"Have each saved room member review the current evidence. Combine their findings into one follow-up for the saved goal.").trim().slice(0,4000);
    if(!name || !method)throw Error("Enter a name and method.");
    const row={id:"roomskill_"+randomUUID(),sourceGoalId:goal.id,conversationId:goal.conversationId,roomId:goal.roomId,name,objective:goal.objective,delegateInstruction:goal.delegateInstruction,
      memberAgentIds:[...goal.memberAgentIds],roles,method:{text:method,memberText:method},workflow:defaultWorkflow(goal.memberAgentIds.map(id=>({id}))),sourceKeys:keys,enabled:true,
      sourceTrigger:{enabled:false,fingerprint:null},schedule:null,nextRunAt:null,peerEnabled:input.peerEnabled===true || input.peer?.enabled===true || input.allowAutomaticPeer===true,revision:1,createdAt:stamp()};
    updateState(next=>{(next.roomSkills??=[]).unshift(row);});return structuredClone(row);
  }
  function reconfigure(row,action,input,state) {
    if(action==="schedule"){row.schedule=scheduleSpec(input.schedule);row.nextRunAt=nextSlot(row.schedule,now());row.retryAt=null;row.scheduleError=null;}
    if(action==="unschedule"){row.schedule=null;row.nextRunAt=null;row.scheduleError=null;}
    if(action==="disable" || action==="enable"){
      row.enabled=action==="enable";
      if(row.enabled && row.schedule)row.nextRunAt=nextSlot(row.schedule,now());
      if(!row.enabled)for(const run of runs(state).filter(r=>r.skillId===row.id))delete run.workflowInput;
      if(!row.enabled)for(const run of runs(state).filter(r=>r.skillId===row.id && r.status==="queued")){
        run.status="stopped";run.finishedAt=stamp();run.sourceContext=run.sourceContext.map(({excerpt,...meta})=>meta);
      }
    }
    if(action==="setSources" || (action==="sourceWatch" && input.sourceKeys!==undefined)){
      const keys=validateKeys(input.sourceKeys,state);
      if(JSON.stringify(keys)!==JSON.stringify(row.sourceKeys)){
        row.sourceKeys=keys;row.sourceTrigger={enabled:keys.length>0 && row.sourceTrigger.enabled,fingerprint:null};
        for(const run of runs(state).filter(item=>item.skillId===row.id)) delete run.workflowInput;
      }
    }
    if(action==="sourceWatch"){
      const enabled=input.enabled!==false;
      if(enabled && !row.sourceKeys.length)throw Error("Choose at least one source to watch.");
      if(enabled!==row.sourceTrigger.enabled)row.sourceTrigger={enabled,fingerprint:null};
    }
    if(action==="peerAutomation" || action==="peer") row.peerEnabled=input.enabled===true;
    row.revision++;row.updatedAt=stamp();return JSON.parse(JSON.stringify(row));
  }
  async function rpc(action,input={}) {
    const state=getState(),inRoom=row=>!input.conversationId || row.conversationId===input.conversationId;
    if(action==="snapshot" || action==="list")return structuredClone(rows(state).filter(inRoom));
    if(action==="runs")return runs(state).filter(r=>inRoom(r) && (!input.id || r.skillId===input.id)).slice(0,100).map(publicRun);
    if(action==="save")return save(input);
    const row=skill(state,input.id);
    if(!row || !inRoom(row))throw Error("This skill does not belong to the room.");
    if(action==="observe")return serial(row.id,()=>checkSource(row.id));
    if(action==="run")return serial(row.id,async()=>{
      const original=skill(getState(),row.id);
      if(!original.enabled)throw Error("Resume the skill before running it.");
      const records=await capture(original);
      const event=input.trigger==="event";
      const id=edit(row.id,(current,next)=>{unchanged(original,current,next);const runId=reserve(next,current,event?"event":"manual",records);
        if(event){const run=next.roomSkillRuns.find(r=>r.id===runId);if(run)run.eventNote=String(input.eventNote||"An event").replace(/\s+/g," ").slice(0,200);}
        return runId;});
      pump();return publicRun(runs(getState()).find(r=>r.id===id));
    });
    if(!["enable","disable","schedule","unschedule","sourceWatch","setSources","peerAutomation","peer"].includes(action))throw Error("Unknown room skill action.");
    const updated=edit(row.id,(current,next)=>reconfigure(current,action,input,next));
    if(["sourceWatch","setSources"].includes(action) && updated.enabled && updated.sourceTrigger.enabled && !updated.sourceTrigger.fingerprint)
      await serial(row.id,()=>checkSource(row.id));
    return structuredClone(skill(getState(),row.id));
  }
  return {rpc,tick,observe:id=>rpc("observe",{id}),run:id=>rpc("run",{id}),snapshot:()=>structuredClone(rows(getState())),close:()=>shutdown.abort()};
}
module.exports={createRoomSkills};
