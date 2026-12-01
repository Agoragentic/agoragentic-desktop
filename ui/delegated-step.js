import {appendIntelligentAnswer} from "./intelligent-answer.js";
const cards=new WeakMap();
const labels={proposed:"Approval needed",approved:"Approved",queued:"Queued for GPU",running:"Working",completed:"Delivered",failed:"Failed",declined:"Kept local",cancelled:"Cancelled",cancelling:"Cancelling"};
function element(tag,cls,text) {
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!==undefined)node.textContent=text;
  return node;
}
export function addDelegationField(form,app,{conversationId,roomId}) {
  const details=element("details","delegate-field");
  const summary=element("summary","","Delegate a step");
  const label=element("label","field","Exact step for the peer");
  const input=element("textarea");input.rows=2;input.maxLength=4000;
  input.placeholder="What should the peer return to this room?";
  label.append(input);
  details.append(summary,label,element("small","muted","Your room will ask for approval before sending this text."));
  details.hidden=true;
  form.insertBefore(details,form.querySelector('button[type="submit"]'));
  app.tailnet("snapshot").then(state=>{
    const link=state.links?.find(row=>row.roomId===roomId);
    if(link){summary.textContent="Delegate a step to "+(link.name || "peer");details.hidden=false;}
  }).catch(()=>{});
  return {value:()=>details.open?input.value.trim():"",clear:()=>{input.value="";details.open=false;}};
}
function render(card,step) {
  const view=cards.get(card);
  const signature=JSON.stringify([step.stage,step.receipts.length,step.result,step.receiptPending,step.receiptSyncedAt,step.receiptUnavailableAt]);
  if(view.signature===signature)return;
  const open=card.querySelector(".step-receipts")?.open;
  view.signature=signature;
  card.replaceChildren();card.dataset.stage=step.stage;
  const heading=element("div","step-heading");
  heading.append(element("strong","","Step for "+step.peerName),element("span","step-badge",labels[step.stage]||step.stage));
  card.append(heading,element("p","step-byline",view.agent+" · delegated work"),element("blockquote","step-instruction",step.instruction));
  if(step.result)appendIntelligentAnswer(card,step.result,{role:"delegated"});
  if(step.stage==="approved")card.append(element("small","muted","Waiting for the paired worker to accept this step."));
  if(step.stage==="queued")card.append(element("small","muted","Waiting its turn on the peer. You can close Desktop."));
  const notice=element("p","status");notice.setAttribute("role","status");
  function action(title,name,primary) {
    const button=element("button",primary?"btn primary":"btn",title);
    button.type="button";
    button.onclick=async()=>{
      for(const b of card.querySelectorAll("button"))b.disabled=true;
      try{
        const updated=await view.app.roomGoals(name,{conversationId:view.id,id:step.id});
        render(card,updated);
      }catch(error){notice.textContent=error.message;for(const b of card.querySelectorAll("button"))b.disabled=false;}
    };
    return button;
  }
  const actions=element("div","step-actions");
  if(step.stage==="proposed")actions.append(action("Approve and delegate","approveStep",true),action("Keep local","declineStep"));
  else if(["approved","queued","running"].includes(step.stage))actions.append(action("Cancel step","cancelStep"));
  if(actions.childElementCount)card.append(actions);
  const receipts=element("details","step-receipts");receipts.open=Boolean(open);
  receipts.append(element("summary","","Receipts ("+step.receipts.length+")"));
  const list=element("ol");
  for(const item of step.receipts){
    const row=element("li");const time=element("time","",new Date(item.at).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"}));
    time.dateTime=item.at;row.append(time,document.createTextNode(" "+item.description));list.append(row);
  }
  receipts.append(list);
  if(step.receiptPending || step.receiptSyncedAt)receipts.append(element("small","muted",step.receiptPending?"Saved in chat. Syncing the receipt with the peer.":"Receipt synced with the peer."));
  if(step.receiptUnavailableAt)receipts.append(element("small","muted","Receipt saved in chat. The peer no longer retains its copy."));
  card.append(receipts,notice);
}
export function appendDelegatedStep(article,app,id,message) {
  article.classList.add("delegated-step");article.dataset.stepId=message.step.id;
  cards.set(article,{app,id,agent:message.agentName || "Room agent"});
  render(article,message.step);
}
export function refreshDelegatedSteps(thread,messages) {
  const byId=new Map(messages.filter(m=>m.kind==="delegated-step" && m.step).map(m=>[m.step.id,m.step]));
  for(const card of thread.querySelectorAll(".delegated-step[data-step-id]")) {
    const step=byId.get(card.dataset.stepId);
    if(step && cards.has(card))render(card,step);
  }
}
