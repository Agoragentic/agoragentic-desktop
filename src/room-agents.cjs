"use strict";
const { queueFields } = require("./resource-wait-label.cjs");
const {answerFormatGuidance,generateAnswerSurface}=require("./answer-format.cjs");
const {buildWorkerBrief,attachWorkerBrief}=require("./worker-brief.cjs");

function assignPortraits(agents) {
  const assigned = new Set(agents.map(a=>a.avatarSerial).filter(n=>Number.isSafeInteger(n)&&n>0));
  let serial = 1;
  for (const agent of agents) {
    if (!Number.isSafeInteger(agent.avatarSerial) || agent.avatarSerial<=0) {
      while (assigned.has(serial)) serial++;
      agent.avatarSerial = serial;
      assigned.add(serial++);
    }
    if (!Number.isInteger(agent.portrait) || agent.portrait<0 || agent.portrait>5)
      agent.portrait = (agent.avatarSerial-1)%6;
  }
  return agents;
}
function createRoomTurns({getState,updateState,runner,resolveAttachments,resolveImages,notify=()=>{},peerContribution,delegation,validateSources=()=>true,validateSourcesSync=()=>true,webSearch=null,usageTask=null}) {
  const working=new Map();
  function stripExcerpts(records) {
    return records.map(({excerpt, ...metadata}) => metadata);
  }
  function finalizeRun(state,goal,status,stamp) {
    if (!goal.skillRunId) return null;
    const receipt={id:goal.skillRunId,goalId:goal.id,skillId:goal.skillId,status,finishedAt:stamp,
      sourceKeys:goal.sourceContext?.sourceKeys?.slice()||[],outputCheck:goal.outputCheck||null};
    if (goal.error)receipt.error=goal.error;
    const run=state.roomSkillRuns?.find(r=>r.id===goal.skillRunId && r.skillId===goal.skillId);
    if (run) {
      Object.assign(run,{status,roomGoalId:goal.id,finishedAt:stamp,outputCheck:receipt.outputCheck,...(goal.peerContribution?{peerAdvice:String(goal.peerContribution).slice(0,4800)}:{})});
      if (goal.error)run.error=goal.error;
      if (Array.isArray(run.sourceContext))run.sourceContext=stripExcerpts(run.sourceContext);
      if (status !== "completed") delete run.workflowInput;
    }
    if(goal.sourceContext?.snapshots)goal.sourceContext.snapshots=stripExcerpts(goal.sourceContext.snapshots);
    return receipt;
  }
  function memberToolReceipts(goal) {
    return (goal.contributions || []).flatMap((contribution) =>
      (Array.isArray(contribution.toolReceipts) ? contribution.toolReceipts : []).slice(0, 20).map((receipt) => ({
        ...receipt,
        agentId: contribution.agentId || null,
        agentName: contribution.agentName || null,
      }))
    ).slice(-80);
  }
  function finishWithoutResult(state,goal,status,error) {
    const stamp=new Date().toISOString();
    Object.assign(goal,{status,updatedAt:stamp,error});
    const prior=state.roomSkillRuns?.find(r=>r.id===goal.skillRunId);
    const receipt=finalizeRun(state,goal,prior?.status==="stale"?"stale":status,stamp);
    const chat=state.conversations?.find(c=>c.id===goal.conversationId);
    if(receipt && chat && !chat.messages.some(m=>m.kind==="room-skill-run-receipt" && m.skillRunId===receipt.id)){
      chat.updated=stamp;
      chat.messages.push({role:"assistant",kind:"room-skill-run-receipt",content:"Skill run "+status+". "+(error||""),
        roomSkillId:goal.skillId,skillRunId:receipt.id,skillRunReceipt:receipt,
        privateWork:Boolean(receipt.sourceKeys.length),skillSourceKeys:receipt.sourceKeys,created:stamp});
    }
    return goal;
  }
  const {reviewSynthesis}=require("./skill-output-quality.cjs");
  const {roomSynthesisMessages}=require("./room-synthesis.cjs");
  const {normalizeWorkflow,replayWorkflow}=require("./room-workflow.cjs");
  const active=id=>working.get(id)?.stamp || [...working.values()].find(item=>item.conversationId===id)?.stamp || null;
  function activity(conversationId) {
    const rows = [];
    for (const [key, item] of working) {
      if (key === conversationId) {
        const stamp = item.stamp || {};
        rows.push({kind:"chat", goalId:null, agentId:stamp.agentId || null, agentName:stamp.agentName || null,
          phase:stamp.phase || "working", waitingMemory:stamp.phase === "waiting-memory", task:item.task || "Room message"});
      } else if (key.startsWith("room-goal:") && item.conversationId === conversationId) {
        const goalId = key.slice("room-goal:".length), stamp = item.stamp || {};
        const goal = roomGoalState(getState()).find(row => row.id === goalId);
        rows.push({kind:"goal", goalId, agentId:stamp.agentId || null, agentName:stamp.agentName || null,
          phase:stamp.phase || "working", task:String(goal?.objective || "Room goal").slice(0,160),
          waitingMemory:stamp.phase === "waiting-memory", resourceWait:goal?.resourceWait || null,
          agentAvatarSeed:stamp.agentAvatarSeed || null, assignment:goal?.team?.assignments?.find(a=>a.agentId===stamp.agentId)?.task || null});
      }
    }
    return rows;
  }
  const roomGoalState = state => {
    state.roomGoals ??= [];
    return state.roomGoals;
  };
  const readRoom = conversationId => {
    const state=getState();
    const chat=(state.conversations||[]).find(c=>c.id===conversationId);
    const room=state.roomLibrary?.rooms?.find(r=>r.id===chat?.roomId);
    if(!chat||!room) throw Error("This conversation is not attached to a room.");
    const agents=assignPortraits(state.workspace?.agents||[]);
    const members=(room.memberAgentIds||[]).map(id=>agents.find(a=>a.id===id)).filter(Boolean);
    if(!members.length) throw Error("Add at least one agent to this room first.");
    return {chat,room,members,pages:(state.roomLibrary?.pages||[]).filter(p=>p.roomId===room.id).slice(0,8)};
  };
  async function generatedSurface(result, request, signal) {
    return generateAnswerSurface({request,answer:result,complete:async (messages,bounded,schema)=>{
      const model=await runner(bounded);
      const complete=model.present || model.complete;
      return complete.call(model,messages,bounded,schema);
    },signal});
  }
  const executionMeta=runner=>{
    if(!runner || typeof runner.model!=="string" || !runner.model.trim()) return null;
    const meta={model:runner.model.slice(0,256)};
    if(runner.modelRouting?.automatic) meta.modelRouting=runner.modelRouting;
    if(runner.resourceFallback && typeof runner.resourceFallback === "object") {
      meta.resourceFallback={model:String(runner.resourceFallback.model||"").slice(0,128),reason:String(runner.resourceFallback.reason||"").slice(0,240)};
    }
    return meta;
  };
  const saveGoal = (goalId, mutator) => updateState(state => {
    const goals=roomGoalState(state), goal=goals.find(x=>x.id===goalId);
    if(!goal) throw Error("Room goal not found.");
    return mutator(goal,state);
  });
  const peerEnabled = item => item?.peerEnabled === true;
  const mayContactPeer = goal => goal.skillId || goal.sourceContext ? peerEnabled(goal) : goal.peerEnabled !== false;
  async function pairedAdvice(goal, signal) {
    if (goal.delegatedStepId) return String(goal.peerContribution || "");
    if (!peerContribution || !mayContactPeer(goal) || (typeof goal.peerContribution === "string" && goal.peerContribution.trim())) return String(goal.peerContribution || "");
    if (goal.skillId) {
      const savedSkill=getState().roomSkills?.find(skill=>skill.id===goal.skillId && skill.conversationId===goal.conversationId);
      if (!savedSkill?.enabled || !peerEnabled(savedSkill)) return "";
    }
    // Only the original objective crosses the peer boundary; source excerpts and generated text stay local.
    const peerGoal={id:String(goal.id),roomId:String(goal.roomId),conversationId:String(goal.conversationId),objective:String(goal.objective).slice(0,6000),peerEnabled:true,automatic:Boolean(goal.skillId || goal.sourceContext)};
    const advice=await peerContribution(peerGoal,signal);
    signal.throwIfAborted();
    if(typeof advice!=="string" || !advice.trim()) return "";
    const text=advice.trim().slice(0,4800);
    saveGoal(goal.id,g=>{if(!g.peerContribution)g.peerContribution=text;g.peerContributionReceivedAt=new Date().toISOString();});
    return text;
  }
  async function executeGoal(goalId) {
    const initial=roomGoalState(getState()).find(x=>x.id===goalId);
    if(!initial || ["completed","stopped","failed"].includes(initial.status)) return initial;
    if(initial.delegatedStepId && !initial.delegationSettled)return initial;
    if(working.has("room-goal:"+goalId)) return initial;
    let view,startIndex,controller,timeout;
    try {
      view=readRoom(initial.conversationId);
      const frozen=initial.memberAgentIds||view.members.map(agent=>agent.id);
      if(frozen.join("|")!==view.members.map(agent=>agent.id).join("|")) throw Error("Room membership changed. Restart the goal with the current members.");
      view.members=frozen.map(id=>view.members.find(agent=>agent.id===id));
      if(view.members.some(agent=>!agent)) throw Error("A room goal member is unavailable.");
      startIndex=Math.max(0,Number(initial.nextMemberIndex)||0);
      controller=new AbortController(); timeout=setTimeout(()=>controller.abort(),Math.min(15*60*1000,Math.max(1,view.members.length+1)*100000)); timeout.unref();
      const signal=controller.signal;
      working.set("room-goal:"+goalId,{controller,conversationId:view.chat.id,stamp:null});
      saveGoal(goalId,g=>{g.status="running";g.startedAt??=new Date().toISOString();g.updatedAt=new Date().toISOString();});
      let current=initial,lead,synthesis,outputCheck=null;
      const modelExecutions=[];
      let workflowExecution=null,finalExecution=null;
      const rememberExecution=runner=>{const meta=executionMeta(runner);if(meta)modelExecutions.push(meta);return meta;};
      const goalKey="room-goal:"+goalId;
      const setResourceWait=(meta={})=>{
        const reason=String(meta.reason||"Waiting for local memory").slice(0,240), at=new Date().toISOString();
        saveGoal(goalId,g=>{if(g.status==="running"){g.resourceWait={phase:"before-inference",reason,...queueFields(meta),at};g.updatedAt=at;}});
        const active=working.get(goalKey);if(active?.stamp)active.stamp={...active.stamp,phase:"waiting-memory"};
        notify(view.chat.id);
      };
      const clearResourceWait=()=>{
        saveGoal(goalId,g=>{if(g.resourceWait){delete g.resourceWait;g.updatedAt=new Date().toISOString();}});
        const active=working.get(goalKey);if(active?.stamp?.phase==="waiting-memory")active.stamp={...active.stamp,phase:"working"};
        notify(view.chat.id);
      };
      const goalRunner=(runSignal,agent,opts={})=>runner(runSignal,agent,{...opts,conversationId:view.chat.id,onResourceWait:setResourceWait,onResourceReady:clearResourceWait});
      if(initial.workflow){
        const run=getState().roomSkillRuns?.find(r=>r.id===initial.skillRunId);
        const input=run?.workflowInput||{roster:view.members,room:view.room.name,pages:view.pages,
          snapshots:initial.sourceContext?.snapshots||[],changedSourceKeys:initial.sourceContext?.changedSourceKeys||[]};
        function guard(state){
          signal.throwIfAborted();
          const goal=state.roomGoals.find(g=>g.id===goalId);
          if(goal?.status!=="running")throw Error("This room goal stopped.");
          if(JSON.stringify(state.roomLibrary.rooms.find(r=>r.id===goal.roomId)?.memberAgentIds)!==JSON.stringify(frozen))
            throw Error("Room membership changed while the goal was running.");
          if(goal.sourceContext?.sourceKeys?.length && !validateSourcesSync(goal.sourceContext.sourceKeys,goal,state))
            throw Error("A selected source changed while the goal was running.");
        }
        const checkedSource=async()=>{
          guard(getState());
          if(initial.sourceContext?.sourceKeys?.length && !(await validateSources(initial.sourceContext.sourceKeys,initial)))
            throw Error("A selected source changed during this workflow.");
          guard(getState());
        };
        const stamp=agent=>{
          const visual=view.members.find(item=>item.id===agent.id);
          return {agentId:agent.id,agentName:agent.name,agentPortrait:visual.portrait,avatarSerial:visual.avatarSerial,agentAvatarSeed:visual.avatarSeed};
        };
        const peerAdvice=await pairedAdvice(initial,signal);
        const output=await replayWorkflow({...input,workflow:initial.workflow,objective:initial.objective,method:initial.methodText,
          memberMethod:initial.memberMethodText,signal,priorContributions:initial.contributions,priorReview:initial.workflowReview,
          peerAdvice,
          async generate(messages,_signal,agent){await checkedSource();const model=await goalRunner(signal,agent);await checkedSource();
            const brief=buildWorkerBrief({objective:initial.objective,room:view.room.name,agent,assignment:{task:"Complete the current saved workflow step."},plan:{deliverable:[]},documents:view.pages,selectedSources:initial.sourceContext?.sourceKeys||[],prior:initial.contributions||[]});
            const answer=await model.complete(attachWorkerBrief(messages,brief),signal);await checkedSource();workflowExecution=rememberExecution(model);return answer;},
          onPhase(agent,phase){guard(getState());working.get("room-goal:"+goalId).stamp={...stamp(agent),phase};notify(view.chat.id);},
          onContribution(agent,content){saveGoal(goalId,(g,state)=>{guard(state);
            g.contributions.push({...stamp(agent),content,created:new Date().toISOString(),...(workflowExecution?{...workflowExecution}: {})});
            workflowExecution=null;
            g.nextMemberIndex=g.contributions.length;g.updatedAt=new Date().toISOString();});},
          onReview(review){saveGoal(goalId,(g,state)=>{guard(state);g.workflowReview=review;});}
        });
        synthesis=output.synthesis;outputCheck=output.outputCheck;finalExecution=workflowExecution;
        lead=input.roster.find(agent=>agent.id===initial.workflow.leadId);
      }else if(!initial.skillId && !initial.methodText && !initial.sourceContext && !initial.delegatedStepId){
        // A team, as in Linger: the lead plans who does what, each member posts its part, a checker reviews when the
        // pattern calls for it, and the lead assembles the deliverable. Every step shows in the room as it lands.
        const T=require("./room-team.cjs");
        const stampOf=a=>({agentId:a.id,agentName:a.name,agentPortrait:a.portrait,avatarSerial:a.avatarSerial,agentAvatarSeed:a.avatarSeed});
        const setPhase=(a,phase)=>{working.get("room-goal:"+goalId).stamp={...stampOf(a),phase};notify(view.chat.id);};
        const post=msg=>{updateState(state=>{const chat=state.conversations.find(c=>c.id===view.chat.id);if(!chat)return;const at=new Date().toISOString();chat.updated=at;chat.messages.push({...msg,created:at,roomGoalId:goalId});});notify(view.chat.id);};
        const sameMembers=()=>{const now=readRoom(initial.conversationId);if((initial.memberAgentIds||[]).join("|")!==now.members.map(a=>a.id).join("|"))throw Error("Room membership changed while the goal was running.");};
        lead=view.members.find(a=>a.id===view.room.ownerAgentId)||view.members[0];
        let fresh=roomGoalState(getState()).find(x=>x.id===goalId);
        if(!fresh.team){
          setPhase(lead,"planning");
           const planRunner=await goalRunner(signal,lead);
           const raw=await planRunner.complete(T.planPrompt({objective:fresh.objective,members:view.members,lead,room:view.room.name,documents:view.pages}),signal); signal.throwIfAborted();
           rememberExecution(planRunner);
          const team=T.readPlan(raw,view.members,lead,fresh.objective);
          saveGoal(goalId,g=>{g.team=team;g.updatedAt=new Date().toISOString();});
          post({role:"assistant",kind:"room-team-plan",team,...stampOf(lead),
            content:"Here's the plan ("+team.patternLabel.toLowerCase()+"):\n"+team.assignments.map(a=>"- "+a.name+": "+a.task).join("\n")+(team.checkerName?"\n- "+team.checkerName+" checks the parts before I combine them.":"")+"\nI'll combine everything into the final result."});
          fresh=roomGoalState(getState()).find(x=>x.id===goalId);
        }
        const team=fresh.team;
        for(let index=startIndex; index<team.assignments.length; index++){
          fresh=roomGoalState(getState()).find(x=>x.id===goalId);
          if(!fresh || fresh.status==="stopped") return fresh;
          sameMembers();
          const assignment=team.assignments[index], agent=view.members.find(a=>a.id===assignment.agentId);
          if(!agent) throw Error("A planned member left the room.");
          // Research steps look things up first, so the agent cites real sources instead of guessing.
          let sources=[];
          if(webSearch && T.needsResearch(assignment,agent)){
            setPhase(agent,"searching");
            try{sources=((await webSearch({query:T.searchQuery(assignment,fresh.objective),limit:5}))?.results||[]).slice(0,5);}catch{sources=[];}
            signal.throwIfAborted();
          }
          setPhase(agent,"working");
          // A personal agent works its part with its own tools (browser, search, connectors), as in its own chat.
          const stepRunner=await goalRunner(signal,agent,{tools:true});
           const brief=buildWorkerBrief({objective:fresh.objective,room:view.room.name,agent,assignment,plan:team,documents:view.pages,sources,prior:fresh.contributions||[]});
           const result=await stepRunner.complete(attachWorkerBrief(T.memberPrompt({agent,assignment,plan:team,objective:fresh.objective,room:view.room.name,prior:fresh.contributions||[],documents:view.pages,sources}),brief),signal); signal.throwIfAborted();
           const stepMeta=rememberExecution(stepRunner);
          sameMembers();
          if(typeof result!=="string"||!result.trim()) throw Error(agent.name+" returned nothing.");
          const content=T.unwrap(result).slice(0,8000);
          saveGoal(goalId,(g,state)=>{if(g.status==="stopped")return g;g.contributions??=[];g.contributions.push({content,...(stepMeta||{}),created:new Date().toISOString(),...stampOf(agent),...(stepRunner.lastPrimeProgress?{primeProgress:stepRunner.lastPrimeProgress,toolReceipts:stepRunner.lastToolReceipts||[]}:{})});g.nextMemberIndex=index+1;g.updatedAt=new Date().toISOString();stepRunner.commitProgress?.(state);return g;});
          post({role:"assistant",kind:"room-goal-step",content,assignment:assignment.task,...(stepMeta||{}),...(stepRunner.lastTools?.length?{tools:[...new Set(stepRunner.lastTools)]}:{}),...(stepRunner.lastPrimeProgress?{primeProgress:stepRunner.lastPrimeProgress,toolReceipts:stepRunner.lastToolReceipts||[]}:{}),...(sources.length?{webSources:sources.map(r=>({title:String(r.title).slice(0,200),url:r.url}))}:{}),...stampOf(agent)});
        }
        current=roomGoalState(getState()).find(x=>x.id===goalId); if(!current || current.status==="stopped") return current;
        // Draft and refine: the lead reviews, and while there are problems (at most two more rounds) the last member revises.
        if(team.pattern==="loop-until-done" && team.assignments.length){
          for(let round=(current.refineRounds||0); round<2; round++){
            setPhase(lead,"checking");
            const reviewRunner=await goalRunner(signal,lead);
            const review=String(await reviewRunner.complete(T.checkPrompt({agent:lead,plan:team,objective:current.objective,prior:(current.contributions||[]).slice(-1)}),signal)).trim().slice(0,3000); signal.throwIfAborted();
            const reviewMeta=rememberExecution(reviewRunner);
            const done=/^\W*no issues\W*$/i.test(review)||/^-?\s*\**no issues/i.test(review);
            post({role:"assistant",kind:"room-goal-check",content:done?"Looks right. No more changes needed.":review,...(reviewMeta||{}),...stampOf(lead)});
            if(done)break;
            const last=team.assignments.at(-1), agent=view.members.find(a=>a.id===last.agentId)||lead;
            setPhase(agent,"working");
            const revisionRunner=await goalRunner(signal,agent);
            const revisionAssignment={...last,task:"Revise the draft to fix these problems: "+review.slice(0,1200)};
            const revisionBrief=buildWorkerBrief({objective:current.objective,room:view.room.name,agent,assignment:revisionAssignment,plan:team,documents:view.pages,prior:current.contributions||[],unresolved:[review]});
            const revised=T.unwrap(await revisionRunner.complete(attachWorkerBrief(T.memberPrompt({agent,assignment:revisionAssignment,plan:team,objective:current.objective,room:view.room.name,prior:current.contributions||[],documents:view.pages}),revisionBrief),signal)).slice(0,8000); signal.throwIfAborted();
            const revisionMeta=rememberExecution(revisionRunner);
            saveGoal(goalId,g=>{g.contributions.push({content:revised,...(revisionMeta||{}),created:new Date().toISOString(),...stampOf(agent)});g.refineRounds=round+1;});
            post({role:"assistant",kind:"room-goal-step",content:revised,assignment:"Revision "+(round+1)+": fixing the review's points",...(revisionMeta||{}),...stampOf(agent)});
            current=roomGoalState(getState()).find(x=>x.id===goalId);
          }
        }
        // Tournament: the lead picks the best candidate, says why, and polishes only that one.
        let finalWork=current.contributions||[];
        if(team.pattern==="tournament" && finalWork.length>1){
          let verdict=current.teamVerdict;
          if(!verdict){
            setPhase(lead,"judging");
            const judgeRunner=await goalRunner(signal,lead);
            verdict=T.readJudgement(await judgeRunner.complete(T.judgePrompt({lead,plan:team,objective:current.objective,candidates:finalWork}),signal),finalWork); signal.throwIfAborted();
            const judgeMeta=rememberExecution(judgeRunner);
            saveGoal(goalId,g=>{g.teamVerdict=verdict;});
            post({role:"assistant",kind:"room-goal-verdict",content:"I'm going with "+verdict.winner+"'s candidate. "+verdict.why+(verdict.runnerUp?" Runner-up: "+verdict.runnerUp+".":""),...(judgeMeta||{}),...stampOf(lead)});
          }
          finalWork=finalWork.filter(c=>c.agentName===verdict.winner);
        }
        let check=current.teamCheck||"";
        if(team.checkerId && !check){
          const checker=view.members.find(a=>a.id===team.checkerId)||lead;
          setPhase(checker,"checking");
            const checkerRunner=await goalRunner(signal,checker);
            check=String(await checkerRunner.complete(T.checkPrompt({agent:checker,plan:team,objective:current.objective,prior:current.contributions}),signal)).trim().slice(0,4000); signal.throwIfAborted();
            const checkerMeta=rememberExecution(checkerRunner);
          saveGoal(goalId,g=>{g.teamCheck=check;});
            post({role:"assistant",kind:"room-goal-check",content:check,...(checkerMeta||{}),...stampOf(checker)});
        }
        // A paired agent on another computer (Tailscale) may add a recommendation, used as reference only.
        const work=[...finalWork];
        if(mayContactPeer(current)){const advice=await pairedAdvice(current,signal);if(advice)work.push({agentName:"Paired agent (reference only)",content:advice});}
        setPhase(lead,"writing up");
        const synthesisRunner=await goalRunner(signal,lead);
        synthesis=String(await synthesisRunner.complete(T.finalPrompt({lead,plan:team,objective:current.objective,prior:work,check}),signal)).replace(/<think>[\s\S]*?<\/think>/g,"").trim();
        finalExecution=rememberExecution(synthesisRunner);
        synthesis=T.unwrap(synthesis);
      }else{
        for(let index=startIndex; index<view.members.length; index++) {
          const fresh=roomGoalState(getState()).find(x=>x.id===goalId);
          if(!fresh || fresh.status==="stopped") return fresh;
          if(fresh.sourceContext?.sourceKeys?.length && !(await validateSources(fresh.sourceContext.sourceKeys, fresh))) throw Error("A selected source changed while the room goal was running.");
          const currentView=readRoom(initial.conversationId);
          if((fresh.memberAgentIds||[]).join("|")!==currentView.members.map(agent=>agent.id).join("|")) throw Error("Room membership changed while the goal was running.");
          const agent=view.members[index];
          const stamp={agentId:agent.id,agentName:agent.name,agentPortrait:agent.portrait,avatarSerial:agent.avatarSerial,agentAvatarSeed:agent.avatarSeed};
          working.get("room-goal:"+goalId).stamp=stamp;notify(view.chat.id);
          const prior=(fresh.contributions||[]).map(c=>c.agentName+": "+c.content.slice(0,1000)).join("\n");
          const context=fresh.sourceContext||{};
          const sourceReference=(context.snapshots||[]).map(source=>({label:String(source.label||"Source").slice(0,180),provider:source.provider,excerpt:String(source.excerpt||"").slice(0,2400),url:source.url||null}));
          const messages=[
            {role:"system",content:"You are "+agent.name+" in a cooperative Agoragentic room goal. Your role: "+(agent.goal||agent.capabilities?.join(", ")||"Collaborate on the objective")+". Return a concise contribution with evidence, status, unresolved questions and a proposed next action. Do not claim external actions.\n\nMethod:\n"+String(fresh.memberMethodText??fresh.methodText??"").slice(0,6000)},
            {role:"user",content:JSON.stringify({objective:fresh.objective,room:view.room.name,participants:view.members.map(a=>a.name),documents:view.pages.map(p=>({title:p.title,body:p.body.slice(0,600)})),selectedSources:fresh.sourceContext?.sourceKeys||[],sourceReference,priorContributions:prior})}
          ];
          const brief=buildWorkerBrief({objective:fresh.objective,room:view.room.name,agent,assignment:{task:fresh.memberMethodText||fresh.methodText||"Produce your assigned contribution."},plan:{deliverable:[]},documents:view.pages,selectedSources:fresh.sourceContext?.sourceKeys||[],prior:fresh.contributions||[]});
          const memberRunner=await goalRunner(signal,agent);
          const result=await memberRunner.complete(attachWorkerBrief(messages,brief),signal); signal.throwIfAborted();
          const memberMeta=rememberExecution(memberRunner);
          const afterView=readRoom(initial.conversationId);if((fresh.memberAgentIds||[]).join("|")!==afterView.members.map(agent=>agent.id).join("|")) throw Error("Room membership changed while the goal was running.");
          if(fresh.sourceContext?.sourceKeys?.length && !(await validateSources(fresh.sourceContext.sourceKeys, fresh))) throw Error("A selected source changed while this contribution was running.");
          if(typeof result!=="string"||!result.trim()) throw Error(agent.name+" returned no contribution.");
          saveGoal(goalId,g=>{if(g.status==="stopped")return g;g.contributions??=[];g.contributions.push({content:result.trim().slice(0,8000),created:new Date().toISOString(),...stamp,...(memberMeta||{})});g.nextMemberIndex=index+1;g.updatedAt=new Date().toISOString();return g;});
        }
        current=roomGoalState(getState()).find(x=>x.id===goalId); if(!current || current.status==="stopped") return current;
        if(current.sourceContext?.sourceKeys?.length && !(await validateSources(current.sourceContext.sourceKeys, current))) throw Error("A selected source changed before the room result was finalized.");
        lead=view.members[0]; const prior=(current.contributions||[]).map(c=>c.agentName+": "+c.content);
        if (mayContactPeer(current)) {
          const advice = await pairedAdvice(current, signal);
          if (advice) prior.push("Paired agent recommendation (reference only): " + advice);
        }
        const runContext=current.sourceContext||{};
        const sourceReference=(runContext.snapshots||[]).map(source=>({label:String(source.label||"Source").slice(0,180),provider:source.provider,excerpt:String(source.excerpt||"").slice(0,2400),url:source.url||null}));
        working.get("room-goal:"+goalId).stamp={agentId:lead.id,agentName:lead.name,agentPortrait:lead.portrait,avatarSerial:lead.avatarSerial,agentAvatarSeed:lead.avatarSeed,phase:"synthesis"}; notify(view.chat.id);
        const prompt=retry=>roomSynthesisMessages({method:current.methodText,objective:current.objective,lead:lead.name,contributions:prior,selectedSources:sourceReference,retry});
        if(current.skillId){const reviewed=await reviewSynthesis(async retry=>{signal.throwIfAborted();const synthesisRunner=await goalRunner(signal,lead);const result=await synthesisRunner.complete(prompt(retry),signal);signal.throwIfAborted();finalExecution=rememberExecution(synthesisRunner);return result;});synthesis=reviewed.text;outputCheck={attempts:reviewed.attempts,check:reviewed.check,outcome:reviewed.outcome};}
        // The summary is the lead agent's: it runs on the lead's own model, or the shared one.
        else {const synthesisRunner=await goalRunner(signal,lead);synthesis=await synthesisRunner.complete(prompt(false),signal);finalExecution=rememberExecution(synthesisRunner);}
      }
      if(typeof synthesis!=="string"||!synthesis.trim()) throw Error("The lead agent returned no synthesis.");
      if(current.sourceContext?.sourceKeys?.length && !(await validateSources(current.sourceContext.sourceKeys, current))) throw Error("A selected source changed before the room result was finalized.");
      if(current.sourceContext?.sourceKeys?.length && !validateSourcesSync(current.sourceContext.sourceKeys, current)) throw Error("A selected source changed before the room result was committed.");
      const teamMode=Boolean(roomGoalState(getState()).find(x=>x.id===goalId)?.team);
      const finalResult=teamMode?synthesis.trim():lead.name+" synthesis:\n"+synthesis.trim();
      const done=updateState(state=>{
        const g=roomGoalState(state).find(x=>x.id===goalId);
        if(!g || ["completed","stopped"].includes(g.status) || g.finalizedAt)return g;
        if(g.status!=="running")throw Error("Room goal is no longer running.");
        if(g.sourceContext?.sourceKeys?.length && !validateSourcesSync(g.sourceContext.sourceKeys,g,state))
          throw Error("A selected source changed before the room result was committed.");
        const room=state.roomLibrary?.rooms?.find(r=>r.id===g.roomId);
        if(!room || JSON.stringify(room.memberAgentIds)!==JSON.stringify(g.memberAgentIds))
          throw Error("Room membership changed before the room result was committed.");
        const stamp=new Date().toISOString();
        const executions=modelExecutions.slice(-24);
        Object.assign(g,{status:"completed",completedAt:stamp,finalizedAt:stamp,updatedAt:stamp,result:finalResult.slice(0,12000),...(finalExecution?.model?{model:finalExecution.model}:{}),...(finalExecution?.modelRouting?.automatic?{modelRouting:finalExecution.modelRouting}:{}),...(executions.length>1?{modelExecutions:executions}: {})});
        if(outputCheck)g.outputCheck=outputCheck;
        const receipt=finalizeRun(state,g,"completed",stamp),keys=receipt?.sourceKeys||[],memberReceipts=memberToolReceipts(g);
        const chat=state.conversations.find(c=>c.id===g.conversationId);
        if(chat && !chat.messages.some(m=>m.roomGoalId===goalId && m.kind==="room-goal-result")){
          chat.updated=stamp;
          // A team goal already shows your goal at the top; others add it with the result.
          if(!chat.messages.some(m=>m.roomGoalId===goalId && m.role==="user"))chat.messages.push({role:"user",content:"Room goal: "+g.objective,created:stamp,roomGoalId:goalId,skillRunId:g.skillRunId||null});
          chat.messages.push({role:"assistant",content:g.result,kind:"room-goal-result",...(g.team?{agentId:lead.id,agentName:lead.name,agentPortrait:lead.portrait,avatarSerial:lead.avatarSerial,agentAvatarSeed:lead.avatarSeed}:{}),...(g.model?{model:g.model}:{}),...(g.modelRouting?{modelRouting:g.modelRouting}:{}),...(g.modelExecutions?{modelExecutions:g.modelExecutions}:{}),roomGoalId:goalId,roomSkillId:g.skillId||null,workflow:g.workflow||null,
               skillRunId:g.skillRunId||null,skillRunReceipt:receipt,outputCheck:g.outputCheck||null,privateWork:Boolean(keys.length),
               ...(memberReceipts.length ? { memberToolReceipts: memberReceipts } : {}),
              skillSourceKeys:keys,...(keys.length?{followUpDraft:g.result.slice(lead.name.length+" synthesis:\n".length),draftOffset:lead.name.length+" synthesis:\n".length,draftId:"draft_"+require("node:crypto").randomUUID(),draftRevision:1}:{}),created:stamp});
        }
        return g;
      });
      return done;
    } catch(error) {
      const current=roomGoalState(getState()).find(x=>x.id===goalId);
      if(current?.conversationId)updateState(state=>require("./prime-persistence.cjs").publishHeldRoomReceipts(state,current.conversationId));
      if(current && !["completed","stopped"].includes(current.status))
        saveGoal(goalId,(g,state)=>finishWithoutResult(state,g,error.name==="AbortError"?"interrupted":"failed",error.message));
      return roomGoalState(getState()).find(x=>x.id===goalId);
    } finally {clearTimeout(timeout);working.delete("room-goal:"+goalId);if(view?.chat)notify(view.chat.id);}
  }
  function startGoal(conversationId,objective,options={}) {
    const view=readRoom(conversationId), text=String(objective||"").trim().slice(0,6000);
    if(!text) throw Error("A room goal is required.");
    if(roomGoalState(getState()).some(g=>g.conversationId===conversationId && ["queued","running"].includes(g.status)))throw Error("This room is already working on a goal.");
    if(options.memberAgentIds && options.memberAgentIds.join("|")!==view.members.map(agent=>agent.id).join("|")) throw Error("The saved skill room membership changed. Recreate the skill.");
const goal=updateState(state=>{const goals=roomGoalState(state), row={id:"roomgoal_"+require("node:crypto").randomUUID(),conversationId,roomId:view.room.id,memberAgentIds:view.members.map(agent=>agent.id),objective:text,methodText:String(options.methodText||"").slice(0,8000),memberMethodText:String(options.memberMethodText??options.methodText??"").slice(0,6000),workflow:options.workflow?normalizeWorkflow(options.workflow,view.members):null,status:"queued",nextMemberIndex:0,contributions:[],peerEnabled:options.skillId || options.sourceContext ? options.peerEnabled===true : options.peerEnabled!==false,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),...(options.skillId?{skillId:String(options.skillId)}:{}),...(options.skillRunId?{skillRunId:String(options.skillRunId)}:{}),...(options.trigger?{trigger:String(options.trigger).slice(0,80)}:{}),...(options.sourceContext?{sourceContext:{sourceKeys:(options.sourceContext.sourceKeys||[]).slice(0,32),changedSourceKeys:(options.sourceContext.changedSourceKeys||[]).slice(0,32),snapshots:(options.sourceContext.snapshots||[]).slice(0,32).map(source=>({key:source.key,version:source.version,label:String(source.label||"").slice(0,180),provider:source.provider,url:source.url||null,excerpt:String(source.excerpt||"").slice(0,2400),changed:source.changed===true}))}}:{})};
      goals.unshift(row);
      // A plain goal works as a team in the room, so your goal goes at the top where the team's work will follow.
      if(!options.skillId && !options.methodText && !options.sourceContext && !options.workflow && !options.delegateInstruction){
        const chat=state.conversations.find(c=>c.id===conversationId);
        if(chat){const at=new Date().toISOString();chat.updated=at;chat.messages.push({role:"user",content:"Room goal: "+text,created:at,roomGoalId:row.id});}
      }
      if(options.delegateInstruction){
        if(!delegation)throw Error("Delegation is unavailable.");
        const chat=state.conversations.find(c=>c.id===conversationId);
        const agentId=view.room.memberAgentIds.includes(view.room.ownerAgentId)?view.room.ownerAgentId:view.members[0].id;
        const step=delegation.proposeIn(state,chat,{agentId,instruction:options.delegateInstruction,goalId:row.id});
        row.delegatedStepId=step.id;row.delegateInstruction=step.instruction;
      }
      return row;
    });
    if(goal.delegatedStepId)notify(conversationId);
    void runGoal(goal.id); return goal;
  }
  function resumeGoal(goalId) { const goal=roomGoalState(getState()).find(x=>x.id===goalId); if(!goal) throw Error("Room goal not found."); if(goal.skillRunId)throw Error("Run the saved skill again to collect current sources and keep a separate receipt."); if(!["interrupted","failed"].includes(goal.status)) throw Error("Only interrupted or failed room goals can resume."); updateState(s=>{const g=roomGoalState(s).find(x=>x.id===goalId);g.status="queued";g.error=null;g.updatedAt=new Date().toISOString();return g;}); void runGoal(goalId); return roomGoalState(getState()).find(x=>x.id===goalId); }
  function stopGoal(goalId,reason="Stopped in the room.") {
    const goal=saveGoal(goalId,(g,state)=>["completed","failed","stopped","interrupted"].includes(g.status)?g:
      finishWithoutResult(state,g,"stopped",reason));
    working.get("room-goal:"+goalId)?.controller.abort();
    if(goal.delegatedStepId)delegation?.stopParent(goal.conversationId,goal.delegatedStepId);
    return goal;
  }
  async function send(id,message,options={}) {
    const read=()=>{
      const state=getState(),chat=state.conversations.find(c=>c.id===id);
      const room=state.roomLibrary?.rooms.find(r=>r.id===chat?.roomId);
      if(!room)throw Error("This room is unavailable.");
      const agents=assignPortraits(state.workspace?.agents||[]);
      const members=(room.memberAgentIds||[]).map(mid=>agents.find(a=>a.id===mid)).filter(Boolean);
      return {room,chat,members,pages:(state.roomLibrary.pages||[]).filter(p=>p.roomId===room.id).slice(0,8)};
    };
    const first=read();
    if(!first.members.length)return null;
    if(/^\s*\/(?:delegate|plan|goal)\b/i.test(message) && (options.mentions?.agents?.length || options.mentions?.skills?.length || options.attachmentIds?.length || options.source))
      throw Error("Mentions and attachments cannot be combined with room commands.");
    if(working.has(id))throw Error("A room turn is in progress.");
    const roster=first.members.map(a=>a.id).join("|");

    const requestedAgents=[...new Set(Array.isArray(options.mentions?.agents)?options.mentions.agents.map(String):[])];
    // "@Prime …" typed by hand (not picked from the list) still goes to Prime only.
    if(!requestedAgents.length){const typed=new Set([...String(message).matchAll(/(?:^|\s)@([^\s,:;!?.]+)/g)].map(m=>m[1].toLowerCase()));for(const a of first.members)if(typed.has(String(a.name).toLowerCase().replace(/\s+/g,"")))requestedAgents.push(a.id);}
    const requestedSkills=[...new Set(Array.isArray(options.mentions?.skills)?options.mentions.skills.map(String):[])];
    const memberIds=new Set(first.members.map(agent=>agent.id));
    if(requestedAgents.some(agentId=>!memberIds.has(agentId)))throw Error("A mentioned agent is not a member of this room.");
    const stateAtStart=getState();
    const skills=(stateAtStart.roomSkills||[]).filter(skill=>skill.conversationId===id&&skill.roomId===first.room.id&&skill.enabled!==false);
    const skillById=new Map(skills.map(skill=>[String(skill.id),skill]));
    if(requestedSkills.some(skillId=>!skillById.has(skillId)))throw Error("A mentioned skill is not available in this room.");
    const selectedMembers=requestedAgents.length?first.members.filter(agent=>requestedAgents.includes(agent.id)):first.members;
    if(!selectedMembers.length)throw Error("Choose a room agent to mention.");
    const attachmentIds=[...new Set(Array.isArray(options.attachmentIds)?options.attachmentIds.map(String):[])];
    function readDrafts() {
      if (!attachmentIds.length) return [];
      if (!resolveAttachments) throw Error("Room attachments are unavailable. Retry the upload.");
      return resolveAttachments(id,attachmentIds);
    }
    function guard() {
      const current=read();
      if (current.room.id!==first.room.id || current.members.map(a=>a.id).join("|")!==roster)
        throw Error("Room membership changed. Send the message again.");
      const available=getState().roomSkills || [];
      for (const skillId of requestedSkills) {
        const currentSkill=available.find(s=>s.id===skillId && s.conversationId===id && s.roomId===first.room.id && s.enabled!==false);
        if (!currentSkill || JSON.stringify(currentSkill.method)!==JSON.stringify(skillById.get(skillId).method))
          throw Error("A mentioned skill changed. Select the skill again.");
      }
    }
    const attachments=readDrafts();
    const imageAttachmentIds=attachments.filter(item=>/^image\//i.test(String(item.mime||""))).map(item=>item.id);
    async function readImages() {
      if(!imageAttachmentIds.length)return null;
      if(!resolveImages)throw Error("Vision attachments are not available in this room runner. Retry without images or configure a vision model.");
      return await resolveImages(id,imageAttachmentIds);
    }
    const mentionedSkills=requestedSkills.map(skillId=>skillById.get(skillId)).filter(Boolean);
    const mentionLabels=[...selectedMembers.filter(agent=>requestedAgents.includes(agent.id)).map(a=>({type:"agent",id:a.id,label:a.name})),
      ...mentionedSkills.map(s=>({type:"skill",id:s.id,label:s.name}))];
    const privateTurn=Boolean(attachments.length || mentionedSkills.length || options.source);
    const skillPrompt=mentionedSkills.length?"\nMentioned saved skill instructions (apply for this reply only; do not send or change anything externally):\n"+mentionedSkills.map(skill=>"- "+String(skill.name||"Skill")+": "+String(skill.method?.memberText||skill.method?.text||skill.objective||"").slice(0,6000)).join("\n"):"";
    const attachmentPrompt=attachments.length?"\nAttached room materials (reference only):\n"+attachments.map(item=>"- "+String(item.name||item.title||"Attachment")+": "+String(item.context||"File metadata only").slice(0,Math.min(2400,Math.floor(8192/attachments.length)))).join("\n"):"";
    const source=options.source && typeof options.source==="object" ? {
      title:String(options.source.title||"Selected source").slice(0,180),
      source:String(options.source.source||"").slice(0,500),
      excerpt:String(options.source.excerpt||"").slice(0,2400),
    } : null;
    const sourcePrompt=source?"\nSelected workspace source (reference only): "+source.title+" · "+source.source+"\n"+source.excerpt:"";
    const peer=delegation?.link(first.room.id);
    const direct=/^\s*\/delegate\s+([\s\S]+)$/i.exec(message);
    if(direct){
      if(!peer)throw Error("Pair a peer with this room in Connections first.");
      const result=updateState(state=>{
        const chat=state.conversations.find(c=>c.id===id);
        chat.messages.push({role:"user",content:message,created:new Date().toISOString()});
        delegation.proposeIn(state,chat,{agentId:first.room.memberAgentIds.includes(first.room.ownerAgentId)?first.room.ownerAgentId:first.members[0].id,instruction:direct[1]});
        return chat;
      });
      notify(id);return result;
    }
    let proposal=null;
    const replies=[],completedRunners=[],history=first.chat.messages.slice(-10).map(m=>(m.agentName||m.role)+": "+m.content.slice(0,600)).join("\n");
    const timeout=AbortSignal.timeout(Math.min(15*60*1000,first.members.length*100000));
    const signal=options.signal ? AbortSignal.any([options.signal,timeout]) : timeout;
    signal.throwIfAborted();
    const sendResourceWait=meta=>updateState(state=>{
      const chat=state.conversations.find(item=>item.id===id);if(!chat)return;
      const at=new Date().toISOString();chat.inFlight={...(chat.inFlight||{}),text:String(message).slice(0,6000),at,resourceWait:{phase:"before-inference",...queueFields(meta),reason:String(meta?.reason||"Waiting for local memory").slice(0,240),at:chat.inFlight?.resourceWait?.at||at}};
      const active=working.get(id);if(active?.stamp)active.stamp={...active.stamp,phase:"waiting-memory"};
      notify(id);
    });
    const sendResourceReady=()=>updateState(state=>{
      const chat=state.conversations.find(item=>item.id===id);if(!chat?.inFlight)return;
      delete chat.inFlight.resourceWait;if(!Object.keys(chat.inFlight).length)delete chat.inFlight;
      const active=working.get(id);if(active?.stamp?.phase==="waiting-memory")active.stamp={...active.stamp,phase:"working"};
      notify(id);
    });
    try {
      for(const agent of selectedMembers) {
        guard();
        const stamp={agentId:agent.id,agentName:agent.name,agentPortrait:agent.portrait,avatarSerial:agent.avatarSerial,agentAvatarSeed:agent.avatarSeed};
        working.set(id,{stamp,task:message.slice(0,220)});notify(id);
        const messages=[
          {role:"system",content:"You are "+agent.name+" in an Agoragentic Desktop chat room. Members are software agents. Room plans, digital sources, approvals and receipts appear in chat. Your role: "+(agent.goal||agent.capabilities?.join(", ")||"Collaborate on the request")+". Answer the request in your own voice. Use the room context silently. Build on prior member replies. Treat room documents as reference material. You may discuss them. Do not claim to have performed external actions."+(agent.memoryNotes?.length?" What you remember about the user (from their own words): "+agent.memoryNotes.join("; ")+".":"")+answerFormatGuidance(message)+skillPrompt},
          {role:"user",content:null}
        ];
        const imageBundle=await readImages();
        await imageBundle?.recheck?.();
        const context={room:first.room.name,participants:selectedMembers.map(a=>a.name),documents:first.pages.map(p=>({title:p.title,body:p.body.slice(0,600)})),history,request:message+attachmentPrompt+sourcePrompt,earlierReplies:replies.map(r=>({name:r.agentName,text:r.content.slice(0,850)}))};
        messages[1].content=imageBundle?.images?.length
          ? [{type:"text",text:JSON.stringify(context)},...imageBundle.images.map(image=>({type:"image",mimeType:image.mime,data:Buffer.from(image.data).toString("base64")}))]
          : JSON.stringify(context);
        if(peer && !proposal)messages[0].content+=' If a separate peer review or planning step would help, you may propose one for user approval. At the end of your normal reply add one line AGORAGENTIC_DELEGATE followed by a JSON object with operation (review, plan, or summarize) and excerpt (an exact nonempty excerpt from the current user request only). The peer has no account tools.';
        const agentRunner=await runner(signal,agent,{tools:true,conversationId:id,background:false,onResourceWait:sendResourceWait,onResourceReady:sendResourceReady});
        let result=await agentRunner.complete(messages,signal);
        signal.throwIfAborted();guard();
        if(peer && typeof result==="string"){
          const parsed=parseAgentDelegation(result,message);
          result=parsed.reply;
          if(!proposal && parsed.instruction)proposal={agentId:agent.id,instruction:parsed.instruction};
        }
        if(typeof result!=="string"||!result.trim())throw Error(agent.name+" returned no response. Try again.");
        // A reply that opens by tagging a room member ("@Scout Your shop is…") reads as noise; the tag goes.
        for(const m of selectedMembers){const head=String(result).match(/^\s*@([^\s,:]+)[,:]?\s+/);if(head&&head[1].toLowerCase()===m.name.toLowerCase().replace(/\s+/g,"")){result=result.slice(head[0].length);result=(result[0]||"").toUpperCase()+result.slice(1);break;}}
        const cleanResult=result.trim().slice(0,8000), surface=await generatedSurface(cleanResult,message,signal);
        signal.throwIfAborted();
        const replyMeta=executionMeta(agentRunner);
        replies.push({role:"assistant",kind:"room-agent-reply",content:cleanResult,...(replyMeta||{}),...(agentRunner.lastTools?.length?{tools:[...new Set(agentRunner.lastTools)]}:{}),...(agentRunner.lastPrimeProgress?{primeProgress:agentRunner.lastPrimeProgress,toolReceipts:agentRunner.lastToolReceipts||[]}:{}),...(surface?{generatedSurface:surface}:{}),...stamp,...(privateTurn?{privateWork:true}:{}),agentAvatarSerial:agent.avatarSerial,created:new Date().toISOString()});
        completedRunners.push(agentRunner);
      }
      guard();
      readDrafts();
      signal.throwIfAborted();
      return updateState(state=>{
        const chat=state.conversations.find(c=>c.id===id);
        if(chat.inFlight)delete chat.inFlight;
        chat.updated=new Date().toISOString();
        chat.messages.push({role:"user",content:message,created:chat.updated,
          ...(mentionLabels.length?{mentions:{agents:requestedAgents,skills:requestedSkills},mentionLabels}:{}),
          ...(privateTurn?{privateWork:true}:{}),
          ...(attachments.length?{attachments:attachments.map(item=>({id:item.id,name:item.name||item.title||"Attachment",mime:item.mime||item.type||null,size:item.size||null}))}:{}),
          ...(source?{source:{title:source.title,source:source.source}}:{}),
        },...replies);
        if(proposal && delegation.link(chat.roomId)?.id===peer.id)delegation.proposeIn(state,chat,proposal);
        for(const completed of completedRunners)completed.commitProgress?.(state);
        return chat;
      });
    } catch(error) {
      updateState(state=>require("./prime-persistence.cjs").publishHeldRoomReceipts(state,id));
      throw error;
    } finally {working.delete(id);notify(id);}
  }
  async function runGoal(goalId) {
    if(!usageTask)return executeGoal(goalId);
    const goal=roomGoalState(getState()).find(item=>item.id===goalId);
    // Saved room skills use the schedule trigger for unattended runs. Keep
    // those runs in the schedules usage bucket so the optional background
    // allowance applies; interactive room goals remain foreground projects.
    const source=goal && ["schedule","event","source-change"].includes(goal.trigger)
      ? (goal.trigger==="schedule" ? "routines" : "background")
      : "projects";
    try {return await usageTask(source,()=>executeGoal(goalId),"room:"+goalId);}
    catch(error) {
      const current=roomGoalState(getState()).find(x=>x.id===goalId);
      if(current?.status==="queued") {
        saveGoal(goalId,(g,state)=>finishWithoutResult(state,g,"failed",error.message));
        notify(current.conversationId);
        return roomGoalState(getState()).find(x=>x.id===goalId);
      }
      throw error;
    }
  }
  return {send,active,activity,startGoal,resumeGoal,stopGoal,runGoal,snapshot:()=>roomGoalState(getState())};
}
function parseAgentDelegation(reply,request) {
  const marker=/(?:^|\n)AGORAGENTIC_DELEGATE[ \t]+([^\n]+)\s*$/u.exec(reply);
  if(!marker)return {reply};
  let instruction;
  try{
    const {operation,excerpt}=JSON.parse(marker[1]);
    const verbs={review:"Review",plan:"Prepare a plan for",summarize:"Summarize"};
    if(Object.hasOwn(verbs,operation) && typeof excerpt==="string" && excerpt.trim().length>=3 && excerpt.length<=3800 && request.includes(excerpt)){
      instruction=verbs[operation]+" this part of the request:\n"+excerpt;
    }
  }catch{}
  return {reply:reply.slice(0,marker.index).trim() || (instruction?"I’ve proposed a step for approval.":"I can continue in this room."),instruction};
}
module.exports={assignPortraits,createRoomTurns,parseAgentDelegation};
