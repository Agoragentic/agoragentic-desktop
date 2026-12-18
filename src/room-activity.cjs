"use strict";

const workStates = {
  pending:"Up next", proposed:"Needs approval", "awaiting-approval":"Needs approval",
  approved:"Queued", submitting:"Submitting", queued:"Queued", running:"Working",
  sending:"Sending", cancelling:"Stopping", stopping:"Stopping", interrupted:"Interrupted",
  stale:"Source changed", skipped:"Skipped", unconfirmed:"Delivery unconfirmed", completed:"Completed", declined:"Declined", cancelled:"Cancelled", failed:"Failed", stopped:"Stopped",
};
const { resourceWaitLabel } = require("./resource-wait-label.cjs");
const closed = new Set(["completed","failed","stopped","cancelled","declined","interrupted","stale","skipped","unconfirmed"]);
function roomActivity(state, conversationId, liveFor = () => []) {
  const chat = state.conversations.find(c => c.id === conversationId && c.roomId);
  const room = chat && state.roomLibrary?.rooms?.find(r => r.id === chat.roomId);
  if (!room) throw Error("Open a room conversation to view its activity.");
  const agents = new Map((state.workspace?.agents || []).map(a => [a.id,a]));
  const tasks=[], recent=[];
  function add(key, agentId, name, task, status, type, when, target) {
    const member=agents.get(agentId);
    const item={key, agentId, owner:name || member?.name || "Room", task:String(task||"").slice(0,220),
      status:workStates[status] || status, type, at:when || "", target:target || "",
      portrait:member?.portrait, avatarSerial:member?.avatarSerial, avatarSeed:member?.avatarSeed};
    (closed.has(status) ? recent : tasks).push(item);
  }
  const conversations=state.conversations.filter(c=>c.roomId===room.id);
  const goals=(state.roomGoals||[]).filter(g=>g.roomId===room.id);
  const peerGoals=new Set();
  for (const conversation of conversations) {
    const live=liveFor(conversation.id);
    for (const turn of live.filter(x=>x.kind==="chat")) {
      const wait = turn.resourceWait || conversation.inFlight?.resourceWait;
      add("turn-"+conversation.id,turn.agentId,turn.agentName,turn.task || turn.title || "Replying to the conversation",turn.waitingMemory ? resourceWaitLabel(wait?.reason, wait?.code) : "running","Message");
    }
    let lastRequest="";
    for (const m of conversation.messages) {
      if (m.role==="user") lastRequest=m.content;
      if (m.kind==="room-agent-reply") {
        add("reply-"+conversation.id+"-"+m.created+"-"+m.agentId,m.agentId,m.agentName,lastRequest,"completed","Message",m.created);
      }
      if (m.kind === "room-code-edit" && m.codeEdit) {
        const edit = m.codeEdit;
        const status = {drafting:"running", applying:"running", testing:"running", passed:"completed",
          uncertain:"unconfirmed", discarded:"declined"}[edit.status] || edit.status;
        add(edit.id, edit.agentId, edit.agentName, edit.objective, status, "Code edit", edit.updatedAt, edit.source);
      }
      if (m.kind==="room-plan" && m.plan) {
        const plan=m.plan;
        if (plan.status==="proposed") {
          add(plan.id,null,"Room planner",plan.objective,"proposed","Plan",plan.createdAt);
          continue;
        }
        for (const step of plan.steps || []) {
          if (closed.has(plan.status) && !closed.has(step.status)) continue;
          const destination=step.target==="blackbox" ? (plan.peer?.name || "Blackbox Prime") :
            step.target==="connector" ? step.action?.provider : "";
          add(step.id,step.agentId,step.agentName,step.instruction,step.status,"Plan step",plan.updatedAt || plan.createdAt,destination);
        }
      }
      if (m.kind==="delegated-step" && m.step) {
        const s=m.step;
        if (s.goalId && !closed.has(s.stage)) peerGoals.add(s.goalId);
        add(s.id,s.agentId,m.agentName,s.instruction,s.stage,"Delegated step",s.receipts?.at(-1)?.at || m.created,s.peerName);
      }
    }
    for (const goal of goals.filter(g=>g.conversationId===conversation.id)) {
      if (peerGoals.has(goal.id)) continue;
      const current=live.find(x=>x.goalId===goal.id);
      const next=goal.memberAgentIds?.[goal.nextMemberIndex||0];
      const owner=current?.agentId || (!closed.has(goal.status) && next) || room.ownerAgentId;
      add(goal.id,owner,current?.agentName,goal.objective,goal.resourceWait && !closed.has(goal.status) ? resourceWaitLabel(goal.resourceWait.reason, goal.resourceWait.code) : goal.status,goal.skillId?"Skill":"Room goal",goal.updatedAt || goal.createdAt);
    }
  }
  const chatIds=new Set(conversations.map(c=>c.id));
  for (const run of state.roomSkillRuns || []) {
    if (!chatIds.has(run.conversationId) || goals.some(g=>g.skillRunId===run.id)) continue;
    add(run.id,run.memberAgentIds?.[0],null,run.skillName || run.objective,run.status,"Skill",run.finishedAt || run.createdAt);
  }
  const rank = {"Working":0,"Sending":0,"Submitting":1,"Needs approval":2,"Queued":3,"Up next":4};
  tasks.sort((a,b)=>(rank[a.status]??5)-(rank[b.status]??5) || b.at.localeCompare(a.at));
  recent.sort((a,b)=>b.at.localeCompare(a.at));
  return {roomId:room.id,tasks,recent:recent.slice(0,5)};
}
module.exports={roomActivity};
