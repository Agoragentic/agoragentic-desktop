"use strict";
const {sourceCatalog}=require("./room-skill-sources.cjs");
function skillRunEvidence(state,conversationId,runId){
  const chat=state.conversations.find(c=>c.id===conversationId && c.roomId);
  const run=state.roomSkillRuns?.find(r=>r.id===runId && r.conversationId===chat?.id);
  if(!chat || !run)throw Error("This run is unavailable in the room.");
  const goal=state.roomGoals?.find(g=>g.skillRunId===run.id && g.conversationId===chat.id);
  const skill=state.roomSkills?.find(s=>s.id===run.skillId && s.roomId===chat.roomId);
  if(!goal || !skill)throw Error("The saved skill or its run is unavailable.");
  const available=new Map(sourceCatalog(state).map(s=>[s.key,s]));
  const snapshots=goal.sourceContext?.snapshots || run.sourceContext || [];
  const sources=snapshots.map(s=>{
    const item=available.get(s.key);
    return item?{provider:item.provider,label:item.label,version:s.version,url:item.url,changed:run.changedSourceKeys?.includes(s.key)||false}:
      {label:"Selection removed",version:s.version};
  });
  return {skillName:run.skillName||skill.name,originalGoalId:run.sourceGoalId||skill.sourceGoalId,
    originalObjective:state.roomGoals?.find(g=>g.id===skill.sourceGoalId)?.objective||skill.objective,
    workflow:run.workflow || null,leadName:run.workflow && goal.contributions?.find(c=>c.agentId===run.workflow.leadId)?.agentName,
    method:run.methodText||goal.methodText||null,methodVersion:run.methodVersion||1,methodRevision:run.methodRevision,outputCheck:goal.outputCheck||run.outputCheck||null,trigger:typeof run.trigger==="string"?run.trigger:run.trigger?.kind,
    at:run.startedAt||run.createdAt,members:(goal.contributions||[]).map(c=>c.agentName),sources};
}
module.exports={skillRunEvidence};
