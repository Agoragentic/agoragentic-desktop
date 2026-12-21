"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"../ui/messaging-gateways.js"),"utf8");
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

// Small DOM model with real parent-connectedness, selection reset on option
// replacement, and focus loss on removal/disable. Tests mount the whole module.
function dom() {
  const document={activeElement:null,writes:[]};
  class Element {
    constructor(tag){this.tagName=tag;this.children=[];this.parentElement=null;this.attributes={};this._text="";this._value="";this._disabled=false;this.checked=false;this.hidden=false;this.selectionStart=0;this.selectionEnd=0;}
    get isConnected(){return Boolean(this.connectedRoot||this.parentElement?.isConnected);}
    contains(node){return this===node||this.children.some(child=>child.contains(node));}
    get value(){if(this.tagName==="select")return this.children.some(option=>option.value===this._value)?this._value:"";return this._value;}
    set value(value){value=String(value);if(value!==this._value){this._value=value;this.selectionStart=this.selectionEnd=value.length;}}
    get disabled(){return this._disabled;}
    set disabled(value){this._disabled=Boolean(value);if(value&&document.activeElement===this)document.activeElement=null;}
    get textContent(){return this._text+this.children.map(child=>child.textContent).join("");}
    set textContent(value){this.replaceChildren();this._text=String(value);document.writes.push(this._text);}
    append(...nodes){for(const node of nodes){node.remove();node.parentElement=this;this.children.push(node);if(this.tagName==="select"&&this.children.length===1)this.value=node.value;}}
    prepend(...nodes){for(const node of [...nodes].reverse()){node.remove();node.parentElement=this;this.children.unshift(node);}}
    replaceChildren(...nodes){for(const child of [...this.children])child.remove();this._text="";this.append(...nodes);}
    remove(){if(this.contains(document.activeElement))document.activeElement=null;if(this.parentElement){const parent=this.parentElement;parent.children.splice(parent.children.indexOf(this),1);this.parentElement=null;if(parent.tagName==="select")parent._value=parent.children[0]?.value||"";}}
    setAttribute(key,value){this.attributes[key]=String(value);}
    getAttribute(key){return this.attributes[key];}
    focus(){if(this.isConnected&&!this.disabled)document.activeElement=this;}
    setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}
  }
  document.createElement=tag=>new Element(tag);
  const root=new Element("main");root.connectedRoot=true;
  return {document,root};
}
const all=node=>[node,...node.children.flatMap(all)];
const byLabel=(root,label)=>{const result=all(root).find(node=>node.getAttribute("aria-label")===label);assert.ok(result,`Missing ${label}`);return result;};
const button=(root,platform,text)=>{const card=all(root).find(node=>node.tagName==="article"&&all(node).some(child=>child.getAttribute("aria-label")===platform+" channel ID"));const result=card&&all(card).find(node=>node.tagName==="button"&&node.textContent===text);assert.ok(result,`Missing ${platform} button ${text}`);return result;};
const named=(root,text)=>all(root).filter(node=>node.tagName==="button"&&node.textContent===text);
const model=id=>({provider:"starter",model:id,label:id,destination:"this computer"});
function snapshot(){return {gateways:{slack:{enabled:false,channelId:"C-saved",ownerId:"U-saved",agentId:"alpha"},discord:{enabled:false,channelId:"D-saved",ownerId:"O-saved",agentId:"alpha"}},agentModels:{alpha:{model:model("Alpha")},beta:{model:model("Beta")}},receipts:[]};}
async function setup(t,options={}){
  const {document,root}=dom(),listeners=new Set(),calls=[],reads=[];
  let state=options.state||snapshot(),snapshotCount=0;
  const app={onState(fn){listeners.add(fn);return()=>listeners.delete(fn);},async messagingGateways(operation,input){
    calls.push({operation,input});
    if(operation==="snapshot"){snapshotCount++;return reads.length?await reads.shift()():structuredClone(state);}
    if(options.action)return options.action(operation,input,state);
    if(operation==="enable"){state.gateways[input.platform]={...state.gateways[input.platform],...input,enabled:true};return;}
    if(operation==="stop"){state.gateways[input.platform].enabled=false;return;}
    if(operation==="reconcile"){state.receipts=state.receipts.filter(receipt=>receipt.id!==input.id);state.gateways.slack.pendingHistory=0;return;}
    throw Error("Unexpected synthetic operation");
  }};
  const context={document};vm.createContext(context);
  vm.runInContext(source.replace("export async function","async function")+"\nthis.mount=mountMessagingGateways;",context);
  if(options.firstRead)reads.push(options.firstRead);
  const mounting=context.mount(root,app,[{id:"alpha",name:"Alpha"},{id:"beta",name:"Beta"}]);
  if(options.mountFails){await assert.rejects(mounting,options.mountFails);assert.equal(listeners.size,0);return;}
  const mounted=await mounting;t.after(()=>mounted.close());
  return {root,document,mounted,calls,reads,listeners,get state(){return state;},get snapshotCount(){return snapshotCount;},emit(){for(const listener of [...listeners])listener();}};
}

