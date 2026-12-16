"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createGithubRepoWatch,repoLink,INTERVAL}=require("../src/github-repo-watch.cjs");
const {createChat}=require("../src/chat.cjs");

function harness(){
  let state={conversations:[{id:"private",messages:[],title:"Conversation"},{id:"room",roomId:"team",messages:[]}]};
  const account={id:17,login:"dev"}, repo={id:29,fullName:"studio/desk",private:true};
  let findings=[],reads=0,clock=Date.now(),signed=account,wait=null,fail=false;
  const notifications=[], opened=[];
  const deps={getState:()=>structuredClone(state),updateState:f=>{const copy=structuredClone(state),res=f(copy);state=copy;return res;},
    now:()=>clock,notify:id=>notifications.push(id),openExternal:url=>opened.push(url),
    source:{status:async()=>({account:signed}),list:async()=>({account:signed,repositories:[repo],hasMore:false}),inspect:async()=>{
      reads++;if(wait)await wait;if(fail)throw Error("offline");
      return {account:signed,repository:repo,findings,summary:"No confirmed blockers in the checked results.",limitations:["Up to 50 open items."]};
    }}};
  let app=createGithubRepoWatch(deps);
  const setup=async()=>{await app.rpc("list");await app.rpc("select",{conversationId:"private",repoId:repo.id,fullName:repo.fullName});};
  return {deps,setup,notifications,opened,repo,account,get app(){return app;},get reads(){return reads;},get state(){return state;},
    set account(v){signed=v;},set wait(v){wait=v;},set fail(v){fail=v;}, advance:()=>{clock+=INTERVAL+31000;},
    restart(){app.close();app=createGithubRepoWatch(deps);}, row:()=>state.conversations[0],
    setBlocked(yes){findings=yes?[{number:7,title:"Publish",type:"issue",reason:"Label: blocked",source:{ref:"https://github.com/studio/desk/issues/7"}}]:[];}};
}
test("select requires an offered repository, a matching account, and a private conversation",async()=>{
  const h=harness(),p={repoId:29,fullName:"studio/desk"};
  await assert.rejects(h.app.rpc("select",p),/current list/);
  await h.app.rpc("list");
  await assert.rejects(h.app.rpc("select",{...p,conversationId:"room"}),/personal conversation/);
  h.account={id:98,login:"other"};await assert.rejects(h.app.rpc("select",p),/current list/);
  assert.equal(h.reads,0);
});
test("typed watch survives restart, publishes changed sources in place once and stops",async()=>{
  const h=harness();await h.setup();
  assert.equal((await h.app.handleMessage("private","Watch this!")).messages.at(-2).role,"user");
  h.setBlocked(true);h.restart();await h.app.tick(true);
  assert.equal(h.row().messages.at(-1).kind,"github-watch-update");assert.match(h.row().messages.at(-1).content,/#7 Publish/);
  assert.equal(h.row().messages.at(-1).githubSources[0].url,"https://github.com/studio/desk/issues/7");
  const count=h.row().messages.length;
  h.restart();await h.app.tick(true);assert.equal(h.row().messages.length,count);assert.equal(h.reads,3);
  h.setBlocked(false);h.advance();await h.app.tick();assert.match(h.row().messages.at(-1).content,/No longer flagged/);
  assert.equal(h.state.conversations[1].messages.length,0);
  await h.app.handleMessage("private","stop watching");h.restart();await h.app.tick(true);assert.equal(h.reads,4);
});
test("stopping a watch cancels publication of an in-flight changed scan",async()=>{
  const h=harness();await h.setup();await h.app.handleMessage("private","watch this");h.setBlocked(true);
  let release;h.wait=new Promise(resolve=>{release=resolve;});const pending=h.app.tick(true);
  while(h.reads<2)await new Promise(resolve=>setImmediate(resolve));
  await h.app.handleMessage("private","stop watching");release();await pending;
  assert.equal(h.row().githubRepo.watch.enabled,false);assert.deepEqual(h.notifications,[]);
  assert.equal(h.row().messages.filter(m=>m.kind==="github-watch-update").length,0);
});
test("failed checks keep evidence and retry after backoff without repeated notices",async()=>{
  const h=harness();h.setBlocked(true);await h.setup();await h.app.handleMessage("private","watch this");
  h.fail=true;await h.app.tick(true);assert.ok(h.row().githubRepo.watch.lastError);
  h.restart();await h.app.tick(true);assert.equal(h.reads,2);
  h.fail=false;h.advance();await h.app.tick();assert.equal(h.row().githubRepo.watch.lastError,null);
  assert.match(h.row().messages.at(-1).content,/resumed/);assert.equal(h.row().githubRepo.rows.length,1);
});
test("listed sources open only from the conversation that retained the link",async()=>{
  const h=harness();h.setBlocked(true);await h.setup();
  const url="https://github.com/studio/desk/issues/7";
  assert.equal(repoLink("https://user@github.com/studio/desk/issues/7","studio/desk"),false);
  await h.app.rpc("openSource",{conversationId:"private",url});assert.deepEqual(h.opened,[url]);
  await assert.rejects(h.app.rpc("openSource",{conversationId:"private",url:url+"1"}),/not a GitHub source/);
  await assert.rejects(h.app.rpc("openSource",{conversationId:"room",url}),/personal conversation/);
});
test("repository watch commands are local even with a hosted chat model selected",async()=>{
  const h=harness();await h.setup();h.deps.updateState(s=>s.settings={provider:"openai",model:"external"});
  const chat=createChat({...h.deps,handleRepoMessage:h.app.handleMessage,providers:{complete:()=>assert.fail("sent private repo to hosted model")}});
  const result=await chat("send",{id:"private",text:"watch this"});assert.equal(result.githubRepo.watch.enabled,true);
  await assert.rejects(chat("send",{id:"private",text:"relate what you read"}),/local model/);
  assert.equal((await chat("send",{id:"private",text:"what’s blocked?"})).messages.at(-1).kind,"github-blocker-brief");
});

test("chat cancellation reaches the repository producer and suppresses a late read",async()=>{
  const h=harness();await h.setup();h.deps.updateState(s=>s.settings={provider:"starter"});
  const before=h.row().messages;
  let release,observedSignal;
  h.wait=new Promise(resolve=>release=resolve);
  const inspect=h.deps.source.inspect;
  h.deps.source.inspect=options=>{observedSignal=options.signal;return inspect(options);};
  const chat=createChat({...h.deps,handleRepoMessage:h.app.handleMessage});
  const pending=chat("send",{id:"private",text:"check again"});
  while(h.reads<2)await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await chat("cancel",{id:"private"})).cancelled,true);
  assert.equal(observedSignal.aborted,true);
  release();await assert.rejects(pending,{name:"AbortError"});
  assert.deepEqual(h.row().messages,before);
  h.wait=null;
  await chat("send",{id:"private",text:"check again"});
  assert.ok(Number.isFinite(Date.parse(h.row().messages.at(-2).created)));
});


