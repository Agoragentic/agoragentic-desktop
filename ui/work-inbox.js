export function addWorkInbox(head,{app,button,el,showDialog,goals}) {
  const trigger=button("Work inbox","btn",open);
  head.append(trigger);
  const count=rows=>{trigger.textContent=rows.length?"Work inbox · "+rows.length:"Work inbox";};
  app.workInbox("snapshot").then(count).catch(()=>{});
  async function open(){
    const dialog=showDialog("Work inbox"),list=el("div","stack"),status=el("p","status");
    dialog.append(list,status,button("Close","btn",()=>dialog.close()));
    async function draw(){
      const rows=await app.workInbox("snapshot");count(rows);list.replaceChildren();
      if(!rows.length)list.append(el("p","muted","You’re caught up."));
      for(const item of rows){
        const row=el("article","panel stack"),actions=el("div","row");
        const open=button(item.conversationId?"Open conversation":"Open goal","btn primary",()=>{
          dialog.close();if(item.conversationId)app.openChat(item.conversationId);else goals(item.goalId);
        });
        const review=button("Mark reviewed","btn",async()=>{
          try{await app.workInbox("review",{id:item.id,version:item.version});await draw();}
          catch(e){status.textContent=e.message;await draw();}
        });
        actions.append(open,review);row.append(el("strong","",item.title),el("span","muted",item.detail),actions);list.append(row);
      }
    }
    try{await draw();}catch(e){status.textContent=e.message;}
  }
}
