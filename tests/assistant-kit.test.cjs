"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {openStore}=require("../src/store.cjs");
const {createProactive,readConnected,appendUpdate,judge}=require("../src/proactive.cjs");
const {createPersonalAgents}=require("../src/personal-agents.cjs");
const {dailyView}=require("../src/daily-brief.cjs");
const today=(h,m=0)=>new Date(2026,11,12,h,m);
function fixture(extra={}, options={}){
  let time=today(12),state={conversations:[],proactive:extra};
  const store={getState:()=>structuredClone(state),readState:f=>structuredClone(f(state)),updateState:f=>{
    const next=structuredClone(state),r=f(next);state=next;return r;
  },now:()=>time};
  const start=()=>createProactive({...store,readApps:async()=>[],runner:async()=>assert.fail("No inference expected"),append:appendUpdate,...options});
  return {store,start,now:t=>time=t,state:()=>state};
}
const mail=(...ids)=>({provenance:{provider:"gmail"},data:{messages:ids.map(id=>({id,subject:"Due soon"}))}});
const item=id=>({id:"gmail:"+id,kind:"review",decision:"tell",message:"A review is due."});

test("daily brief keeps rejected drafts actionable and distinguishes uncertain and confirmed retries",async()=>{
  const f=fixture({});
  f.store.updateState(s=>{s.conversations=[{id:"one",title:"Team",messages:[
    {privateWork:true,draftId:"draft",followUpDraft:"private contents"},
  ],actionReceipts:[{draftId:"draft",status:"rejected"}]}];});
  const p=f.start();
  const rejected=await p.rpc("preview");
  assert.deepEqual(rejected.tasks.map(t=>[t.kind,t.chatId]),[["Needs you","one"]]);
  assert.match(rejected.message,/Review a draft/);
  assert.doesNotMatch(rejected.message,/private contents/);
  for(const status of ["sending","unconfirmed","unknown","confirmed"]){
    f.store.updateState(s=>{s.conversations[0].actionReceipts.push({draftId:"draft",status});});
    const view=await p.rpc("preview");
    assert.doesNotMatch(view.message,/Review a draft|private contents/);
    assert.deepEqual(view.tasks.map(t=>t.kind),status==="confirmed"?[]:["Outcome unknown"],status);
  }
});

test("local preview highlights pending work without mutating state, reading accounts or pre-approving it",async()=>{
  const f=fixture({}, {readApps:()=>assert.fail("No account reads")});
  const p=f.start();
  f.store.updateState(s=>{
    s.conversations=[{id:"room",title:"Inbox",messages:[
      {kind:"room-plan",plan:{id:"a",status:"proposed",objective:"Private title",revision:1}},
      {privateWork:true,draftId:"d",followUpDraft:"Private body"},
    ]}];
    s.workspace={tasks:[{title:"Not yet",dueAt:today(75).toISOString()},{title:"Prepare slides",dueAt:today(13).toISOString()}]};
    s.notes=[{title:"Not yesterday",updated:today(11).toISOString()}];
    s.connections={records:[{provenance:{provider:"googlecalendar"},data:{events:[
      {id:"1",title:"Design review",start:today(16).toISOString()},
      {id:"2",title:"Call https://example.org/path?code=765432",start:today(36).toISOString()},
      {id:"3",title:"Already cancelled",status:"cancelled",start:today(17).toISOString()}]}}]};
  });
  const before=f.store.getState(),view=await p.rpc("preview");
  assert.equal(view.total,3);assert.equal(view.tasks[0].title,"Prepare slides");
  assert.equal(view.tasks.filter(r=>r.chatId==="room").length,2);
  assert.equal(view.calendar.length,2);assert.equal(view.calendar[1].tomorrow,true);
  assert.match(view.message,/Design review/);
  assert.doesNotMatch(JSON.stringify(view),/Private|Not yet|https|765432|Not yesterday|Already cancelled/);
  assert.deepEqual(f.store.getState(),before);
  assert.equal((await p.run()).skipped,"off");
  await assert.rejects(p.rpc("runNow",{revision:0}),/Enable/);
  await assert.rejects(p.rpc("configure",{enabled:true}),/sources/);
});