test("account switch in a pending watch cannot add new repository evidence",async()=>{
  const h=harness();await h.setup();await h.app.handleMessage("private","watch this");h.setBlocked(true);
  let release;h.wait=new Promise(resolve=>{release=resolve;});const pending=h.app.tick(true);
  while(h.reads<2)await new Promise(resolve=>setImmediate(resolve));
  h.account={id:99,login:"different"};release();await pending;
  assert.equal(h.row().githubRepo.rows.length,0);assert.ok(h.row().githubRepo.watch.lastError);
  assert.equal(h.row().messages.filter(m=>m.kind==="github-watch-update").length,0);
});

test("Work follows one persisted GitHub watch through sleep, restart, access loss, recovery and stop",async()=>{
  const {projectWorkOverview}=require("../src/work-overview.cjs");
  const h=harness();
  const rows=()=>projectWorkOverview(h.state).groups.flatMap(g=>g.rows);
  await assert.rejects(h.app.handleMessage("private","watch this"),/Choose a GitHub repository/);
  assert.deepEqual(rows(),[]);
  await h.setup();
  assert.deepEqual(rows(),[]);
  await h.app.handleMessage("private","watch this");
  const original=h.row().githubRepo.watch;
  assert.equal(rows().length,1);
  assert.equal(rows()[0].id,"GitHub watch/"+original.id);
  assert.equal(rows()[0].conversationId,"private");
  assert.equal(rows()[0].title,"studio/desk");
  assert.equal(rows()[0].status,"Scheduled");
  assert.equal(rows()[0].lastActivity.at,original.lastCheckedAt);
  assert.equal(rows()[0].nextCheckAt,new Date(original.nextCheckAt).toISOString());
  assert.doesNotMatch(JSON.stringify(rows()),/login|account|signature|findings/);
  for(let i=0;i<9;i++) h.advance();
  assert.equal(h.reads,1);
  h.setBlocked(true);h.restart();await h.app.tick(true);
  await h.app.tick();await h.app.tick();
  assert.equal(h.reads,2);
  const delta=h.row().messages.filter(m=>m.kind==="github-watch-update");
  assert.equal(delta.length,1);
  assert.equal(delta[0].githubSources[0].url,"https://github.com/studio/desk/issues/7");
  const lastGood=rows()[0].lastActivity.at;
  h.account=null;h.advance();await h.app.tick();
  assert.equal(rows()[0].status,"Check repository access");
  assert.equal(rows()[0].lastActivity.at,lastGood);
  assert.equal(rows()[0].id,"GitHub watch/"+original.id);
  const count=h.row().messages.length;
  h.restart();await h.app.tick(true);assert.equal(h.row().messages.length,count);
  h.account={id:17,login:"dev"};h.advance();await h.app.tick();
  assert.equal(rows()[0].status,"Scheduled");
  assert.equal(h.row().messages.filter(m=>m.kind==="github-watch-update").length,1);
  const after=h.row().messages.length;
  h.advance();await h.app.tick();assert.equal(h.row().messages.length,after);
  await h.app.handleMessage("private","stop watching");
  assert.deepEqual(rows(),[]);
});

