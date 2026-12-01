"use strict";
const {createHash}=require("node:crypto");

function createWorkInbox({getState,updateState}) {
  function items(state) {
    const out=[],goalChats=new Map();
    for(const c of state.conversations||[]){
      for(const m of c.messages||[])if(m.goalId)goalChats.set(m.goalId,c.id);
      for(const m of c.messages||[]){
        const edit = m.kind === "room-code-edit" && m.codeEdit;
        if (edit && ["awaiting-approval","uncertain","failed","interrupted","stale"].includes(edit.status))
          out.push({id:"code-edit/"+edit.id, title:edit.status==="awaiting-approval"?"Review code edit":"Code edit needs attention",
            detail:edit.source+" · "+edit.objective, at:Date.parse(edit.updatedAt)||0, conversationId:c.id, fingerprint:edit.revision});
        const t=m.kind==="project-note-task" && m.projectTask;
        if(t && ["awaiting-approval","uncertain","failed","interrupted","stale"].includes(t.status))out.push({
          id:"project-note/"+t.id,title:t.status==="awaiting-approval"?"Approve project note":"Project note needs attention",
          detail:t.objective,at:Date.parse(t.updatedAt)||0,conversationId:c.id,fingerprint:t.revision});
      }
      if(c.agentInbox || (!c.roomId && !c.githubRepo))continue;
      for(const r of c.actionReceipts||[]){
        if(r.status==="sending")continue;
        out.push({id:"receipt/"+r.id,title:r.status==="confirmed"?"Follow-up delivered":"Follow-up needs attention",
          detail:{gmail:"Gmail",github:"GitHub",notion:"Notion"}[r.provider],at:Date.parse(r.finished||r.approved)||0,
          conversationId:c.id,fingerprint:r.status});
      }
      const draft=c.messages.findLast(m=>m.privateWork && m.followUpDraft);
      if(draft && !(c.actionReceipts||[]).some(r=>r.draftId===draft.draftId && r.revision===draft.draftRevision && r.status==="confirmed"))out.push({id:"draft/"+c.id,title:"Follow-up ready",detail:c.roomId?c.title:c.githubRepo.repo.fullName,
        at:Date.parse(draft.created)||0,conversationId:c.id,fingerprint:draft.followUpDraft});
    }
    for(const g of state.primeGoals||[]){
      if(!["failed","interrupted","complete","blocked"].includes(g.status))continue;
      out.push({id:"goal/"+g.id,title:g.status==="complete"?"Goal result ready":"Goal needs attention",
        detail:g.goal,at:g.updatedAt||g.startedAt,goalId:g.id,conversationId:goalChats.get(g.id),fingerprint:g.status});
    }
    return out.map(({fingerprint,...item})=>({...item,version:createHash("sha256").update(JSON.stringify([item.id,item.at,fingerprint])).digest("hex")}))
      .filter(i=>state.workInboxReviewed?.[i.id]!==i.version).sort((a,b)=>b.at-a.at);
  }
  return function inbox(action,p={}) {
    if(action==="snapshot")return items(getState());
    if(action!=="review")throw Error("Unknown work inbox action.");
    return updateState(s=>{
      const current=items(s).find(i=>i.id===p.id);
      if(!current || current.version!==p.version)throw Error("This item changed. Reopen the inbox to review the latest result.");
      const keys=new Set([...(s.primeGoals||[]).map(g=>"goal/"+g.id),...(s.conversations||[]).flatMap(c=>["draft/"+c.id,...(c.actionReceipts||[]).map(r=>"receipt/"+r.id)])]);
      for(const c of s.conversations||[])for(const m of c.messages||[])if(m.kind==="project-note-task")keys.add("project-note/"+m.projectTask.id);
      for (const c of s.conversations || []) for (const m of c.messages || [])
        if (m.kind === "room-code-edit") keys.add("code-edit/" + m.codeEdit.id);
      s.workInboxReviewed=Object.fromEntries(Object.entries(s.workInboxReviewed||{}).filter(([id])=>keys.has(id)));
      s.workInboxReviewed[p.id]=current.version;
      return items(s);
    });
  };
}
module.exports={createWorkInbox};