test("brief and due follow-up commit together once across SQLite restart, even if the notification fails",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"agora-brief-"));
  let store=openStore(dir),clock=today(8);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  store.updateState(s=>{s.proactive={enabled:true,providers:["gmail"],briefing:true,briefHour:9,followUps:[
    {source:"Gmail",id:"gmail:1",dueAt:today(9).toISOString(),message:"Prepare the report."},
    {source:"Gmail",id:"gmail:2",dueAt:today(14).toISOString(),message:"Check the minutes."}]};});
  const start=()=>createProactive({...store,readApps:async()=>[],append:appendUpdate,deliver:()=>{throw Error("Notifications unavailable");},now:()=>clock});
  const first=start();
  await first.run();assert.equal(store.getState().proactive.briefDay,undefined);
  clock=today(9);await first.run();
  store.close();store=openStore(dir);
  const next=start();await next.run();
  const inbox=()=>store.getState().conversations.find(c=>c.agentInbox);
  assert.equal(inbox().messages.length,1);assert.equal(inbox().messages[0].privateWork,true);
  assert.match(inbox().messages[0].content,/Prepare the report/);
  assert.equal(store.getState().proactive.followUps.length,1);
  clock=today(14);await next.run();assert.equal(inbox().messages.length,2);
  assert.equal(inbox().messages[1].content,"Check the minutes.");
});

test("checks include only selected readable apps, surface partial reads, and respect cadence and stale settings",async()=>{
  let reads=[];
  const managed={snapshot:async()=>({providers:[
    {id:"gmail",connected:true},{id:"slack",connected:true},{id:"googlecalendar",connected:true,canRead:false},
    {id:"outlook",connected:true}]}),
    events:async id=>{reads.push(id);return {events:[]};},read:async id=>{reads.push(id);if(id==="outlook")throw Error("Private error");return mail();}};
  const f=fixture({}, {readApps:(...args)=>readConnected(managed,...args)}),p=f.start();
  await p.rpc("configure",{enabled:true,providers:["gmail","outlook","googlecalendar"],intervalMinutes:60,revision:0});
  await p.run();assert.deepEqual(reads,["gmail","outlook"]);assert.deepEqual(p.snapshot().lastResult.failed,["outlook"]);
  assert.deepEqual(p.snapshot().lastResult.checkedSources,["gmail"]);
  f.now(today(12,50));assert.equal((await p.run()).skipped,"interval");
  await assert.rejects(p.rpc("configure",{revision:0,providers:["slack"]}),/changed/);
  await assert.rejects(p.rpc("configure",{providers:["other"]}),/listed/);
  await assert.rejects(p.rpc("configure",{intervalMinutes:0}),/interval/);
  f.now(today(13));await p.run();assert.equal(reads.length,4);
  await p.rpc("configure",{enabled:false,revision:1});await p.run();assert.equal(reads.length,4);
});

test("turning off checks during a read prevents inference, delivery, and subsequent source reads",async()=>{
  let resolve,started;
  const wait=new Promise(r=>resolve=r),first=new Promise(r=>started=r),reads=[];
  const managed={snapshot:async()=>({providers:[{id:"gmail",connected:true},{id:"outlook",connected:true}]}),
    read:async id=>{reads.push(id);started();await wait;return mail("a");}};
  const f=fixture({enabled:true},{readApps:(...args)=>readConnected(managed,...args)}),p=f.start();
  const pending=p.run();await first;
  assert.equal((await p.run()).skipped,"busy");
  await p.rpc("configure",{enabled:false});resolve();
  assert.equal((await pending).skipped,"changed");assert.deepEqual(reads,["gmail"]);
  assert.equal(f.state().proactive.seen,undefined);assert.equal(f.state().conversations.length,0);
});

