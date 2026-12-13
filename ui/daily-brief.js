const el=(tag,cls,text)=>{
  const n=document.createElement(tag);
  if(cls)n.className=cls;
  if(text!==undefined)n.textContent=text;
  return n;
};
const button=(title,run,cls="btn ghost small")=>{
  const b=el("button",cls,title);
  b.type="button";
  b.addEventListener("click",run);
  return b;
};
const clock=t=>new Date(t).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"});
const hourLabel=h=>clock(new Date(2020,0,1,h));
const stamp=t=>new Date(t).toLocaleString([],{weekday:"short",hour:"numeric",minute:"2-digit"});
export function checkSummary(p){
  const r=p.lastResult;
  if(!p.lastRunAt || !r)return "No connected check recorded.";
  const prefix="Last attempt "+stamp(p.lastRunAt)+" · ";
  if(r.error)return prefix+r.error;
  const sources=keys=>keys.map(k=>p.providerLabels[k]).filter(Boolean).join(", ");
  const label=[r.checkedSources?.length?"Checked "+sources(r.checkedSources):"No successful source reads",
    r.failed?.length?"Could not check "+sources(r.failed):null,
    r.unavailable?.length?"Unavailable for checks · "+sources(r.unavailable):null,r.checked+" new",r.posted!=null?r.posted+" posted":null,
    r.unclassified?r.unclassified+" awaiting review":null, r.remaining?r.remaining+" left for later":null];
  return prefix+label.filter(Boolean).join(" · ");
}
function select(label,options,value,format=String){
  const field=el("label","brief-field");
  const control=el("select");
  for(const v of options){
    const item=el("option","",format(v));item.value=String(v);control.append(item);
  }
  control.value=String(value);
  field.append(el("span","",label),control);
  return {field,control};
}
function tick(name,checked){
  const label=el("label","brief-tick"),box=el("input");
  box.type="checkbox";box.checked=!!checked;
  label.append(box,el("span","",name));
  return {label,box};
}

export function openBrief(app, {settings=false,onSave}={}){
  const dialog=el("dialog","workspace-dialog daily-brief");
  dialog.setAttribute("aria-label","Today’s brief");
  const head=el("div","brief-top");
  const heading=el("h2","","Today’s brief");
  const content=el("div","brief-content");
  const status=el("p","muted");status.setAttribute("role","status");
  const actions=el("div","chat-work-actions");
  const done=button("Done",()=>dialog.close());
  actions.append(done);
  head.append(heading,actions);
  const nav=el("div","brief-nav");
  const view=button("Overview",()=>load(false));
  const config=button("Schedule & sources",()=>load(true));
  nav.append(view,config);
  dialog.append(head,nav,status,content);
  dialog.addEventListener("close",()=>dialog.remove(),{once:true});
  document.body.append(dialog);dialog.showModal();
  let request=0;
  async function load(edit){
    const token=++request;
    actions.replaceChildren(done);
    content.scrollTop=0;
    view.setAttribute("aria-pressed",String(!edit));config.setAttribute("aria-pressed",String(edit));
    status.textContent="Loading…";content.replaceChildren();
    try{
      const snap=await app.proactive(edit?"snapshot":"preview");
      if(token!==request||!dialog.isConnected)return;
      status.textContent="";
      if(edit)preferences(snap);else overview(snap);
    }catch(e){if(token===request)status.textContent=e.message;}
  }
  function overview(s){
    const summary=el("div","brief-summary");
    summary.append(el("strong","",s.summary),el("p","muted","Saved on this computer · "+stamp(s.asOf)));
    content.append(summary);
    const group=(label,rows,render)=>{
      if(!rows.length)return;
      const section=el("section","brief-group");
      section.append(el("h3","",label));
      for(const row of rows)section.append(render(row));
      content.append(section);
    };
    function item(text,meta,chatId){
      const row=el("div","brief-row");
      const copy=el("div");
      copy.append(el("span","",text));if(meta)copy.append(el("small","muted",meta));
      row.append(copy);
      if(chatId&&app.openChat)row.append(button("Review",()=>{dialog.close();app.openChat(chatId);}));
      return row;
    }
    group("Needs attention",s.tasks,t=>item(t.title,[t.kind,t.due&&stamp(t.due)].filter(Boolean).join(" · "),t.chatId));
    if(s.total>s.tasks.length)content.append(el("p","muted","Showing "+s.tasks.length+" of "+s.total+". See Work for more."));
    group("Follow-ups",s.reminders,f=>item(f.title,[f.source,clock(f.dueAt)].filter(Boolean).join(" · ")));
    group("Calendar",s.calendar,e=>item(e.title,(e.tomorrow?"Tomorrow":"Today")+" · "+e.label));
    group("Yesterday",s.highlights,t=>item(t));
    content.append(el("p","muted",s.coverage+" This preview runs locally without refreshing accounts."));
    content.append(button("Refresh from saved work",()=>load(false)));
  }
  function preferences(p){
    const hours=Array.from({length:24},(_,i)=>i);
    const form=el("form","brief-settings");
    const brief=tick("Post a daily brief to Agent updates",p.briefing);
    const updates=tick("Check selected connected apps",p.enabled);
    const fields={
      briefHour:select("Brief at",hours,p.briefHour,hourLabel),
      intervalMinutes:select("Check every",[10,30,60,120,240],p.intervalMinutes,n=>n<60?n+" min":n/60+(n===60?" hour":" hours")),
      quietStart:select("Quiet from",hours,p.quietStart,hourLabel),
      quietEnd:select("Quiet until",hours,p.quietEnd,hourLabel),
      dailyCap:select("Alerts per day",Array.from({length:50},(_,i)=>i+1),p.dailyCap)
    };
    const grid=el("div","brief-fields");
    for(const {field} of Object.values(fields))grid.append(field);
    const choices=el("div","brief-providers");
    const sources=Object.entries(p.providerLabels).map(([id,name])=>{
      const manual=p.manualOnly?.includes(id);
      const saved=manual && id==="googlecalendar";
      const suffix=saved?" · saved events":manual?" · manual only":"";
      const option=tick(name+suffix,p.providers.includes(id));
      if(manual && !saved && !option.box.checked)option.box.disabled=true;
      choices.append(option.label);return {id,box:option.box};
    });
    const save=button("Save preferences",()=>form.requestSubmit(),"btn primary small");
    actions.prepend(save);
    const info=el("p","muted","Checks use managed connections and may save results on this computer. Removing a source clears its reminders. Calendar controls saved events in your brief.");
    const note=el("p","muted","Uses this computer’s time zone. Checks can be delayed while Desktop is closed, asleep or conserving resources. Matching quiet times turn quiet hours off.");
    form.append(brief.label,el("small","muted","Uses saved work. No app connection required."),updates.label,info,choices,grid,note,el("p","muted",checkSummary(p)));
    form.onsubmit=async e=>{
      e.preventDefault();save.disabled=true;
      try{
        const input={revision:p.revision,briefing:brief.box.checked,enabled:updates.box.checked,
          providers:sources.filter(x=>x.box.checked).map(x=>x.id)};
        for(const [key,{control}] of Object.entries(fields))input[key]=Number(control.value);
        const updated=await app.proactive("configure",input);
        onSave?.(updated);
        await load(true);status.textContent="Preferences saved.";
      }catch(err){status.textContent=err.message;save.disabled=false;}
    };
    content.append(form);
  }
  void load(settings);
  return dialog;
}
