"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createSelectedSourceAdapters,providerRead}=require("../src/selected-source-adapters.cjs");
test("Gmail picker retrieves subjects only and selected thread reads use canonical IDs",async()=>{
  const routes=[],request=async url=>{
    routes.push(url);
    if(url.includes("/threads?"))return {threads:[{id:"abc"}],nextPageToken:"n"};
    return {id:"abc",messages:[{id:"def",payload:{headers:[{name:"Subject",value:"Launch"}]},snippet:"Changed date"}]};
  };
  const list=await providerRead("gmail","list",{query:"launch"},request);
  assert.equal(list.items[0].title,"Launch");assert.ok(routes.some(r=>r.includes("format=metadata")));assert.ok(!routes.some(r=>r.includes("format=full")));
  const item=await providerRead("gmail","read",{id:"abc"},request);assert.equal(item.entries[0].text,"Changed date");
  await assert.rejects(providerRead("gmail","read",{id:"unsafe/id"},request),/identifier/);
});
test("Notion selects only pages and marks incomplete block windows",async()=>{
  const id="019c1234567890123456789012345678";
  const l=await providerRead("notion","list",{},async()=>({results:[{id,object:"page",properties:{Name:{title:[{plain_text:"Delivery"}]}}},{id,object:"database"}]}));
  assert.equal(l.items.length,1);assert.equal(l.items[0].title,"Delivery");
  const selected=await providerRead("notion","read",{id},async()=>({has_more:true,results:[{id,type:"paragraph",paragraph:{rich_text:[{plain_text:"Friday"}]}}]}));assert.equal(selected.entries[0].text,"Friday");assert.ok(selected.partial);
});
test("rejects account change after a managed read",async()=>{
  let bound="first";
  const managed={rpc:async()=>({providers:[{id:"gmail",sharingRef:bound,connected:true}]}),selectedSource:async()=>{bound="second";return {entries:[]};}};
  await assert.rejects(createSelectedSourceAdapters({managed}).read("gmail",{id:"abc",accountKey:"first"}),/changed/);
});

test("a native Gmail grant works without a managed project",async()=>{
  const managed={snapshot:async()=>{throw Error("managed service unavailable");},rpc:async()=>{throw Error("managed service unavailable");}};
  const api=createSelectedSourceAdapters({managed,nativeAccounts:{token:async()=>"fixture",rpc:async()=>({connected:true})},
    fetchImpl:async()=>new Response(JSON.stringify({emailAddress:"fixture@example.invalid"}))});
  const result=await api.status("gmail");assert.equal(result.accountLabel,"fixture@example.invalid");assert.ok(result.connected);assert.ok(result.accountKey);
});
