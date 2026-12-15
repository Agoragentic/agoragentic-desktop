"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {EventEmitter}=require("node:events");
const {PassThrough,Writable}=require("node:stream");
const {createPrimeTurn}=require("../src/prime-turn.cjs");
const {createPrimeAgent}=require("../src/prime-agent.cjs");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {openStore}=require("../src/store.cjs");
const {createChat}=require("../src/chat.cjs");
const persistence=require("../src/prime-persistence.cjs");
const {createRoomTurns}=require("../src/room-agents.cjs");
function keepFakeChildAlive(child){
  const hold=setInterval(()=>{},1000);
  const cleanup=()=>clearInterval(hold);
  child.once("close",cleanup);
  return cleanup;
}
function runner(events, packets=[]){
  return ()=>{
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
    let index=0;
    child.stdin=new Writable({write(bytes,_encoding,done){
      packets.push(JSON.parse(bytes));const event=events[index++];
      if(event)setImmediate(()=>{child.stdout.write(JSON.stringify(event)+"\n");if(event.kind==="assistant")child.emit("close",0);});
      done();
    }});
    const cleanup=keepFakeChildAlive(child);
    child.kill=()=>{cleanup();return true;};return child;
  };
}
const base={endpoint:"http://127.0.0.1:1234/v1",model:"fixture",messages:[{role:"user",content:"Check the workspace"}]};
const call=(id,name="workspace_snapshot")=>({kind:"tool_call",call_id:id,name,arguments:{}});

for(const custom of [false,true])test(`actual Prime adapter propagates watchdog cancellation to ${custom?"custom":"builtin"} callbacks`,async()=>{
  const outer=new AbortController();let aborted=false;
  const wait=signal=>new Promise(resolve=>signal.addEventListener("abort",()=>{aborted=true;resolve({effectStatus:"unknown"});},{once:true}));
  const turn=createPrimeTurn(".",{requestTimeoutSeconds:1,spawn:runner([call("slow",custom?"custom_read":"workspace_snapshot")])});
  const assistantTools={catalog:()=>[{name:"workspace.snapshot",description:"Read"}],execute:(_name,input)=>wait(input.signal)};
  await assert.rejects(turn({...base,signal:outer.signal,assistantTools,...(custom?{agentTools:{builtin:[],extra:[{wire:"custom_read",execute:(_args,signal)=>wait(signal)}]}}:{})}),/idle progress timeout/);
  assert.equal(aborted,true);assert.equal(outer.signal.aborted,false);
});

test("Prime emits host-observed activity before and after a web tool", async () => {
  const events = [];
  const turn = createPrimeTurn(".", { spawn: runner([
    { ...call("search-1", "web_search"), arguments: { query: "latest news" } },
    { kind: "assistant", text: "done" },
  ]) });
  const result = await turn({ ...base, assistantTools: { catalog: () => [{ name: "web.search" }], execute: async () => ({ results: [] }) }, onToolActivity: event => events.push(event), activityRunId: "run-1" });
  assert.equal(result.text, "done");
  assert.deepEqual(events.map(event => event.status), ["started", "completed"]);
  assert.equal(events[0].id, "search-1");
  assert.equal(events[0].runId, "run-1");
  assert.equal(events[0].name, "web.search");
  assert.equal(events[0].source.query, "latest news");
  assert.equal(events[1].elapsedMs >= 0, true);
});

test("Prime activity redacts URL credentials and marks an error result failed", async () => {
  const events = [];
  const turn = createPrimeTurn(".", { spawn: runner([
    { ...call("read-1", "web_open"), arguments: { url: "https://user:secret@example.com/read?token=hidden#key" } },
    { kind: "assistant", text: "The page failed." },
  ]) });
  const result = await turn({ ...base, assistantTools: { catalog: () => [{ name: "web.open" }], execute: async () => {
    assert.equal(events.at(-1).status, "started"); return { isError: true };
  } }, onToolActivity: e => events.push(e) });
  assert.deepEqual(events.map(e => e.status), ["started", "failed"]);
  assert.equal(events[0].source.url, "https://example.com/read");
  assert.doesNotMatch(JSON.stringify(events), /secret|hidden|token|key/);
  assert.equal(result.receipts[0].status, "failed");
});