test("initial enabled destinations and disabled form controls reflect the actual snapshot",async t=>{
  const state=snapshot();state.gateways.slack={enabled:true,channelId:"C-live",ownerId:"U-live",agentId:"beta",replyModel:model("Pinned")};
  const f=await setup(t,{state});
  assert.equal(byLabel(f.root,"Slack channel ID").value,"C-live");assert.equal(byLabel(f.root,"Slack owner ID").value,"U-live");
  assert.equal(byLabel(f.root,"Slack agent").value,"beta");assert.equal(byLabel(f.root,"Slack agent").disabled,true);
  assert.equal(byLabel(f.root,"Slack bot token").parentElement.hidden,true);assert.equal(button(f.root,"Slack","Enable replies").hidden,true);
  assert.equal(button(f.root,"Slack","Stop replies").disabled,false);assert.equal(button(f.root,"Discord","Stop replies").disabled,true);
  assert.match(f.root.textContent,/Pinned model: Pinned/);
  const agent=byLabel(f.root,"Discord agent");agent.value="beta";agent.onchange();assert.match(f.root.textContent,/Reply model: Beta/);
});

test("background completion preserves every draft, live typing, focus, caret and agent options",async t=>{
  const f=await setup(t),pending=deferred();
  const fields=Object.fromEntries(["channel ID","owner ID","agent","bot token","destination confirmation"].map(name=>[name,byLabel(f.root,"Discord "+name)]));
  fields.agent.value="beta";fields.agent.onchange();const firstOption=fields.agent.children[0];
  f.reads.push(()=>pending.promise);f.emit();await tick();assert.equal(f.snapshotCount,2);
  fields["channel ID"].value="draft-channel";fields["owner ID"].value="draft-owner";fields["bot token"].value="synthetic-private-draft";
  fields["destination confirmation"].checked=true;fields["bot token"].focus();fields["bot token"].setSelectionRange(3,8);
  f.state.receipts=[{id:"done",platform:"slack",state:"completed",messageId:"synthetic-completed"}];
  f.emit();f.emit();pending.resolve(snapshot());await tick();await tick();
  assert.equal(f.snapshotCount,3,"one fresh read follows the superseded read despite a burst of events");
  for(const [name,node] of Object.entries(fields))assert.equal(byLabel(f.root,"Discord "+name),node);
  assert.equal(fields["channel ID"].value,"draft-channel");assert.equal(fields["owner ID"].value,"draft-owner");assert.equal(fields.agent.value,"beta");
  assert.equal(fields.agent.children[0],firstOption);assert.equal(fields["bot token"].value,"synthetic-private-draft");assert.equal(fields["destination confirmation"].checked,true);
  assert.equal(f.document.activeElement,fields["bot token"]);assert.equal(fields["bot token"].selectionStart,3);assert.equal(fields["bot token"].selectionEnd,8);
  assert.equal(all(f.root).filter(node=>node.tagName==="p"&&node.textContent.includes("synthetic-completed")).length,1);
  assert.equal(all(f.root).filter(node=>node.tagName==="article").length,2);
  f.emit();await tick();assert.equal(all(f.root).filter(node=>node.tagName==="p"&&node.textContent.includes("synthetic-completed")).length,1);
});

