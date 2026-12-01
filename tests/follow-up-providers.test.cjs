"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {createFollowUpProviders}=require("../src/follow-up-providers.cjs");
const {providerWrite}=require("../src/selected-source-adapters.cjs");
const addr="owner@example.test",parent="<m-1@example.test>",id="abc111",nid="a".repeat(32);
const gmail={provider:"gmail",id,accountKey:"acct",url:"https://mail.google.com/mail/u/0/#all/abc111"};
function gmailContext(replyId=parent){
  let committed=0,raw;
  async function req(endpoint,method,body){
    if(endpoint.endsWith("/profile"))return {emailAddress:addr};
    if(endpoint.includes("/threads/"))return {id,messages:[{payload:{headers:[{name:"Message-ID",value:replyId},{name:"Subject",value:"Review"}]}}]};
    assert.equal(method,"POST");assert.equal(committed,1);raw=Buffer.from(body.raw,"base64url").toString("utf8");return {id:"d123",threadId:id};
  }
  return {req,reserve:()=>committed++,get raw(){return raw;},get committed(){return committed;}};
}
test("Gmail review binds address, RFC reply parent, account, subject, and exact body",async()=>{
  const context=gmailContext(),body=" Hi —\n\nSecond line. ";
  const adapters={target:async()=>({id,accountKey:"acct",replyId:parent,address:addr,title:"Review"}),
    write:(provider,p)=>providerWrite(provider,p.action,p,context.req)};
  const api=createFollowUpProviders({workAdapters:adapters});
  const op=await api.prepare({provider:"gmail",source:gmail,to:addr,body});assert.equal(op.subject,"Review");assert.equal(op.accountLabel,addr);
  await assert.rejects(api.dispatch(op),/reservation/);
  const receipt=await api.dispatch(op,context.reserve);assert.equal(receipt.remoteId,"d123");assert.equal(context.committed,1);
  assert.match(context.raw,/References: <m-1@example.test>/);assert.equal(Buffer.from(context.raw.split("\r\n\r\n")[1],"base64").toString("utf8").replaceAll("\r\n","\n"),body);
  const stale=gmailContext("<different@example.test>");await assert.rejects(providerWrite("gmail","reply",{...op,id,beforeDispatch:stale.reserve},stale.req),/changed/);assert.equal(stale.committed,0);
  await assert.rejects(api.prepare({provider:"gmail",source:gmail,to:"a@b.test\r\nBcc: b@b.test",body}),/recipient/);
});
test("Notion preview identifies the workspace and uses a single paragraph with size-safe text runs",async()=>{
  const body="✍️".repeat(2400);let writes=0,reservations=0;
  const source={id:nid,provider:"notion",accountKey:"notion-acct",url:"https://www.notion.so/"+nid};
  const request=async(url,method,data)=>{
    if(url.endsWith("/users/me"))return {id:"bot",name:"Launch team"};
    if(url.includes("/pages/"))return {id:nid,object:"page",properties:{title:{title:[{plain_text:"Plan"}]}}};
    assert.equal(reservations,1);writes++;assert.equal(method,"PATCH");assert.equal(data.children.length,1);
    const runs=data.children[0].paragraph.rich_text;assert.ok(runs.every(r=>r.text.content.length<=2000));assert.equal(runs.map(r=>r.text.content).join(""),body);
    return {results:[{id:nid,parent:{page_id:nid}}]};
  };
  const workAdapters={target:async()=>({id:nid,accountKey:"notion-acct",accountLabel:"Launch team",title:"Plan",botId:"bot"}),
    write:(provider,p)=>providerWrite(provider,p.action,p,request)};
  const api=createFollowUpProviders({workAdapters});const op=await api.prepare({provider:"notion",source,body});
  assert.equal(op.targetLabel,"Plan");await api.dispatch(op,()=>reservations++);assert.equal(writes,1);
});
test("GitHub writes use the exact issue, repository and account captured in the preview",async()=>{
  const root="https://api.github.com/",base="https://github.com/o/p",body="  This is a\n\nmultiline comment. ";let itemId=11,writes=0,claims=0;
  const reply=(data,code=200)=>new Response(JSON.stringify(data),{status:code});
  const githubSource=require("../src/github-repo-source.cjs").createGithubRepoSource({getToken:async()=>"synthetic",
    fetchImpl:async(url,opts)=>{
      if(url===root+"user")return reply({id:9,login:"fixture"});
      if(url===root+"repos/o/p")return reply({id:14,full_name:"o/p",html_url:base,private:false});
      if(url.endsWith("/issues/7"))return reply({id:itemId,number:7,title:"Review",html_url:base+"/pull/7"});
      assert.ok(url.endsWith("/issues/7/comments"));assert.equal(claims,1);writes++;assert.deepEqual(JSON.parse(opts.body),{body});
      return reply({id:30,body,html_url:base+"/pull/7#issuecomment-30"},201);
    }});
  const api=createFollowUpProviders({githubSource});const op=await api.prepare({provider:"github",number:7,body,githubRepo:{repo:{id:14,fullName:"o/p"},account:{id:9}}});
  itemId=33;await assert.rejects(api.dispatch(op,()=>claims++),/changed/);assert.equal(claims,0);
  itemId=11;assert.equal((await api.dispatch(op,()=>claims++)).remoteId,"30");assert.equal(writes,1);
});