test("bad or omitted verdicts are retried, silence is respected, and no item is posted twice",async()=>{
  let responses=["invalid",JSON.stringify({items:[item("a"),item("a"),{...item("b"),decision:"invalid"}]}),
    JSON.stringify({items:[{...item("b"),decision:"silent"}]})];
  const f=fixture({enabled:true},{readApps:async()=>[mail("a","b")],runner:async()=>({complete:async()=>responses.shift()})});
  const p=f.start();
  await p.run();assert.equal(p.snapshot().lastResult.unclassified,2);
  f.now(today(13));await p.run();assert.deepEqual(f.state().proactive.seen,["gmail:a"]);
  f.now(today(14));await p.run();assert.equal(p.snapshot().lastResult.silent,1);
  assert.equal(f.state().conversations[0].messages.length,1);
});

test("outside text and model replies cannot inject links, codes or sender addresses into update labels",()=>{
  const [update]=judge(JSON.stringify({items:[{...item("a"),message:"Call 555-777-9862 or use https://example.com/123456",kind:"token: abcde"}]}),
    [{id:"gmail:a",source:"Gmail",text:"From: fake@example.org"}],[]);
  assert.doesNotMatch(JSON.stringify(update),/555|https|example|abcde/);
  assert.equal(update.kind,"update");
});

test("a Prime check-in skips an already briefed approval and surfaces a replacement even with identical count",async()=>{
  const f=fixture({briefing:true});
  const pa=createPersonalAgents(f.store);
  await pa.rpc("snapshot");
  f.store.updateState(s=>{s.mcpConnectors={pending:[{status:"waiting",id:"one",tool:"lookup",created:today(11).toISOString()}]};});
  await f.start().run();
  await pa.tick();
  const spoken=()=>f.state().conversations.flatMap(c=>c.messages).filter(m=>m.kind==="agent-check-in");
  assert.equal(spoken().length,0);
  f.store.updateState(s=>{s.mcpConnectors.pending[0].id="two";});
  f.now(today(37));await pa.tick();assert.equal(spoken().length,1);
  f.now(today(61));await pa.tick();assert.equal(spoken().length,1);
  assert.equal(dailyView(f.state(),today(61)).tasks.length,1);
});


test("an unresolved verdict survives a failed connection and clears only after successful classification",async()=>{
  let attempt=0, classify=0;
  const f=fixture({enabled:true,providers:["gmail"]},{
    readApps:async()=>++attempt===2?{records:[],failed:["gmail"]}:[mail("again")],
    runner:async()=>({complete:async()=>++classify===1?"{}":JSON.stringify({items:[item("again")]})})
  });
  const p=f.start();
  await p.run();assert.deepEqual(f.state().proactive.deferred,["gmail:again"]);
  f.now(today(13));await p.run();assert.deepEqual(p.snapshot().lastResult.failed,["gmail"]);
  assert.equal(p.snapshot().lastResult.unclassified,1);
  f.now(today(14));await p.run();assert.deepEqual(f.state().proactive.deferred,[]);
  assert.deepEqual(f.state().proactive.seen,["gmail:again"]);
  assert.equal(f.state().conversations[0].messages.length,1);
});

test("fresh setup distinguishes saved events from scheduled reads, rejects quiet brief hours and retains previous selections",async()=>{
  const checks=[];
  const p=fixture({},{
    canRead:k=>k==="outlook" || k==="slack",
    readApps:async sources=>{checks.push(sources);return [];}
  }).start();
  assert.deepEqual(p.snapshot().providers,["googlecalendar"]);
  assert.deepEqual(p.snapshot().manualOnly,["gmail","googlecalendar"]);
  await assert.rejects(p.rpc("configure",{enabled:true,providers:["googlecalendar"]}),/scheduled checks/);
  await assert.rejects(p.rpc("configure",{briefing:true,briefHour:23}),/quiet hours/);
  await p.rpc("configure",{briefing:true,briefHour:11,providers:["outlook","googlecalendar"],enabled:true});
  await p.run();assert.deepEqual(checks,[["outlook"]]);
  const old=fixture({enabled:true}),previous=old.start();
  const all=["gmail","outlook","googlecalendar","slack"];
  assert.deepEqual(previous.snapshot().providers,all);
  await previous.rpc("configure",{enabled:false});
  assert.deepEqual(old.state().proactive.providers,all);
});