test("known read tool failure reaches the model as structured error and receipt", async () => {
  const events = [];
  const turn = createPrimeTurn(".", { spawn: runner([
    { ...call("read-fail", "web_search"), arguments: { query: "fixture" } },
    { kind: "assistant", text: "The search was unavailable; I cannot report a result." },
  ]) });
  const result = await turn({ ...base, assistantTools: { catalog: () => [{ name: "web.search" }], execute: async () => { const e = Error("Authorization: Bearer super-secret"); e.category = "permission"; e.retryable = false; throw e; } }, onToolActivity: event => events.push(event) });
  assert.equal(result.receipts[0].status, "failed");
  assert.equal(result.receipts[0].category, "permission");
  assert.equal(result.receipts[0].retryable, false);
  assert.match(result.receipts[0].reason, /redacted|failed/i);
  assert.doesNotMatch(JSON.stringify(result), /super-secret/);
  assert.deepEqual(events.map(event => event.status), ["started", "failed"]);
});

test("known write failure remains unknown and is never marked retryable", async () => {
  const turn = createPrimeTurn(".", { spawn: runner([{ ...call("write-fail", "custom_write") }, { kind: "assistant", text: "I cannot confirm the write." }]) });
  await assert.rejects(turn({ ...base, assistantTools: { catalog: () => [], execute: async () => ({}) }, agentTools: { builtin: [], extra: [{ wire: "custom_write", execute: async () => { throw Object.assign(Error("token=secret"), { category: "network", retryable: true }); } }] } }), /unknown/);
});

test("actual Prime adapter preserves external approval as awaiting approval and gives unknown/error precedence", async () => {
  for (const value of [
    { status: "approval_required", message: "Approve at the destination." },
    { effectStatus: "awaiting-external-approval", message: "The destination is waiting." },
  ]) {
    const turn = createPrimeTurn(".", { spawn: runner([
      { ...call("external-approval", "custom_buy") },
      { kind: "assistant", text: "The purchase is waiting for external approval." },
    ]) });
    const result = await turn({ ...base, assistantTools: { catalog: () => [] }, agentTools: { builtin: [], extra: [{
      wire: "custom_buy", execute: async () => value,
    }] } });
    assert.equal(result.receipts[0].status, "awaiting-approval");
    assert.equal(result.receipts[0].category, "approval");
    assert.match(result.receipts[0].reason, /destination/);
  }
  const unknownTurn = createPrimeTurn(".", { spawn: runner([
    { ...call("external-unknown", "custom_buy") },
    { kind: "assistant", text: "The purchase outcome is not confirmed." },
  ]) });
  await assert.rejects(unknownTurn({ ...base, assistantTools: { catalog: () => [] }, agentTools: { builtin: [], extra: [{
    wire: "custom_buy", execute: async () => ({ status: "approval_required", effectStatus: "unknown" }),
  }] } }), /unknown/);
  const failedTurn = createPrimeTurn(".", { spawn: runner([
    { ...call("external-failed", "custom_buy") },
    { kind: "assistant", text: "The purchase was rejected." },
  ]) });
  const failedResult = await failedTurn({ ...base, assistantTools: { catalog: () => [] }, agentTools: { builtin: [], extra: [{
    wire: "custom_buy", execute: async () => ({ status: "approval_required", effectStatus: "failed", error: "provider rejected" }),
  }] } });
  assert.equal(failedResult.receipts[0].status, "failed");
});

test("actual adapter binds read recovery to completed evidence and stops a second loop",async()=>{
  const packets=[];let reads=0;
  const turn=createPrimeTurn(".",{spawn:runner([call("a"),call("b"),call("c"),call("d"),call("e"),call("not-executed")],packets)});
  await assert.rejects(turn({...base,assistantTools:{catalog:()=>[{name:"workspace.snapshot"}],execute:()=>{reads++;return {revision:"unchanged"};}}}),/repeated unverified/);
  assert.equal(reads,5);
  assert.equal(packets.filter(p=>p.result?.recovery==="validated_read_checkpoint").length,1);
});

