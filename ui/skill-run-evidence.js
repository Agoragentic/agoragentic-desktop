const node=(tag,text)=>{const element=document.createElement(tag);element.textContent=text;return element;};
export function appendSkillEvidence(article,app,conversationId,runId){
  const details=document.createElement("details");
  details.className="tool-receipts skill-run-evidence";
  details.append(node("summary","What this run used"));
  const content=document.createElement("div");details.append(content);article.append(details);
  details.addEventListener("toggle",async()=>{
    if(!details.open)return;
    try{
      const data=await app.roomSkills("evidence",{conversationId,runId});
      content.replaceChildren();
      const reasons={manual:"Run now",schedule:"Scheduled time","source-change":"Selected source changed",source:"Selected source changed"};
      content.append(node("p",data.skillName+" · "+(reasons[data.trigger]||data.trigger||"Room skill")+" · "+new Date(data.at).toLocaleString()));
      if(data.originalObjective)content.append(node("p","Saved goal · "+data.originalObjective));
      if(typeof data.method==="string" && data.method)content.append(node("p","Method v"+data.methodVersion+" · "+data.method));
      if(data.outputCheck)content.append(node("p",data.outputCheck.check+" · "+data.outputCheck.outcome));
      if(data.members.length)content.append(node("p","Participants · "+data.members.join(", ")));
      if(data.workflow){
        content.append(node("p","Lead · "+(data.leadName||data.workflow.leadId)),
          node("p","Workflow tools · "+data.workflow.tools.join(", ")),
          node("p","Workflow steps · "+data.workflow.steps.join(" → ")));
      }
      for(const source of data.sources){
        const row=node("p",[source.provider,source.label,source.changed?"changed in this run":""].filter(Boolean).join(" · "));
        if(source.version){const v=node("code",source.version.slice(0,12));v.title=source.version;row.append(document.createTextNode(" · "),v);}
        content.append(row);
      }
    }catch(error){content.textContent=error.message;}
  });
}