test("an enable supersedes an older background read, clears the token, and stop never restores it",async t=>{
  const enableDone=deferred(),stale=deferred();
  const f=await setup(t,{async action(operation,input,state){if(operation==="enable"){await enableDone.promise;state.gateways.slack={...input,enabled:true};}else if(operation==="stop")state.gateways.slack.enabled=false;else throw Error("Unexpected action");}});
  const token=byLabel(f.root,"Slack bot token"),confirm=byLabel(f.root,"Slack destination confirmation"),enable=button(f.root,"Slack","Enable replies");
  token.value="synthetic-once";confirm.checked=true;
  f.reads.push(()=>stale.promise);f.emit();await tick();
  const saving=enable.onclick();assert.equal(enable.disabled,true);assert.equal(token.disabled,true);assert.equal(button(f.root,"Discord","Enable replies").disabled,true);
  await enable.onclick();assert.equal(f.calls.filter(call=>call.operation==="enable").length,1);
  enableDone.resolve();await tick();const old=snapshot();old.receipts=[{id:"old",platform:"slack",state:"completed",messageId:"STALE_RESULT"}];stale.resolve(old);await saving;
  assert.doesNotMatch(f.root.textContent,/STALE_RESULT/);assert.ok(f.document.writes.every(value=>!value.includes("STALE_RESULT")),"the stale snapshot is never briefly published");assert.equal(token.value,"");assert.equal(confirm.checked,false);assert.equal(enable.hidden,true);
  assert.equal(button(f.root,"Slack","Stop replies").disabled,false);
  await button(f.root,"Slack","Stop replies").onclick();assert.equal(token.value,"");assert.equal(confirm.checked,false);assert.equal(enable.hidden,false);assert.equal(button(f.root,"Slack","Stop replies").disabled,true);
});

test("a failed enable keeps its draft and confirmation available for a deliberate retry",async t=>{
  const f=await setup(t,{action(){throw Error("Synthetic enable failed");}});
  const channel=byLabel(f.root,"Discord channel ID"),token=byLabel(f.root,"Discord bot token"),confirm=byLabel(f.root,"Discord destination confirmation"),agent=byLabel(f.root,"Discord agent");
  channel.value="retry-channel";token.value="synthetic-retry";confirm.checked=true;agent.value="beta";agent.onchange();
  await button(f.root,"Discord","Enable replies").onclick();
  assert.equal(channel.value,"retry-channel");assert.equal(token.value,"synthetic-retry");assert.equal(confirm.checked,true);assert.equal(agent.value,"beta");
  assert.match(f.root.textContent,/Synthetic enable failed/);assert.equal(button(f.root,"Discord","Enable replies").disabled,false);
});

test("unresolved acknowledgment and pending history remain usable and do not duplicate",async t=>{
  const state=snapshot();state.gateways.slack.pendingHistory=1;state.gateways.slack.paused=true;
  state.receipts=[{id:"uncertain",platform:"slack",state:"unknown",messageId:"source-uncertain"}];
  const f=await setup(t,{state}),button=named(f.root,"Acknowledge without retry")[0];assert.ok(button);
  const history=all(f.root).find(node=>node.tagName==="p"&&node.textContent.startsWith("Collecting channel history"));assert.equal(history.hidden,false);
  button.focus();f.emit();await tick();assert.equal(named(f.root,"Acknowledge without retry").length,1);assert.equal(named(f.root,"Acknowledge without retry")[0],button);assert.equal(f.document.activeElement,button);
  await button.onclick();assert.equal(named(f.root,"Acknowledge without retry").length,0);assert.equal(history.hidden,true);
  const call=f.calls.find(call=>call.operation==="reconcile");assert.equal(call.input.id,"uncertain");assert.equal(call.input.decision,"accept-unknown");assert.equal(f.calls.filter(call=>call.operation!=="snapshot").length,1);
});

for(const disposal of ["close","detach"])test(`${disposal} fences a pending snapshot and unsubscribes without rendering it`,async t=>{
  const f=await setup(t),pending=deferred(),token=byLabel(f.root,"Discord bot token");token.value="synthetic-disposal";
  f.reads.push(()=>pending.promise);f.emit();await tick();
  if(disposal==="close")f.mounted.close();else f.root.replaceChildren();
  const late=snapshot();late.receipts=[{id:"late",platform:"slack",state:"completed",messageId:"LATE_RESULT"}];pending.resolve(late);await tick();
  assert.doesNotMatch(f.root.textContent,/LATE_RESULT/);assert.equal(f.listeners.size,0);assert.equal(token.value,"");
  const count=f.snapshotCount;f.emit();await f.mounted.refresh();assert.equal(f.snapshotCount,count);
});