test("untrusted custom readOnly annotations never authorize read recovery",async()=>{
  const turn=createPrimeTurn(".",{spawn:runner([call("a","custom"),call("b","custom"),call("c","custom")])});
  await assert.rejects(turn({...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra:[{wire:"custom",readOnly:true,annotations:{readOnlyHint:true},execute:()=>"same"}]}}),/repeated unverified/);
});

test("host browser read-open-read sequence is accepted while same-page duplicate effects replay once",async()=>{
  const packets=[];let executions=0;
  const extra=[{wire:"browser_read",host:"desktop-browser",trustedReadOnly:true,identity:()=>({page:"one",pageEpoch:1}),execute:()=>({page:"one"})},
    {wire:"browser_open",host:"desktop-browser",trustedReadOnly:true,identity:args=>({page:"one",pageEpoch:1,target:args.url}),execute:()=>({page:"two"})},
    {wire:"browser_click",host:"desktop-browser",trustedReadOnly:false,identity:()=>({page:"two",pageEpoch:2,elementId:"1"}),execute:()=>{executions++;return "clicked";}}];
  const turn=createPrimeTurn(".",{spawn:runner([
    call("read-1","browser_read"),call("open-1","browser_open"),{...call("read-2","browser_read"),arguments:{}},
    call("click-1","browser_click"),call("click-1","browser_click"),{kind:"assistant",text:"done"}],packets)});
  const result=await turn({...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra}});
  assert.equal(result.text,"done");
  assert.equal(executions,1);
  assert.equal(packets.filter(packet=>packet.result==="clicked").length,2);
});

test("host browser identity change rejects a reused call id across pages",async()=>{
  let page=0;
  const extra=[{wire:"browser_click",host:"desktop-browser",trustedReadOnly:false,identity:()=>({page:++page,elementId:"1"}),execute:()=>"clicked"}];
  const turn=createPrimeTurn(".",{spawn:runner([call("same","browser_click"),call("same","browser_click")])});
  await assert.rejects(turn({...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra}}),/reused for a different request/);
});

test("terminal unknown receipt is saved after pending asynchronous progress before rejection",async()=>{
  const saved=[];let toolCalls=0;
  const turn=createPrimeAgent({requestTimeoutSeconds:1,spawn:runner([call("a")])});
  let error;
  try{await turn({...base,tools:[{name:"workspace_snapshot"}],onProgress:async snapshot=>{
    if(snapshot.receipts[0]?.state==="requested")await new Promise(resolve=>setTimeout(resolve,1400));
    saved.push(snapshot);
  },execute:()=>{toolCalls++;return "must not execute";}});}catch(e){error=e;}
  assert.match(error.message,/idle progress timeout/);
  assert.equal(toolCalls,0);
  assert.equal(saved.at(-1).receipts[0].state,"unknown");
  assert.deepEqual(error.primeProgress,saved.at(-1));
});

test("late callback completion cannot replace an unknown receipt",async()=>{
  const saved=[];let release;
  const turn=createPrimeAgent({requestTimeoutSeconds:1,spawn:runner([call("a")])});
  await assert.rejects(turn({...base,tools:[{name:"workspace_snapshot"}],onProgress:s=>saved.push(s),execute:()=>new Promise(resolve=>{release=resolve;})}),/idle progress timeout/);
  release("late completion");await new Promise(resolve=>setImmediate(resolve));
  assert.equal(saved.at(-1).receipts[0].state,"unknown");
});

test("uncertain write is blocked with a new call ID after reopening Desktop and reading the failure",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"prime-restart-journal-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  let writes=0;
  const assistantTools={catalog:()=>[]};
  const agentContext=()=>({agent:{id:"writer",name:"Writer"},system:"Scoped writer",builtin:[],extra:[{wire:"write",execute:()=>{writes++;throw Error("connection lost after write");}}]});
  const engine={connect:async()=>({endpoint:base.endpoint,model:base.model})};
  const makeChat=id=>{
    const run=createPrimeTurn(".",{spawn:runner([call(id,"write"),{kind:"assistant",text:"Should not complete"}])});
    return createChat({...openStore(dir),engine,agentContext,primeTurn:input=>run({...input,assistantTools})});
  };
  let chat=makeChat("first");const {id}=await chat("new");
  openStore(dir).updateState(state=>{state.conversations[0].agentId="writer";});
  chat=makeChat("first");
  await assert.rejects(chat("send",{id,text:"Perform the approved write"}),/unknown/);
  assert.equal(writes,1);
  chat=makeChat("different-id");
  await chat("markRead",{id});
  assert.equal(openStore(dir).getState().conversations[0].messages.at(-1).primeProgress.receipts[0].state,"unknown");
  await assert.rejects(chat("send",{id,text:"Retry that operation"}),/unconfirmed prior outcome/);
  assert.equal(writes,1);
  assert.equal(Object.values(openStore(dir).getState().primeToolJournal)[0].state,"unknown");
});

