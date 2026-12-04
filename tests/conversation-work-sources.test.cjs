"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createConversationWorkSources}=require("../src/conversation-work-sources.cjs");
function harness() {
  let entry="Monday",gate=null;
  const repo=id=>({id,messages:[],githubRepo:{selectionId:id+"-repo",repo:{fullName:"fixture/repo"},rows:[],watch:{enabled:true,id:"watch"}}});
  let state={conversations:[repo("a"),repo("b")]};
  const getState=()=>structuredClone(state),updateState=fn=>{const s=getState(),v=fn(s);state=s;return v;};
  const source={provider:"gmail",id:"abc",accountKey:"acct",title:"Launch",url:"https://mail.google.com/mail/u/0/#all/abc"};
  const adapters={status:async()=>({connected:true,accountKey:"acct"}),list:async()=>({accountKey:"acct",items:[source]}),
    read:async()=>{if(gate)await gate;return {...source,entries:[{id:"m",text:entry}]};}};
  const api=createConversationWorkSources({getState,updateState,adapters,complete:async msgs=>"Confirm "+JSON.parse(msgs[1].content).sources[0].evidence[0],openExternal:async()=>true});
  const call=(action,p={},id="a")=>api.rpc(action,{conversationId:id,...p});
  async function select(){await call("list",{provider:"gmail"});return call("save",{revision:0,selected:[source]});}
  return {api,call,getState,source,select,change:s=>{entry=s;},delay:g=>{gate=g;}};
}
test("selection is private, picker-bound and revisioned",async()=>{
  const h=harness();await h.select();
  await assert.rejects(h.call("save",{revision:0,selected:[h.source]},"b"),/picker/);
  await assert.rejects(h.call("save",{revision:0,selected:[]}),/changed/);
  const m=h.getState().conversations[0].messages.at(-1);
  assert.match(m.content,/Initial snapshot.*Launch/s);assert.equal(m.workSources[0].url,h.source.url);
});
test("source-only watch change and draft in same conversation; unchanged watch is quiet",async()=>{
  const h=harness();await h.select();
  await h.api.refresh("a",{watchId:"watch"});assert.equal(h.getState().conversations[0].messages.length,1);
  h.change("Thursday");await h.api.refresh("a",{watchId:"invalid"});assert.equal(h.getState().conversations[0].messages.length,1);
  await h.api.refresh("a",{watchId:"watch"});assert.match(h.getState().conversations[0].messages.at(-1).content,/Monday.*Thursday/);
  const c=await h.api.handleMessage("a","draft the follow-up");assert.equal(c.messages.at(-1).followUpDraft,"Confirm Thursday");
});
test("removal during read cancels the result and clears learned history",async()=>{
  const h=harness();await h.select();let release;h.delay(new Promise(r=>release=r));
  const pending=h.api.refresh("a",{watchId:"watch"});
  await h.call("save",{revision:1,selected:[]});release();
  await assert.rejects(pending);assert.equal(h.getState().conversations[0].messages.length,0);
  await assert.rejects(h.call("openSource",{url:h.source.url}),/not selected/);
});

test("caller cancellation of a source question cannot publish its late result",async()=>{
  const h=harness();await h.select();const before=h.getState();
  let release;h.delay(new Promise(resolve=>release=resolve));
  const controller=new AbortController();
  const pending=h.api.handleMessage("a","What changed?",{signal:controller.signal});
  controller.abort();release();
  await assert.rejects(pending,{name:"AbortError"});
  assert.deepEqual(h.getState(),before);
});
