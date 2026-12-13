const node=(tag,text,className)=>{
  const element=document.createElement(tag);
  if(text!==undefined)element.textContent=String(text);
  if(className)element.className=className;
  return element;
};

function button(label,handler){
  const element=node("button",label,"btn");
  element.type="button";
  element.addEventListener("click",handler);
  return element;
}

function receiptIds(row){
  const receipts=row.providerReceipts||row.sourceReceipts||[];
  return receipts.map(item=>item.receiptId||item.id).filter(Boolean).join(", ");
}

function scoreTable(scores){
  const rows=scores?.cases||[];
  if(!rows.length)return null;
  const table=document.createElement("table");
  table.className="skill-learning-score-table";
  const head=document.createElement("thead"),header=document.createElement("tr");
  for(const label of ["Case","Provider","Old","New"]){
    const cell=node("th",label);cell.scope="col";header.append(cell);
  }
  head.append(header);table.append(head);
  const body=document.createElement("tbody");
  for(const [index,row] of rows.slice(0,24).entries()){
    const tr=document.createElement("tr");
    tr.title=row.id;
    for(const value of [(row.regressionOnly?"Protected":"Test")+" "+(index+1),row.provider||"room",row.baseline??"—",row.candidate??"—"])
      tr.append(node("td",value));
    body.append(tr);
  }
  table.append(body);return table;
}

function appendWorkflowDecision(parent,trial){
  if(!trial)return;
  const detail=node("details");detail.className="workflow-trial";
  detail.append(node("summary",trial.accepted?"Improved room workflow":"Kept current room workflow"));
  const names=trial.agents||{};
  for(const [title,plan] of [["Previous",trial.previous],["Challenger",trial.candidate]]){
    detail.append(node("strong",title),node("p","Agents · "+plan.agentIds.map(id=>names[id]||id).join(" → ")),
      node("p","Lead · "+(names[plan.leadId]||plan.leadId)),node("p","Tools · "+plan.tools.join(", ")),
      node("p","Steps · "+plan.steps.join(" → ")));
  }
  detail.append(node("p",trial.reason));
  const table=scoreTable(trial.scores);if(table)detail.append(table);
  parent.append(detail);
}

function renderHistory(container,history){
  container.replaceChildren();
  if(!history?.length){container.append(node("p","No replay decisions yet.","muted"));return;}
  for(const row of history){
    const item=node("article",undefined,"skill-learning-decision");
    const state=row.workflowTrial?(row.accepted?"updated skill":"kept current skill"):row.kind==="restore"?"restored":row.accepted?"kept improved method":"kept current method";
    item.append(node("strong",`Version ${row.version??"?"} · ${state}`));
    if(row.reason)item.append(node("p",row.reason,"muted"));
    appendWorkflowDecision(item,row.workflowTrial);
    if(row.scores){
      const table=scoreTable(row.scores);
      if(table)item.append(table);
      const gate=row.scores.gate;
      if(gate)item.append(node("p",gate.loopersGate?"Three-part Loopers check passed.":"Three-part Loopers check held the current method.","muted"));
    }
    if(row.candidateMethod && (row.methodAccepted??row.accepted))item.append(node("p",`Updated instructions · ${row.candidateMethod}`,"muted"));
    if(row.previousMethod && !row.accepted)item.append(node("p","Kept the current instructions.","muted"));
    const training=(row.trainingRunIds||[]).join(", ");
    const holdout=(row.holdoutRunIds||[]).join(", ");
    const receipts=receiptIds(row);
    if(training || holdout){
      const trace=document.createElement("details");trace.append(node("summary","Historical runs"));
      if(training)trace.append(node("p","Training · "+training,"muted"));
      if(holdout)trace.append(node("p","Held out · "+holdout,"muted"));
      item.append(trace);
    }
    if(receipts){
      const details=document.createElement("details");details.append(node("summary","Source receipt IDs"),node("p",receipts,"muted"));item.append(details);
    }
    container.append(item);
  }
}