test("persisted requested reservation blocks a new conversation after restart",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"prime-interrupted-reservation-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const identity=require("node:crypto").createHash("sha256").update(JSON.stringify(["write",{}])).digest("hex");
  const store=openStore(dir);
  store.updateState(state=>{state.primeToolJournal={[identity]:{identity,name:"write",callId:"old",runId:"old-run",state:"requested"}};});
  let writes=0;
  const run=createPrimeTurn(".",{spawn:runner([call("new","write")])});
  const currentStore=openStore(dir);
  const chat=createChat({...currentStore,engine:{connect:async()=>({endpoint:base.endpoint,model:base.model})},agentContext:()=>({agent:{id:"writer",name:"Writer"},system:"Writer",builtin:[],extra:[{wire:"write",execute:()=>{writes++;return "done";}}]}),primeTurn:input=>run({...input,assistantTools:{catalog:()=>[]}})});
  const {id}=await chat("new");
  currentStore.updateState(state=>{state.conversations[0].agentId="writer";});
  await assert.rejects(chat("send",{id,text:"Write"}),/unconfirmed prior outcome/);
  assert.equal(writes,0);
  assert.equal(openStore(dir).getState().primeToolJournal[identity].state,"unknown");
});

test("a completed write with another call ID cannot repeat before the turn commits",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"prime-completed-reservation-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const store=openStore(dir);let writes=0;
  const run=createPrimeTurn(".",{spawn:runner([call("first","write"),call("repeat","write")])});
  const chat=createChat({...store,engine:{connect:async()=>({endpoint:base.endpoint,model:base.model})},
    agentContext:()=>({agent:{id:"writer",name:"Writer"},system:"Writer",builtin:[],extra:[{wire:"write",execute:()=>{writes++;return "saved";}}]}),
    primeTurn:input=>run({...input,assistantTools:{catalog:()=>[]}})});
  const {id}=await chat("new");store.updateState(state=>{state.conversations[0].agentId="writer";});
  await assert.rejects(chat("send",{id,text:"Save once"}),/unfinished turn/);
  assert.equal(writes,1);
  assert.equal(Object.values(openStore(dir).getState().primeToolJournal)[0].state,"completed");
});

test("room turn commits its tool receipts and releases completed reservations atomically",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"prime-room-journal-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const store=openStore(dir);let writes=0;
  store.updateState(state=>{
    state.workspace={agents:[{id:"a",name:"Mira"}]};state.roomLibrary={rooms:[{id:"r",name:"Room",memberAgentIds:["a"]}],pages:[]};
    state.conversations=[{id:"room",roomId:"r",messages:[]}];
  });
  const run=createPrimeTurn(".",{spawn:runner([call("write","write"),{kind:"assistant",text:"Saved the change."}])});
  const turns=createRoomTurns({...store,runner:async(_signal,agent,opts)=>{
    if(!opts?.tools)return {complete:async()=>"No presentation needed"};
    const model={commitProgress:state=>persistence.commitRoomRun(state,model.lastPrimeRunId),complete:async()=>{
      const turn=await persistence.runRoomPrime({store,run,conversationId:opts.conversationId,agentId:agent.id,input:{...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra:[{wire:"write",execute:()=>{writes++;return "done";}}]}}});
      model.lastPrimeRunId=turn.runId;model.lastPrimeProgress=turn.progress;model.lastToolReceipts=turn.receipts;
      assert.equal(Object.values(openStore(dir).getState().primeToolJournal)[0].state,"completed");
      return turn.text;
    }};return model;
  }});
  await turns.send("room","Save once");
  const final=openStore(dir).getState();
  assert.equal(writes,1);assert.equal(Object.keys(final.primeToolJournal).length,0);
  assert.equal(Object.keys(final.primeRoomRuns).length,0);
  assert.equal(final.conversations[0].messages.length,2);
  assert.equal(final.conversations[0].messages[1].primeProgress.receipts[0].state,"completed");
});

