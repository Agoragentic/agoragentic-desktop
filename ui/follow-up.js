function element(tag,cls,text) {
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!==undefined)node.textContent=text;
  return node;
}
const names={gmail:"Gmail",github:"GitHub",notion:"Notion"};
const verbs={gmail:"Send email",github:"Post comment",notion:"Append paragraph"};
function field(container,title,input){
  const label=element("label","follow-field");
  input.setAttribute("aria-label",title);
  label.append(element("span","",title),input);container.append(label);
}
function line(container,title,value){
  if(!value)return;
  const row=element("div","follow-fact");
  row.append(element("span","muted",title),element("span","",value));container.append(row);
}
function showOperation(parent,op){
  const summary=element("section","follow-preview");
  summary.append(element("strong","",verbs[op.provider]));
  line(summary,"Account",op.accountLabel);
  line(summary,"Destination",op.targetLabel);
  line(summary,"Location",op.targetUrl);
  line(summary,"To",op.to);
  line(summary,"Subject",op.subject);
  summary.append(element("pre","follow-body",op.body));parent.append(summary);
}
const statusNames={confirmed:"Confirmed by provider",sending:"Submitting",unconfirmed:"Delivery unconfirmed",rejected:"Rejected by provider"};
function receiptView(r,open){
  const row=element("details","follow-receipt");row.open=true;
  row.append(element("summary","","Receipt · "+statusNames[r.status]+" · "+names[r.provider]));
  line(row,"Time",new Date(r.finished||r.approved).toLocaleString());
  line(row,"Receipt ID",r.id);line(row,"Provider ID",r.remoteId);
  if(r.status==="unconfirmed")row.append(element("p","muted","Check the destination before taking another action. Desktop will not retry this submission."));
  if(r.status==="rejected")row.append(element("p","muted","Check the connection and write permissions, then prepare a fresh preview."));
  if(r.details)showOperation(row,r.details);
  if(open && r.details?.receiptUrl){
    const button=element("button","btn","Open in "+names[r.provider]);button.type="button";button.onclick=()=>open(r.id);
    row.append(button);
  }
  return row;
}
export function appendDetachedReceipts(parent,chat) {
  const shown=new Set(chat.messages.filter(m=>m.followUpDraft).map(m=>m.draftId));
  for(const receipt of chat.actionReceipts||[])if(!shown.has(receipt.draftId))parent.append(receiptView(receipt));
}
export function appendFollowUp(parent,message,app,conversationId){
  const box=element("details","follow-up-draft"),summary=element("summary","","Draft follow-up");
  const body=element("div","follow-panel"),feedback=element("p","status");
  feedback.setAttribute("role","status");box.append(summary,body,feedback);parent.append(box);
  let view,opened=false,busy=false,mode="read",chosen="",targetNumber="",recipient="";
  function call(action,input={}){
    return app.followUps(action,{conversationId,draftId:message.draftId,revision:view?.revision,...input});
  }
  async function run(fn){
    if(busy)return;
    busy=true;feedback.textContent="";body.inert=true;
    try{await fn();}
    catch(error){feedback.textContent=error.message;try{view=await call("get");}catch{}}
    finally{busy=false;body.inert=false;draw();}
  }
  function button(title,primary,act){
    const b=element("button",primary?"btn primary":"btn",title);b.type="button";b.onclick=act;return b;
  }
  function draw(){
    if(!view)return;
    body.replaceChildren();
    if(view.removed){body.append(element("p","muted","This source was removed."),receiptView(view.receipt));return;}
    if(mode==="edit"){
      const editor=element("textarea");editor.value=view.body;editor.rows=6;editor.maxLength=12000;
      field(body,"Follow-up text",editor);
      const actions=element("div","row");
      actions.append(button("Save edit",true,()=>run(async()=>{view=await call("save",{body:editor.value});mode="read";})),
        button("Cancel edit",false,()=>{mode="read";draw();}));body.append(actions);editor.focus();
    }else if(view.preview){
      const q=view.preview;
      body.append(element("h3","","Review before approving"));showOperation(body,q.operation);
      const actions=element("div","row");
      actions.append(button("Approve and "+({gmail:"send",github:"post",notion:"append"}[q.operation.provider]),true,()=>run(async()=>{
        view=await call("approve",{previewId:q.id});mode="read";
      })),button("Cancel preview",false,()=>run(async()=>{view=await call("discardPreview");mode="read";})));
      body.append(actions);
    }else{
      body.append(element("pre","follow-body",view.body));
      const actions=element("div","row");body.append(actions);
      actions.append(button("Edit follow-up",false,()=>{mode="edit";draw();}));
      if(mode!=="destination"){
        if(view.targets.length)actions.append(button("Choose destination",true,()=>{mode="destination";draw();}));
      }else{
        const selector=element("select");
        for(const t of view.targets){const o=element("option","",names[t.provider]+" · "+t.label);o.value=t.key;selector.append(o);}
        if(view.targets.some(t=>t.key===chosen))selector.value=chosen;
        chosen=selector.value;
        field(body,"Destination",selector);
        selector.onchange=()=>{chosen=selector.value;draw();};
        const target=view.targets.find(t=>t.key===chosen);
        if(target?.provider==="github"){
          const num=element("input");num.type="number";num.min=1;num.value=targetNumber;
          num.oninput=()=>targetNumber=num.value;field(body,"Issue or pull request number",num);
        }
        if(target?.provider==="gmail"){
          const email=element("input");email.type="email";email.autocomplete="off";email.value=recipient;
          email.oninput=()=>recipient=email.value;field(body,"Recipient email",email);
        }
        if(target)body.append(button("Preview action",true,()=>run(async()=>{
          view=await call("preview",{targetKey:chosen,number:Number(targetNumber),to:recipient});
        })));
      }
    }
    for(const r of [...view.receipts].reverse())body.append(receiptView(r,receiptId=>call("openReceipt",{receiptId}).catch(err=>feedback.textContent=err.message)));
  }
  box.addEventListener("toggle",()=>{
    if(!box.open || opened)return;opened=true;
    run(async()=>{view=await call("get");});
  });
}
