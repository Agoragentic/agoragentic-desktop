"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {sourceCatalog,createSkillSourceReader}=require("../src/room-skill-sources.cjs");
const {createFollowUpActions}=require("../src/follow-up-actions.cjs");
function profile(){
  return {conversations:[{id:"private",title:"Planning",githubRepo:{selectionId:"selected",repo:{id:7,fullName:"org/plan",url:"https://github.com/org/plan"},account:{id:8,login:"me"}},
    workSources:{selectionId:"selected",selected:[{provider:"gmail",accountKey:"acct1",id:"m1",title:"Thread",url:"https://mail.google.com/mail/u/0/#all/m1"},{provider:"notion",accountKey:"acct2",id:"n1",title:"Page",url:"https://www.notion.so/n1"}]},messages:[]},
    {id:"room",title:"Launch",roomId:"R",messages:[]}]};
}
test("room trigger grants stay bound to the selected account, record, and original selection",async()=>{
  const state=profile(),records=sourceCatalog(state);assert.equal(records.length,3);
  let change=false,retire=false;
  const reader=createSkillSourceReader({getState:()=>state,githubSource:{activity:async p=>({pushedAt:"now",items:[{number:1,title:"Issue",state:"open",comments:change?1:0}]})},
    workAdapters:{read:async(p,input)=>{if(retire)state.conversations[0].workSources.selected=[];
      return {id:input.id,accountKey:input.accountKey,entries:[{id:"e",text:change?"changed":"sample"}]};}}});
  const old=await Promise.all(records.map(s=>reader.readSource(s.key)));change=true;
  for(const [i,record] of records.entries()){const next=await reader.readSource(record.key);assert.notEqual(next.version,old[i].version);assert.equal(next.key,record.key);}
  retire=true;await assert.rejects(reader.readSource(records[1].key),/removed or replaced/);
  state.conversations[0].githubRepo.selectionId="new";assert.equal(reader.sourceValid(records[0].key),false);
});
test("room approval lists only the input selected for the run and revalidates it before dispatch",async()=>{
  let state=profile();const [,mail,note]=sourceCatalog(state);
  state.roomSkills=[{id:"S",conversationId:"room",sourceKeys:[mail.key]}];
  state.roomSkillRuns=[{id:"run",skillId:"S",conversationId:"room",status:"completed",sourceKeys:[mail.key]}];
  const room=state.conversations[1];
  room.messages.push({privateWork:true,roomSkillId:"S",skillRunId:"run",draftId:"D",draftRevision:1,followUpDraft:"Exact text",skillSourceKeys:[mail.key]});
  let writes=0,revoke=false;
  const rpc=createFollowUpActions({getState:()=>structuredClone(state),updateState:fn=>{const s=structuredClone(state),v=fn(s);state=s;return v;},
    prepare:async({provider,source,body})=>({provider,targetId:source.id,accountKey:source.accountKey,body}),
    dispatch:async(op,before)=>{if(revoke)state.conversations[0].workSources.selected=[];before();writes++;return {remoteId:"remote"};}});
  const input={conversationId:"room",draftId:"D",revision:1};
  assert.deepEqual((await rpc("get",input)).targets.map(t=>t.key),[mail.key]);
  await assert.rejects(rpc("preview",{...input,targetKey:note.key}),/current destination/);
  const view=await rpc("preview",{...input,targetKey:mail.key});revoke=true;
  await assert.rejects(rpc("approve",{...input,previewId:view.preview.id}),/changed/);assert.equal(writes,0);
  assert.equal(state.conversations[1].actionReceipts,undefined);
});
