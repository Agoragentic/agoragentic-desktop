const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
export function appendGoalCard(parent,originalId,app){
  const card=el("section","goal-card panel"),title=el("h3","section-title"),status=el("p","goal-card-status muted"),body=el("div","goal-card-body stack"),actions=el("div","row");
  card.append(title,status,body,actions);parent.append(card);
  let last="",timer,busy=false;
  function draw(row){
    title.textContent=row.goal;status.textContent=[row.status,row.checkpoint?.stage,row.reason].filter(Boolean).join(" · ");
    const expanded=body.querySelector("details")?.open;
    body.replaceChildren();
    if(row.checkpoint?.summary)body.append(el("p","muted",row.checkpoint.summary));
    if(row.report)body.append(el("p","",row.report));
    if(row.children?.length){
      const details=el("details");details.open=expanded??false;
      details.append(el("summary","",row.children.length+" child receipts"));
      for(const c of row.children){
        const item=el("article","goal-child-receipt");item.append(el("strong","",c.role),el("p","muted",[c.status,c.isolation?.kind].filter(Boolean).join(" · ")));
        if(c.output)item.append(el("p","",c.output));details.append(item);
      }
      body.append(details);
    }
    actions.replaceChildren();
    if(row.status==="running"||["stopped","interrupted","failed"].includes(row.status)){
      const running=row.status==="running",b=el("button","btn",running?"Stop goal":"Resume goal");b.type="button";
      b.onclick=async()=>{b.disabled=true;try{await app.primeGoals(running?"stop":"resume",{id:row.id});await load();}catch(e){status.textContent=e.message;b.disabled=false;}};
      actions.append(b);
    }
  }
  async function load(){
    clearTimeout(timer);
    if(busy)return;busy=true;
    try{
      const rows=await app.primeGoals("snapshot");if(!card.isConnected)return;
      let row=rows.find(g=>g.id===originalId);if(!row){status.textContent="This run is outside the retained history.";return;}
      const seen=new Set();
      while(!seen.has(row.id)){seen.add(row.id);const next=rows.findLast(g=>g.resumedFrom===row.id);if(!next)break;row=next;}
      const version=[row.id,row.updatedAt,row.status,row.children?.length].join("|");if(version!==last){last=version;draw(row);}
      if(row.status==="running")timer=setTimeout(load,1200);
    }catch(e){status.textContent=e.message;}finally{busy=false;}
  }
  void load();
}
