import {mountSkillLearning} from "./skill-learning.js";
import {previewN8nDraft} from "./n8n-draft.js";
const el=(tag,text,cls)=>{
  const element=document.createElement(tag);
  if(text!==undefined)element.textContent=text;
  if(cls)element.className=cls;
  return element;
};
function field(label,control){
  const wrapper=el("label",undefined,"room-skill-field");
  control.setAttribute("aria-label",label);
  wrapper.append(el("span",label),control);
  return wrapper;
}
function button(text,task,primary=false){
  const b=el("button",text,primary?"btn primary":"btn");
  b.type="button";b.onclick=task;
  return b;
}
function disclosure(title){
  const detail=el("details");detail.append(el("summary",title));return detail;
}
const providerNames={github:"GitHub",gmail:"Gmail",notion:"Notion"};
const triggerNames={manual:"Run now",schedule:"Schedule","source-change":"Source changed",event:"Event"};
const weekdays=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const localTime=value=>new Date(value).toLocaleString();

export async function mountRoomSkills(root,app,{conversationId,goals}){
  const rpc=(action,input={})=>app.roomSkills(action,{...input,conversationId});
  const panel=el("section",undefined,"room-skill-panel");
  const saveForm=el("form",undefined,"room-skill-form");
  const goalPicker=el("select"),name=el("input"),method=el("textarea"),savePeer=el("input");
  savePeer.type="checkbox";
  name.required=true;name.maxLength=120;method.rows=2;method.maxLength=4000;
  method.placeholder="How should the room approach this goal next time?";
  const submit=el("button","Save as skill","btn primary");submit.type="submit";
  saveForm.append(field("Completed goal",goalPicker),field("Skill name",name),field("Method",method),field("Use paired agent for automatic runs",savePeer),submit);
  const status=el("p","","status");status.setAttribute("aria-live","polite");
  const list=el("div",undefined,"room-skill-list");
  panel.append(el("h3","Room skills"),saveForm,status,list);root.replaceChildren(panel);
  let signature="",goalSignature="";
  function updateGoals(items){
    const completed=items.filter(g=>g.status==="completed" && g.result);
    const key=JSON.stringify(completed.map(g=>g.id));
    if(key===goalSignature)return;
    goalSignature=key;const previous=goalPicker.value;goalPicker.replaceChildren();
    for(const g of completed){const opt=el("option",g.objective+" · "+(g.completedAt?localTime(g.completedAt):"Completed"));opt.value=g.id;goalPicker.append(opt);}
    if(completed.some(g=>g.id===previous))goalPicker.value=previous;
    saveForm.hidden=!completed.length;
  }
  updateGoals(goals);
  async function act(task,message){
    try{const result=await task();status.textContent=typeof message==="function"?message(result):message;await refresh(true);}
    catch(error){status.textContent=error.message;}
  }
  saveForm.onsubmit=async event=>{
    event.preventDefault();submit.disabled=true;
    await act(async()=>{await rpc("save",{goalId:goalPicker.value,name:name.value.trim(),method:method.value.trim(),peerEnabled:savePeer.checked});name.value="";method.value="";savePeer.checked=false;},"Skill saved.");
    submit.disabled=false;
  };
  function scheduleEditor(skill){
    const detail=disclosure("Edit schedule"),form=el("form",undefined,"room-skill-trigger-form");
    const frequency=el("select");
    for(const kind of ["daily","weekly"]){const option=el("option",kind==="daily"?"Daily":"Weekly");option.value=kind;frequency.append(option);}
    frequency.value=skill.schedule?.kind||"daily";
    const time=el("input");time.type="time";time.required=true;
    time.value=[skill.schedule?.hour??9,skill.schedule?.minute??0].map(n=>String(n).padStart(2,"0")).join(":");
    const days=el("div",undefined,"row");
    for(const n of [1,2,3,4,5,6,0]){
      const check=el("input");check.type="checkbox";check.value=String(n);check.checked=skill.schedule?.weekdays?.includes(n)||false;
      const label=el("label",weekdays[n]);label.prepend(check);days.append(label);
    }
    const toggle=()=>{days.hidden=frequency.value!=="weekly";};frequency.onchange=toggle;toggle();
    const submit=el("button","Save schedule","btn");submit.type="submit";
    form.append(field("Frequency",frequency),field("Time",time),days,submit);
    form.onsubmit=event=>{
      event.preventDefault();const [hour,minute]=time.value.split(":").map(Number);
      const selected=[...days.querySelectorAll("input:checked")].map(c=>Number(c.value));
      void act(()=>rpc("schedule",{id:skill.id,schedule:{kind:frequency.value,hour,minute,weekdays:selected}}),"Schedule saved.");
    };
    if(skill.schedule)form.append(button("Remove schedule",()=>act(()=>rpc("unschedule",{id:skill.id}),"Schedule removed.")));
    detail.append(form);return detail;
  }
  function sourceEditor(skill){
    const detail=disclosure("Selected sources"),form=el("form",undefined,"room-skill-trigger-form");
    const choices=el("div",undefined,"room-skill-source-list"),watch=el("input");watch.type="checkbox";watch.checked=skill.sourceTrigger?.enabled||false;
    const watchLabel=el("label","Watch for changes");watchLabel.prepend(watch);
    const submit=el("button","Save sources","btn");submit.type="submit";submit.disabled=true;
    form.append(el("p","Share selected records with this room’s local agents. A watch checks them about every 15 minutes.","muted"),choices,watchLabel,submit);
    if(skill.sourceTrigger?.enabled)form.append(button("Check now",()=>act(()=>rpc("observe",{id:skill.id}),r=>r?.changed?"Change found. A skill run is queued.":"Sources checked.")));
    detail.append(form);
    let loaded=false;
    detail.ontoggle=async()=>{
      if(!detail.open || loaded)return;
      try{
        const sources=await rpc("sources");choices.replaceChildren();
        for(const item of sources){
          const check=el("input");check.type="checkbox";check.value=item.key;check.checked=skill.sourceKeys.includes(item.key);
          const title=(providerNames[item.provider]||item.provider)+" · "+item.label;
          const label=el("label",title);check.setAttribute("aria-label",title);label.prepend(check);
          label.title=item.conversationTitle||title;choices.append(label);
        }
        if(!sources.length)choices.append(el("p","Choose a repository, Gmail thread or Notion page in a connected conversation first.","muted"));
        submit.disabled=false;loaded=true;
      }catch(error){status.textContent=error.message;}
    };
    form.onsubmit=event=>{
      event.preventDefault();const sourceKeys=[...choices.querySelectorAll("input:checked")].map(x=>x.value);
      void act(()=>rpc("sourceWatch",{id:skill.id,sourceKeys,enabled:watch.checked}),"Sources saved.");
    };
    return detail;
  }
  function cardFor(skill,runs){
    const card=el("article",undefined,"card room-skill-card");card.dataset.skillId=skill.id;
    card.append(el("strong",skill.name),el("span",skill.enabled?"Active":"Paused","skill-status"),el("p",skill.method.text,"muted"));
    if(skill.schedule)card.append(el("p","Next scheduled time · "+localTime(skill.nextRunAt),"muted"));
    if(skill.sourceTrigger?.enabled)card.append(el("p","Watching "+skill.sourceKeys.length+" selected source"+(skill.sourceKeys.length===1?"":"s")+
      (skill.sourceTrigger.lastCheckedAt?" · Checked "+localTime(skill.sourceTrigger.lastCheckedAt):""),"muted"));
    if(skill.scheduleError || skill.sourceTrigger?.lastError)card.append(el("p",skill.scheduleError||skill.sourceTrigger.lastError,"status"));
    const controls=el("div",undefined,"row"),run=button("Run now",()=>act(()=>rpc("run",{id:skill.id}),r=>r.status==="queued"?"Skill queued in this room.":"Skill run started in this room."));run.disabled=!skill.enabled;
    controls.append(run,button(skill.enabled?"Pause skill":"Resume skill",()=>act(()=>rpc(skill.enabled?"disable":"enable",{id:skill.id}),skill.enabled?"Skill paused.":"Skill resumed.")));
    controls.append(button("Export n8n draft",async()=>{
      try { await previewN8nDraft({rpc,id:skill.id,status}); }
      catch(error) { status.textContent=error.message; }
    }));
    const peer=el("input");peer.type="checkbox";peer.checked=skill.peerEnabled===true;
    const peerLabel=el("label","Use paired agent for scheduled and source-triggered runs");peer.setAttribute("aria-label","Use paired agent for scheduled and source-triggered runs");peerLabel.prepend(peer);
    peer.onchange=()=>act(()=>rpc("peerAutomation",{id:skill.id,enabled:peer.checked}),peer.checked?"Paired agent enabled.":"Paired agent disabled.");
    card.append(controls,peerLabel,scheduleEditor(skill),sourceEditor(skill));
    mountSkillLearning(card,{app,conversationId,skill,onChange:()=>refresh(true)});
    if(runs.length){
      const history=disclosure("Run history");
      for(const row of runs.slice(0,12))history.append(el("p",[triggerNames[row.trigger],row.status,localTime(row.createdAt),row.error].filter(Boolean).join(" · "),"muted"));
      card.append(history);
    }
    return card;
  }
  async function refresh(force=false){
    if(!force && list.querySelector("details[open]"))return;
    const [skills,runs]=await Promise.all([rpc("snapshot"),rpc("runs")]);
    const next=JSON.stringify([skills,runs]);
    if(next===signature)return;signature=next;
    list.replaceChildren(...skills.map(skill=>cardFor(skill,runs.filter(r=>r.skillId===skill.id))));
  }
  await refresh();return {refresh,updateGoals};
}