test("failed initial snapshots release their listener",async t=>{
  await setup(t,{firstRead:()=>Promise.reject(Error("Synthetic snapshot failure")),mountFails:/Synthetic snapshot failure/});
});

test("a failed action refresh keeps actions disabled until a fresh snapshot is available",async t=>{
  const f=await setup(t),enable=button(f.root,"Slack","Enable replies");byLabel(f.root,"Slack bot token").value="synthetic-once";
  f.reads.push(()=>Promise.reject(Error("Synthetic refresh failure")));await enable.onclick();
  assert.equal(enable.disabled,true);assert.equal(button(f.root,"Discord","Enable replies").disabled,true);assert.match(f.root.textContent,/Synthetic refresh failure/);
  await f.mounted.refresh();assert.equal(enable.hidden,true);assert.equal(button(f.root,"Slack","Stop replies").disabled,false);assert.equal(f.calls.filter(call=>call.operation==="enable").length,1);
});

test("bot evidence distinguishes real reads, earlier destinations and unverified replies",async t=>{
  const state=snapshot();
  state.gateways.slack={...state.gateways.slack,enabled:true,lastCheckedAt:200000,lastError:"Channel permission denied."};
  const f=await setup(t,{state});
  const slack=()=>all(f.root).find(node=>node.tagName==="article"&&node.textContent.includes("Slack")).textContent;
  assert.match(slack(),/No successful channel read recorded/);
  assert.match(slack(),/Channel permission denied/);
  state.gateways.slack.lastReadAt=100000;
  state.gateways.slack.lastReadKind="baseline";
  state.receipts=[
    {platform:"slack",channelId:"OTHER",currentConfiguration:false,state:"completed",messageId:"1",providerMessageId:"8",completedAt:1000},
    {platform:"slack",channelId:"OTHER",currentConfiguration:false,state:"unknown",messageId:"2",id:"old"},
    {platform:"slack",channelId:"C-saved",currentConfiguration:true,state:"completed",messageId:"3",providerMessageId:"9",completedAt:230000},
    {platform:"slack",channelId:"C-saved",currentConfiguration:true,state:"skipped",messageId:"4",providerMessageId:"10"},
    {platform:"slack",channelId:"C-saved",currentConfiguration:true,state:"reserved",messageId:"5",providerMessageId:"11"},
    {platform:"discord",channelId:"DISCORD",currentConfiguration:true,state:"completed",messageId:"6",providerMessageId:"12"}
  ];
  f.emit();await tick();
  assert.match(slack(),/Setup read.*C-saved/);
  assert.ok(slack().includes(new Date(100000).toLocaleString()));
  assert.ok(slack().includes(new Date(230000).toLocaleString()));
  assert.match(slack(),/Earlier setup.*OTHER.*source message 2/);
  assert.match(slack(),/Earlier setup.*OTHER.*source message 1/);
  assert.equal((slack().match(/Delivered · answer unverified/g)||[]).length,2);
  assert.doesNotMatch(slack(),/DISCORD/);
  state.gateways.slack.lastReadAt=new Date(120000).toISOString();
  state.receipts[0].completedAt=new Date(500000).toISOString();
  state.gateways.slack.lastReadKind="history";f.emit();await tick();
  assert.ok(slack().includes(new Date(120000).toLocaleString()));
  const latest=slack().indexOf(new Date(500000).toLocaleString());
  assert.ok(latest>=0 && latest<slack().indexOf(new Date(230000).toLocaleString()));
  state.gateways.slack.lastReadAt=null;f.emit();await tick();
  assert.match(slack(),/No successful channel read recorded/);
  state.gateways.slack.lastReadAt=100000;f.emit();await tick();
  assert.match(slack(),/Last successful channel check/);
  state.gateways.slack.enabled=false;f.emit();await tick();
  assert.doesNotMatch(slack(),/Last successful channel check/);
});
