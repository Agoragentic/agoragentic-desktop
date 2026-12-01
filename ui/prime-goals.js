const el=(tag,cls,text)=>{
  const node=document.createElement(tag);node.className=cls;
  if(text!==undefined)node.textContent=text;
  return node;
};
export async function mountPrimeGoals(root,app,focusId) {
  const heading=el("header","page-head");
  heading.append(el("h1","","Prime goals"),el("p","muted","Give Prime an outcome. It plans the steps, hands them to helper agents, checks the result against its sources and keeps a receipt for each step."));
  const form=el("form","panel stack");
  const label=el("label","field","What should your agents work on?");
  const input=el("textarea","field");
  input.placeholder="Review open work and prepare a brief with sources";
  input.required=true;input.maxLength=2000;label.append(input);
  const start=el("button","btn primary","Start goal"),status=el("p","status");
  status.setAttribute("role","status");form.append(label,start,status);
  const list=el("div","stack");root.replaceChildren(heading,form,list);
  async function invoke(action,p){
    try {await app.primeGoals(action,p);await refresh();return true;}
    catch(e){status.textContent=e.message;return false;}
  }
  async function routine(action,p){
    try { await app.primeGoals("routine",{action,...p}); await refresh(); return true; }
    catch(e){status.textContent=e.message;return false;}
  }
  form.onsubmit=async(event)=>{
    event.preventDefault();start.disabled=true;
    if(await invoke("start",{goal:input.value})){input.value="";status.textContent="Goal started.";}
    start.disabled=false;
  };
  let previous="";
  async function refresh(){
    const [rows,routines]=await Promise.all([app.primeGoals("snapshot"),app.primeGoals("routine",{action:"snapshot"})]);
    const stamp=JSON.stringify([rows.map(r=>[r.id,r.updatedAt,r.status]),routines.map(r=>[r.id,r.updatedAt,r.enabled,r.nextRunAt])]);
    if(stamp===previous)return;
    previous=stamp;list.replaceChildren();
    const sorted=[...rows].sort((a,b)=>b.startedAt-a.startedAt);
    for(const row of sorted.filter((row,index)=>row.id===focusId || index<12 || routines.some(r=>r.enabled && r.goalId===row.id))){
      const card=el("article","panel stack");
      card.append(el("h2","section-title",row.goal),el("p","muted",[row.status,row.checkpoint?.stage,row.reason].filter(Boolean).join(" · ")));
      if(row.report)card.append(el("p","",row.report));
      if(row.children?.length){
        const details=el("details","");details.append(el("summary","",row.children.length+" child receipts"));
        for(const c of row.children)details.append(el("p","muted",[c.role,c.status,c.isolation?.kind].filter(Boolean).join(" · ")));
        card.append(details);
      }
      if(row.status==="complete" && row.checkpoint?.stage==="verified"){
        const schedule=el("div","row goal-routine-actions");
        const current=routines.find(item=>item.goalId===row.id);
        if(current?.enabled){
          schedule.append(el("span","muted",`${current.cadence} · next ${new Date(current.nextRunAt).toLocaleString()}`));
          schedule.append(el("button","btn","Turn off"));
          schedule.lastChild.onclick=()=>routine("turnOff",{routineId:current.id});
          if(current.history?.length) schedule.append(el("small","muted",`${current.history.length} local run${current.history.length===1?"":"s"}`));
        }else{
          for(const cadence of ["daily","weekly"]){
            const button=el("button","btn",`Repeat ${cadence}`);button.onclick=()=>routine("schedule",{goalId:row.id,cadence});schedule.append(button);
          }
        }
        card.append(schedule);
      }
      if(row.status==="running" || ["failed","stopped","interrupted"].includes(row.status)){
        const running=row.status==="running";
        const b=el("button","btn",running?"Stop goal":"Resume from checkpoint");
        b.onclick=()=>invoke(running?"stop":"resume",{id:row.id});
        card.append(b);
      }
      list.append(card);
      if(row.id===focusId){card.tabIndex=-1;card.focus();card.scrollIntoView({block:"nearest"});focusId=null;}
    }
    if(!rows.length) list.append(el("p","muted","Goals and their child-agent receipts will appear here."));
  }
  await refresh();
  const poll=async()=>{
    if(!root.isConnected)return;
    try{await refresh();}catch(e){status.textContent=e.message;}
    if(root.isConnected)setTimeout(poll,2000);
  };
  setTimeout(poll,2000);
}