export async function mountSkillLearning(card,{app,conversationId,skill,onChange=()=>{}}){
  const rpc=(action,input={})=>app.roomSkills(action,{...input,conversationId,id:skill.id});
  const detail=document.createElement("details");
  detail.className="skill-learning";
  const summary=document.createElement("summary");
  summary.textContent="Skill learning";
  detail.append(summary);
  const body=node("div",undefined,"skill-learning-body");
  const status=node("p",undefined,"status");
  const method=node("p",undefined,"muted");
  const controls=node("div",undefined,"row");
  const history=node("div",undefined,"skill-learning-history");
  const errorNode=node("p",undefined,"status");
  body.append(status,method,controls,errorNode,history);detail.append(body);card.append(detail);
  let current=null,refreshing=false;
  const setStatus=message=>{status.textContent=message||"";};
  async function refresh(){
    if(refreshing)return current;
    refreshing=true;
    try{
      current=await rpc("learning");
      status.textContent=`${current.status||"collecting"} · ${current.pending??0}/${current.minimum??3} new examples`;
      method.textContent=`Method version ${current.version??1} · ${current.method||"No method saved."}`;
      controls.replaceChildren();
      const canTest=current.enabled!==false && !["paused","testing"].includes(current.status) && (current.pending??0)>=(current.minimum??3);
      controls.append(button(current.enabled===false?"Resume learning":"Pause learning",async()=>{
        try{await rpc("learningToggle",{enabled:current.enabled===false});setStatus(current.enabled===false?"Learning resumed.":"Learning paused.");await refresh();onChange(current);}catch(error){setStatus(error.message);}
      }));
      const test=button("Test now",async()=>{
        try{test.disabled=true;setStatus("Testing this method against past runs…");await rpc("learn");setStatus("Replay finished.");await refresh();onChange(current);}catch(error){setStatus(error.message);test.disabled=false;}
      });
      test.disabled=!canTest;controls.append(test);
      const accepted=current.history?.find(row=>row.kind==="trial"&&row.accepted&&row.version===current.version);
      if(accepted){
        const restore=button("Restore previous winner",async()=>{
          try{restore.disabled=true;await rpc("restoreMethod",{version:current.version});setStatus("Previous method restored and learning paused.");await refresh();onChange(current);}catch(error){setStatus(error.message);restore.disabled=false;}
        });
        controls.append(restore);
      }
      errorNode.textContent=current.error||"";
      renderHistory(history,current.history);
    }catch(error){setStatus(error.message);}
    finally{refreshing=false;}
    return current;
  }
  await refresh();
  return {refresh,element:detail};
}

export function appendLearningReceipt(article,app,conversationId,message){
  if(!message?.learningReceipt || !message.roomSkillId)return null;
  const details=document.createElement("details");
  details.className="skill-learning-receipt";
  details.append(node("summary","Replay results"));
  const content=node("div",undefined,"skill-learning-receipt-body");
  details.append(content);article.append(details);
  let loaded=false;
  details.addEventListener("toggle",async()=>{
    if(!details.open){loaded=false;return;}
    if(loaded)return;
    loaded=true;content.textContent="Loading replay results…";
    try{
      const learning=await app.roomSkills("learning",{conversationId,id:message.roomSkillId});
      const row=(learning.history||[]).find(item=>item.id===message.learningReceipt);
      content.replaceChildren();
      if(!row){content.append(node("p","This replay decision is no longer available.","muted"));return;}
      content.append(node("p",(row.kind==="restore"?"Restored method":row.accepted?"Updated method":"Kept current method")+" · version "+row.version));
      if(row.kind==="trial" && row.candidateMethod!==row.previousMethod)content.append(node("p","Proposed instructions · "+row.candidateMethod,"muted"));
      if(row.reason)content.append(node("p",row.reason,"muted"));
      appendWorkflowDecision(content,row.workflowTrial);
      const table=scoreTable(row.scores);if(table)content.append(table);
      if (row.kind==="trial" && row.accepted && row.version===learning.version) {
        const status=node("p","","muted");
        status.setAttribute("role","status");
        const restore=button("Restore previous method",async()=>{
          restore.disabled=true;
          try {
            await app.roomSkills("restoreMethod",{conversationId,id:message.roomSkillId,version:row.version,decisionId:row.id});
            status.textContent="Previous version restored. Learning is paused.";
            restore.remove();
          } catch(error) {
            status.textContent=error.message;
            restore.disabled=false;
          }
        });
        content.append(node("p","Restoring the previous version will pause learning.","muted"),restore,status);
      }
      const receipts=receiptIds(row);
      if(receipts){const disclosure=document.createElement("details");disclosure.append(node("summary","Source receipt IDs"),node("p",receipts,"muted"));content.append(disclosure);}
    }catch(error){loaded=false;content.textContent=error.message;}
  });
  return details;
}
