"use strict";
const {test}=require("node:test"), assert=require("node:assert/strict");
const {createFollowUpActions}=require("../src/follow-up-actions.cjs");
function fixture(override={}){
  let clock=100,state={conversations:[{id:"chat",githubRepo:{selectionId:"repo",repo:{id:2,fullName:"org/repo"},account:{id:9}},messages:[{privateWork:true,followUpDraft:"initial"}]}]},sends=0;
  const store={getState:()=>structuredClone(state),updateState:fn=>{const next=structuredClone(state);const result=fn(next);state=next;return result;}};
  const options={...store,now:()=>clock,prepare:async p=>({provider:p.provider,action:"comment",targetLabel:"org/repo#3",body:p.body}),
    dispatch:async(op,reserve)=>{reserve();sends++;return {remoteId:"100",url:"https://github.com/org/repo/issues/3#issuecomment-100"};},...override};
  const make=()=>createFollowUpActions(options),rpc=make();
  const draftId=state.conversations[0].messages[0].draftId;
  const call=(a,p={},f=rpc)=>f(a,{conversationId:"chat",draftId,revision:1,targetKey:"github",number:3,...p});
  return {call,make,store,get sends(){return sends;},tick:()=>clock+=901000};
}
test("legacy draft is editable, old approval is invalidated and confirmed receipt survives restart",async()=>{
  const f=fixture(),first=await f.call("preview");
  assert.equal(f.sends,0);
  const body=" Line 1\n\nLine 2 ";
  const edited=await f.call("save",{body});assert.equal(edited.revision,2);
  await assert.rejects(f.call("approve",{previewId:first.preview.id}),/draft changed/);
  const view=await f.call("preview",{revision:2});assert.equal(view.preview.operation.body,body);
  const params={revision:2,previewId:view.preview.id};
  const outcomes=await Promise.allSettled([f.call("approve",params),f.call("approve",params)]);
  assert.equal(outcomes.filter(x=>x.status==="fulfilled").length,1);assert.equal(f.sends,1);
  const restarted=await f.call("get",{},f.make());
  assert.equal(restarted.receipts[0].remoteId,"100");assert.equal(restarted.receipts[0].details.body,body);
  await assert.rejects(f.call("preview",{revision:2}),/already has a receipt/);
});
test("expiry, cancellation, and selection changes prevent dispatch",async()=>{
  const f=fixture();let v=await f.call("preview");f.tick();
  await assert.rejects(f.call("approve",{previewId:v.preview.id}),/expired/);
  v=await f.call("preview");await f.call("discardPreview");
  await assert.rejects(f.call("approve",{previewId:v.preview.id}),/expired/);
  v=await f.call("preview");
  f.store.updateState(s=>{s.conversations[0].workSources={selectionId:"repo",revision:2,selected:[]};});
  await assert.rejects(f.call("approve",{previewId:v.preview.id}),/expired/);
  assert.equal(f.sends,0);
});
test("selection changes during upstream checks block the actual side effect",async()=>{
  const f=fixture({dispatch:async(op,before)=>{f.store.updateState(s=>s.conversations[0].messages=[]);before();assert.fail("must not dispatch");}});
  const v=await f.call("preview");await assert.rejects(f.call("approve",{previewId:v.preview.id}),/no longer available/);
  assert.deepEqual(f.store.getState().conversations[0].actionReceipts,undefined);
});
test("unknown delivery is retained without a replay; recovery of an outstanding reservation also preserves uncertainty",async()=>{
  const f=fixture({dispatch:async(op,claim)=>{claim();throw Error("lost response");}});
  const v=await f.call("preview");
  const done=await f.call("approve",{previewId:v.preview.id});assert.equal(done.receipts[0].status,"unconfirmed");
  await assert.rejects(f.call("preview"),/already has a receipt/);
  f.store.updateState(s=>s.conversations[0].actionReceipts[0].status="sending");
  assert.equal((await f.call("get",{},f.make())).receipts[0].status,"unconfirmed");
});
test("a provider refusal before dispatch requires a fresh preview and creates no delivery receipt",async()=>{
  const f=fixture({dispatch:async()=>{throw Error("account changed");}});
  const v=await f.call("preview");await assert.rejects(f.call("approve",{previewId:v.preview.id}),/account changed/);
  const after=await f.call("get");assert.equal(after.preview,null);assert.equal(after.receipts.length,0);
});