test("room Prime persists host-observed activity with agent identity and safe source", async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"prime-room-activity-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const store=openStore(dir);
  store.updateState(state=>{state.conversations=[{id:"room",roomId:"r",messages:[]}];});
  const seen=[];
  const run=async ({activityRunId,onToolActivity})=>{
    await onToolActivity({id:"search-1",runId:activityRunId,name:"web.search",status:"started",source:{query:"latest news",secret:"example-do-not-store"},arguments:{token:"no"}});
    await onToolActivity({id:"search-1",runId:activityRunId,name:"web.search",status:"completed",source:{query:"latest news"},output:"private result"});
    return {text:"Room answer",progress:{status:"completed",receipts:[]},receipts:[]};
  };
  await persistence.runRoomPrime({store,run,conversationId:"room",agentId:"writer",agentName:"Writer",input:{...base},notifyActivity:(_id,event)=>seen.push(event)});
  const trail=store.getState().conversations[0].activityTrail;
  assert.equal(trail.length,1);
  assert.equal(trail[0].status,"completed");
  assert.equal(trail[0].agentId,"writer");
  assert.equal(trail[0].agentName,"Writer");
  assert.deepEqual(trail[0].source,{query:"latest news"});
  assert.equal(Object.hasOwn(trail[0],"arguments"),false);
  assert.equal(Object.hasOwn(trail[0],"output"),false);
  assert.deepEqual(seen.map(event=>event.status),["started","completed"]);
});

test("room completed effect stays reserved if the enclosing room reply never commits",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"prime-room-crash-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const store=openStore(dir);store.updateState(state=>{state.conversations=[{id:"room",roomId:"r",messages:[]}];});
  const run=createPrimeTurn(".",{spawn:runner([call("write","write"),{kind:"assistant",text:"Saved."}])});
  await persistence.runRoomPrime({store,run,conversationId:"room",agentId:"a",input:{...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra:[{wire:"write",execute:()=>"done"}]}}});
  createChat({...openStore(dir)});
  const reopened=openStore(dir),state=reopened.getState();
  assert.equal(Object.values(state.primeToolJournal)[0].state,"completed");
  assert.equal(state.conversations[0].messages.at(-1).primeProgress.receipts[0].state,"completed");
  assert.throws(()=>reopened.updateState(next=>persistence.reserveTool(next,"new-run",{identity:Object.keys(state.primeToolJournal)[0],name:"write",callId:"new"})),/unfinished turn/);
  const receipt=state.conversations[0].messages.at(-1).toolReceipts[0];
  const chat=createChat({...reopened});
  await assert.rejects(chat("acknowledgePrimeOutcome",{id:"room",identity:receipt.identity,callId:"stale",outcome:"completed"}),/changed/);
  await chat("acknowledgePrimeOutcome",{id:"room",identity:receipt.identity,callId:receipt.callId,outcome:"completed"});
  const acknowledged=openStore(dir).getState();
  assert.equal(Object.keys(acknowledged.primeToolJournal).length,0);
  assert.equal(acknowledged.conversations[0].messages.at(-1).primeOutcome.confirmedBy,"user");
});

test("returned failed read results do not authorize recovery",async()=>{
  const packets=[];
  const turn=createPrimeTurn(".",{spawn:runner([call("a"),call("b"),call("c")],packets)});
  let error;
  try{await turn({...base,assistantTools:{catalog:()=>[{name:"workspace.snapshot"}],execute:()=>({effectStatus:"failed"})}});}catch(e){error=e;}
  assert.match(error.message,/repeated unverified/);
  assert.ok(error.primeProgress.receipts.every(r=>r.state==="failed"));
  assert.equal(packets.some(p=>p.result?.recovery),false);
});

