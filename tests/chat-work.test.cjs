"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const { randomUUID }=require("node:crypto");
const { createChatWork }=require("../src/chat-work.cjs");
const { createChat }=require("../src/chat.cjs");
const { createScheduledChatSender }=require("../src/scheduled-chat.cjs");
const { createChatSchedules }=require("../src/chat-schedules.cjs");
const { openStore }=require("../src/store.cjs");
const fs=require("node:fs"), path=require("node:path"), os=require("node:os");

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"agora-followup-"));
  const store=openStore(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  store.updateState(s=>{
    s.settings={provider:"library",model:"test"};
    s.agentRuntime="prime";
    s.conversations=["one","two"].map(id=>({id,title:id,messages:[]}));
  });
  const replies=[], calls=[];
  const deps={ ...store, beginLocal:async()=>({config:{endpoint:"http://127.0.0.1:1/v1",model:"fixture"},release(){}}),
    primeTurn:async input=>{
      calls.push(input.messages.at(-1).content);
      return new Promise((resolve,reject)=>{
        input.signal.addEventListener("abort",()=>reject(Error("stopped")),{once:true});
        replies.push((text="Done",receipts=[])=>resolve({text,receipts}));
      });
    },
  };
  const chat=createChat(deps);
  const work=createChatWork({...store,send:chat});
  const ask=(action,input={})=>work(action,{id:"one",...input});
  const queue=async (text,requestId=randomUUID())=>ask("queue",{text,requestId,parentId:(await ask("work")).running.id});
  return {store,calls,replies,chat,work,ask,queue};
}
async function until(fn) {
  for(let step=0;step<100;step++){
    if(await fn())return;
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.fail("Timed out waiting for the fixture");
}

test("chat stays available, queued edits are scoped and only the latest revision runs once",async t=>{
  const f=fixture(t);
  const answer=f.ask("send",{text:"Prepare the report"});
  await until(()=>f.replies.length);
  const key=randomUUID();
  const {queued:[row]}=await f.queue("Make it shorter",key);
  assert.equal((await f.queue("Make it shorter",key)).queued.length,1);
  assert.equal((await f.work("work",{id:"two"})).queued.length,0);
  const edit={taskId:row.id,revision:1,text:"Use exactly three bullets"};
  await f.ask("editQueued",edit);
  await assert.rejects(f.ask("editQueued",edit),/changed/);
  await assert.rejects(f.work("discardQueued",{id:"two",...edit}),/changed/);
  assert.equal(f.calls.length,1);
  f.replies[0]();await answer;
  await until(()=>f.replies.length===2);
  assert.match(f.calls[1],/exactly three/);
  await assert.rejects(f.ask("editQueued",{...edit,revision:3}),/already started/);
  f.replies[1]("Saved three bullets");
  await until(async()=>!(await f.ask("work")).running);
  assert.equal((await f.ask("work")).queued.length,0);
  assert.equal((await f.ask("get")).messages.at(-1).content,"Saved three bullets");
});

test("ordinary room replies release one queued follow-up only after every member finished cleanly",async t=>{
  for (const outcome of ["clean","failed","unknown","pending","offer","plan","unrelated"]) {
    const {store}=fixture(t);
    store.updateState(s=>{s.conversations[0].roomId="team";});
    const calls=[];
    let done;
    const ready=new Promise(resolve=>{done=resolve;});
    const work=createChatWork({...store,send:async(action,{text})=>{
      assert.equal(action,"send");
      calls.push(text);
      if(calls.length===1)await ready;
      store.updateState(s=>{
        const row=s.conversations[0];
        const first={role:"assistant",kind:"room-agent-reply",agentId:"a",content:"First answer"};
        const second={...first,agentId:"b",content:"Second answer"};
        first.toolReceipts=[{status:["failed","unknown","pending"].includes(outcome)?outcome:"completed"}];
        if(outcome==="offer")first.scheduleOffer={};
        if(outcome==="plan")second.kind="room-plan";
        row.messages.push({role:"user",content:text,created:new Date().toISOString()},first,second);
        if(outcome==="unrelated")row.messages.push({role:"assistant",kind:"room-peer-approval"});
      });
    }});
    const sending=work("send",{id:"one",text:"Compare"});
    const parentId=(await work("work",{id:"one"})).running.id;
    await work("queue",{id:"one",text:"Summarize",requestId:randomUUID(),parentId});
    done();
    await sending;
    await until(async()=>!(await work("work",{id:"one"})).running);
    const status=await work("work",{id:"one"});
    assert.deepEqual(calls,outcome==="clean"?["Compare","Summarize"]:["Compare"],outcome);
    assert.deepEqual(status.queued.map(x=>x.state),outcome==="clean"?[]:["review"],outcome);
  }
});

test("changing model destination, pending approval or an uncertain action holds the queue for review",async t=>{
  for(const reason of ["provider","approval","unknown"]) {
    const f=fixture(t);
    const running=f.ask("send",{text:"Prepare notes"});
    await until(()=>f.replies.length);
    await f.queue("Summarize the draft");
    if(reason==="provider") f.store.updateState(s=>{s.settings.provider="openai";});
    if(reason==="approval") f.store.updateState(s=>{s.mcpConnectors={pending:[{conversationId:"one",status:"waiting"}]};});
    f.replies[0]("Prepared",reason==="unknown"?[{name:"external",status:"unknown"}]:[]);
    await running;
    assert.equal((await f.ask("work")).queued[0].state,"review",reason);
    assert.equal(f.calls.length,1);
  }
});

test("restart never replays a saved or interrupted follow-up, and a stale stop cannot stop a new turn",async t=>{
  const f=fixture(t);
  const first=f.ask("send",{text:"Research"});
  await until(()=>f.replies.length);
  const {running}=await f.queue("Summarize");
  await f.queue("Make a checklist");
  f.replies[0]();await first;
  await until(()=>f.replies.length===2);
  assert.equal((await f.ask("cancel",{taskId:running.id})).cancelled,false);
  const reloaded=createChatWork({...f.store,send:()=>assert.fail("replayed")});
  assert.deepEqual((await reloaded("work",{id:"one"})).queued.map(x=>x.state),["uncertain","review"]);
  await f.ask("cancel",{taskId:(await f.ask("work")).running.id});
  await until(async()=>!(await f.ask("work")).running);
  assert.equal(f.calls.length,2);
});

test("scheduled Stop reaches the exact live model request and preserves recurrence",async t=>{
  const f=fixture(t);
  f.store.updateState(s=>{s.chatSchedules=[{id:"daily",revision:1,enabled:true,conversationId:"one",kind:"interval",intervalMinutes:60,prompt:"Prepare summary",next:Date.now()+3600000,history:[]}];});
  const schedules=createChatSchedules({...f.store,send:createScheduledChatSender({chat:f.chat,store:f.store,usage:{run:(_source,fn)=>fn()}})});
  const started=schedules.rpc("runNow",{id:"daily",requestId:randomUUID(),expectedRevision:1});
  await until(()=>f.replies.length);
  const runId=f.store.getState().chatSchedules[0].lastRun.runId;
  await schedules.rpc("stopRun",{id:"daily",runId});
  await started;
  const after=f.store.getState();
  assert.equal(after.chatSchedules[0].enabled,true);
  assert.equal(after.chatSchedules[0].lastRun.result,"cancelled");
  assert.equal(after.conversations[0].messages.length,0);
});

test("an ambiguous return after a queued send is held with its original text",async t=>{
  const f=fixture(t);
  const flow=createChatWork({...f.store,send:(op,input)=>input.text==="second"?Promise.resolve({}):f.chat(op,input)});
  const first=flow("send",{id:"one",text:"first"});
  await until(()=>f.replies.length);
  const owner=(await flow("work",{id:"one"})).running;
  for(const text of ["second","third"])await flow("queue",{id:"one",parentId:owner.id,requestId:randomUUID(),text});
  f.replies[0]();await first;
  await until(async()=>!(await flow("work",{id:"one"})).running);
  assert.deepEqual((await flow("work",{id:"one"})).queued.map(r=>[r.text,r.state]),[["second","uncertain"],["third","review"]]);
});

test("three contextual starters use saved metadata, never import account contents",async t=>{
  const f=fixture(t);
  const {starterChoices}=await import("../ui/chat-starters.js");
  const empty=await f.ask("get");
  assert.equal(starterChoices({chat:empty}).length,3);
  f.store.updateState(s=>{s.connections={records:["gmail","googlecalendar"].map(provider=>({provenance:{provider},data:"Never copy this"}))};});
  const chat=await f.ask("get");
  assert.equal(chat.starters.calendar,true);
  assert.deepEqual(starterChoices({chat}).map(x=>x.label),["Prepare meeting brief","Draft a reply","Checklist from source"]);
  assert.equal(starterChoices({chat,hosted:true}).some(x=>x.source),false);
  assert.equal(starterChoices({chat:{...chat,githubRepo:{id:"repo"}}})[0].label,"Find blockers");
  assert(!JSON.stringify(chat.starters).includes("Never copy"));
  assert.equal(f.calls.length,0);
});

test("opening an edit holds the original request across completion and preserves the new text for review",async t=>{
  const f=fixture(t);
  const answer=f.ask("send",{text:"Write an outline"});
  await until(()=>f.replies.length);
  const {queued:[row]}=await f.queue("Old follow-up");
  await f.queue("Dependent request");
  const hold=await f.ask("beginQueuedEdit",{taskId:row.id,revision:row.revision});
  f.replies[0]();await answer;
  const changed=await f.ask("editQueued",{taskId:row.id,revision:hold.queued[0].revision,text:"New follow-up"});
  assert.deepEqual(changed.queued.map(item=>item.state),["review","review"]);
  assert.equal(changed.queued[0].text,"New follow-up");
  assert.equal(f.calls.length,1);
});

test("a watch and a revised draft survive reopening together without reusing the original approval",async t=>{
  const {createFollowUpActions}=require("../src/follow-up-actions.cjs");
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"agora-watch-draft-"));
  let store=openStore(dir), sends=0;
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const next="2031-05-04T12:15:00.000Z";
  store.updateState(s=>{
    s.conversations=[{id:"one",title:"Review",githubRepo:{selectionId:"repo",repo:{id:2,fullName:"org/repo"},account:{id:9}},
      messages:[{role:"assistant",content:"A draft",privateWork:true,followUpDraft:"Private body"}]}];
    s.agentScans=[{id:"watch",conversationId:"one",enabled:true,prompt:"Check updates",intervalMinutes:15,
      next,sources:[{url:"https://example.org/news"}]}];
  });
  const open=()=>createFollowUpActions({...store,
    prepare:async p=>({provider:p.provider,action:"comment",targetLabel:"org/repo#3",body:p.body}),
    dispatch:async()=>{sends++;assert.fail("No delivery expected");}});
  let act=open();
  const status=()=>createChatWork({...store,send:()=>assert.fail("No model for status")})("work",{id:"one"});
  const draftId=(await status()).drafts[0].id;
  const target={conversationId:"one",draftId,revision:1,targetKey:"github",number:3};
  const {preview}=await act("preview",target);
  const first=await status();
  assert.equal(first.drafts[0].state,"preview");
  assert.equal(first.scans[0].next,next);
  assert.doesNotMatch(JSON.stringify(first),/Private body/);
  await act("save",{...target,body:"New private text"});
  store.close();store=openStore(dir);
  act=open();
  const reopened=await status();
  assert.deepEqual(reopened.scans,first.scans);
  assert.deepEqual(reopened.drafts,[{id:draftId,revision:2,state:"draft"}]);
  await assert.rejects(act("approve",{...target,previewId:preview.id}),/draft changed/);
  await assert.rejects(act("approve",{...target,revision:2,previewId:preview.id}),/expired or changed/);
  assert.equal(sends,0);
});