test("GitHub watch text shows saved local dates, retry and incomplete states without a phantom check",async()=>{
  const {watchDescription}=await import("../ui/github-flow.js");
  const t=Date.parse("2026-12-15T15:30:00Z"), next=t+INTERVAL;
  const saved={id:"w",enabled:true,lastCheckedAt:new Date(t).toISOString(),nextCheckAt:next};
  const message=watchDescription(saved);
  for(const moment of [t,next]) assert.ok(message.includes(new Date(moment).toLocaleString()));
  assert.match(message,/every 15 minutes/i);
  assert.match(message,/awake/i);
  assert.match(watchDescription({...saved,lastError:"Failed"}),/retry/i);
  assert.equal(watchDescription({enabled:false}),"Watch stopped");
  for(const partial of [{enabled:true},{...saved,nextCheckAt:null},{...saved,nextCheckAt:"invalid"},{...saved,id:null}]){
    assert.match(watchDescription(partial),/incomplete/i);
    assert.doesNotMatch(watchDescription(partial),/Invalid Date|1970/i);
  }
  assert.match(watchDescription({...saved,lastCheckedAt:null}),/No successful check/i);
});

test("manual retry is scoped to the failing GitHub watch and cannot change the fallback schedule on another failure", async () => {
  const h=harness();
  let extraReads=0;
  h.deps.checkSources=async()=>{extraReads++;};
  h.restart();
  await h.setup();await h.app.handleMessage("private","watch this");
  const watch=()=>h.row().githubRepo.watch;
  const request={conversationId:"private",watchId:watch().id};
  await assert.rejects(h.app.rpc("retry",request),/no longer needs a retry/);
  h.fail=true;h.advance();await h.app.tick();
  const saved=structuredClone(watch());
  await assert.rejects(h.app.rpc("retry",{...request,watchId:"old"}),/no longer needs a retry/);
  assert.equal(h.reads,2);
  await assert.rejects(h.app.rpc("retry",request),/Could not verify/);
  assert.deepEqual(watch(),saved);
  h.fail=false;h.setBlocked(true);
  let release;h.wait=new Promise(resolve=>{release=resolve;});
  const once=h.app.rpc("retry",request);
  while(h.reads<4)await new Promise(resolve=>setImmediate(resolve));
  await assert.rejects(h.app.rpc("retry",request),/already in progress/);
  release();await once;
  assert.equal(watch().lastError,null);
  assert.equal(h.row().messages.filter(m=>m.kind==="github-watch-update").length,1);
  assert.equal(extraReads,0);
  await assert.rejects(h.app.rpc("retry",request),/no longer needs a retry/);
  h.fail=true;h.advance();await h.app.tick();
  h.fail=false;h.wait=new Promise(resolve=>{release=resolve;});
  const interrupted=h.app.rpc("retry",request);
  while(h.reads<6)await new Promise(resolve=>setImmediate(resolve));
  await h.app.handleMessage("private","stop watching");release();await interrupted;
  assert.equal(watch().enabled,false);
  assert.equal(h.row().messages.at(-1).kind,"github-watch-status");
  assert.equal(h.row().messages.filter(m=>m.kind==="github-watch-update").length,1);
  assert.equal(extraReads,0);
});