test("canonical operation identity ignores object key ordering",async()=>{
  const ids=[];
  const turn=createPrimeAgent({spawn:runner([{...call("a","write"),arguments:{a:1,b:2}},{...call("b","write"),arguments:{b:2,a:1}}])});
  await assert.rejects(turn({...base,tools:[{name:"write"}],reserveTool:request=>{ids.push(request.identity);if(ids.length>1)throw Error("held");},execute:()=>"saved"}),/held/);
  assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);
  const legacy=require("node:crypto").createHash("sha256").update(JSON.stringify(["write",{a:1,b:2}])).digest("hex");
  assert.equal(ids[0],legacy);
  await assert.rejects(createPrimeAgent({spawn:()=>{throw Error("must not spawn");}})({...base,tools:[{name:"same"},{name:"same"}]}),/Duplicate Prime tool/);
});

test("hosted inference interrupted by restart has no Prime receipt",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"prime-unrelated-restart-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const store=openStore(dir);store.updateState(state=>{state.conversations=[{id:"hosted",messages:[],inFlight:{text:"hello"}}];});
  createChat({...openStore(dir)});
  const chat=openStore(dir).getState().conversations[0];
  assert.equal(chat.messages.length,0);assert.match(chat.lastFailure.error,/restarted/);
});

test("a later room member failure exposes prior completed receipts immediately",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"prime-room-later-failure-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const store=openStore(dir);let writes=0;
  store.updateState(state=>{
    state.workspace={agents:[{id:"a",name:"Mira"},{id:"b",name:"Orbit"}]};
    state.roomLibrary={rooms:[{id:"r",name:"Room",memberAgentIds:["a","b"]}],pages:[]};
    state.conversations=[{id:"room",roomId:"r",messages:[]}];
  });
  const run=createPrimeTurn(".",{spawn:runner([call("write","write"),{kind:"assistant",text:"Saved once."}])});
  const turns=createRoomTurns({...store,runner:async(_signal,agent,opts)=>{
    if(!opts?.tools)return {complete:async()=>"No presentation"};
    if(agent.id==="b")return {complete:async()=>{throw Error("second member failed");}};
    return {complete:async()=>{
      const turn=await persistence.runRoomPrime({store,run,conversationId:"room",agentId:"a",input:{...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra:[{wire:"write",execute:()=>{writes++;return "done";}}]}}});
      return turn.text;
    }};
  }});
  await assert.rejects(turns.send("room","Save once"),/second member/);
  const state=store.getState(),held=Object.values(state.primeToolJournal)[0];
  assert.equal(writes,1);assert.equal(held.state,"completed");
  const message=state.conversations[0].messages.find(m=>m.kind==="prime-room-receipt");
  assert.match(message.content,/Saved once/);
  assert.equal(message.toolReceipts[0].identity,held.identity);
  // Restart preserves the immediately published receipt without posting it twice.
  createChat({...openStore(dir)});
  const restarted=openStore(dir);
  assert.equal(restarted.getState().conversations[0].messages.filter(m=>m.kind==="prime-room-receipt").length,1);
  assert.equal(Object.values(restarted.getState().primeToolJournal)[0].state,"completed");
  restarted.updateState(next=>persistence.acknowledgeOutcome(next,next.conversations[0],{identity:held.identity,callId:held.callId,outcome:"completed"}));
  assert.equal(Object.keys(restarted.getState().primeToolJournal).length,0);
  assert.equal(writes,1);
});

test("the host permits one verified repeated read only for the discovered read target",async()=>{
  const {createToolDiscovery}=require("../src/tool-discovery.cjs");
  const {tools:extra}=createToolDiscovery(["read","write","other"].map(wire=>({
    wire,label:wire,trustedReadOnly:wire==="read",execute:async()=>({value:"same"})
  })),2);
  for (const target of ["read","write"]) {
    const packets=[],claims=[];
    const events=["a","b","c"].map(id=>({...call(id,"tools_call"),arguments:{tool:target,arguments:{}}}));
    const turn=createPrimeTurn(".",{spawn:runner([...events,{kind:"assistant",text:"done"}],packets)});
    const reply=turn({...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra},reserveTool:e=>claims.push(e.readOnly)});
    if(target==="read")await reply;
    else await assert.rejects(reply,/repeated unverified/);
    assert.deepEqual(claims,[target==="read",target==="read",target==="read"]);
    assert.equal(packets.filter(p=>p.result?.recovery==="validated_read_checkpoint").length,target==="read"?1:0);
  }
});
