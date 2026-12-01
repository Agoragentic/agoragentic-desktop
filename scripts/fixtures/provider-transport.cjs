"use strict";
async function installProviderFixtures(desktop,root,versions={github:0,gmail:0,notion:0}){
  await desktop.evaluate((_e,{root,versions})=>{
    const path=process.getBuiltinModule("node:path");
    const localRequire=process.getBuiltinModule("node:module").createRequire(path.join(root,"package.json"));
    const {MockAgent,setGlobalDispatcher}=localRequire("undici"),mock=new MockAgent();
    globalThis.__versions={...versions};
    mock.disableNetConnect();mock.enableNetConnect(/^(127\.0\.0\.1|localhost)(:\d+)?$/);globalThis.__writes=[];globalThis.__unhandled=[];globalThis.__mutateIssue=false;globalThis.__dropGithubWrite=false;globalThis.__dropGmailWrite=false;globalThis.__attempts=[];
    const git=mock.get("https://api.github.com"),broker=mock.get("https://backend.composio.dev");
    const pageId="a".repeat(32),blockId="b".repeat(32),base="https://github.com/fixture-org/fixture-repo";
    const issue={id:704,number:7,title:"Release handoff",html_url:base+"/issues/7",state:"open",repository_url:"https://api.github.com/repos/fixture-org/fixture-repo"};
    const repo={id:77,full_name:"fixture-org/fixture-repo",html_url:base,private:true};
    const user={id:8,login:"fixture-user"};
    for(const [url,obj] of [["/user",user],["/repos/fixture-org/fixture-repo",repo],["/repos/fixture-org/fixture-repo/issues/7",issue],["/repositories/77",repo]]){
      git.intercept({method:"GET",path:url}).reply(200,()=>url.endsWith("/issues/7")&&globalThis.__mutateIssue?{...obj,title:"Changed after approval"}:obj).persist();
    }
    git.intercept({method:"GET",path:"/repos/fixture-org/fixture-repo/issues?state=all&sort=updated&direction=desc&per_page=30"}).reply(200,()=>[{...issue,comments:globalThis.__versions.github,updated_at:"fixture-"+globalThis.__versions.github}]).persist();
    git.intercept({method:"POST",path:"/repos/fixture-org/fixture-repo/issues/7/comments"}).reply(201,opts=>{
      const data=JSON.parse(String(opts.body));globalThis.__attempts.push({provider:"github"});if(globalThis.__dropGithubWrite)return {statusCode:503,data:{message:"fixture transport dropped after reservation"}};globalThis.__writes.push({provider:"github",body:data.body});
      return {id:901,body:data.body,html_url:base+"/issues/7#issuecomment-901",issue_url:"https://api.github.com/repos/fixture-org/fixture-repo/issues/7",user};
    }).persist();
    for(const p of ["gmail","notion"])broker.intercept({method:"GET",path:"/api/v3.1/connected_accounts/ca_fixture_"+p}).reply(200,{id:"ca_fixture_"+p,user_id:"desktop-smoke-user",toolkit:{slug:p},auth_config:{id:"ac_fixture_"+p},status:"ACTIVE"}).persist();
    broker.intercept({method:"POST",path:"/api/v3.1/tools/execute/proxy"}).reply(200,opts=>{
      const data=JSON.parse(String(opts.body)),url=new URL(data.endpoint),op=data.method,route=url.pathname;
      const response=content=>({status:200,data:content});
      if(route.endsWith("/profile")&&op==="GET")return response({emailAddress:"fixture@example.test"});
      if(route.endsWith("/threads/abc123")&&op==="GET")return response({id:"abc123",messages:[{id:"ef1234",threadId:"abc123",snippet:"Launch ownership review is ready. Revision "+globalThis.__versions.gmail,internalDate:"1699999999000",payload:{headers:[{name:"Subject",value:"Fixture design review"},{name:"From",value:"author@example.test"},{name:"To",value:"fixture@example.test"},{name:"Message-ID",value:"<fixture-1@example.test>"}]}}]});
      if(route.endsWith("/messages/send")&&op==="POST"){
        globalThis.__attempts.push({provider:"gmail"});if(globalThis.__dropGmailWrite)return new Promise(()=>{});
        globalThis.__writes.push({provider:"gmail",raw:Buffer.from(data.body.raw,"base64url").toString("utf8"),threadId:data.body.threadId});
        return response({id:"deadbeef",threadId:"abc123"});
      }
      if(route==="/v1/users/me")return response({id:"e".repeat(32),name:"Fixture workspace",type:"bot"});
      if(route.replaceAll("-","")==="/v1/pages/"+pageId)return response({id:pageId,object:"page",archived:false,in_trash:false,url:"https://www.notion.so/"+pageId,properties:{Name:{type:"title",title:[{plain_text:"Fixture plan"}]}}});
      if(route.replaceAll("-","")==="/v1/blocks/"+pageId+"/children" && op==="GET")
        return response({results:[{id:blockId,type:"paragraph",paragraph:{rich_text:[{plain_text:"Launch review is ready for an owner. Revision "+globalThis.__versions.notion}]}}],has_more:false});
      if(route.replaceAll("-","")==="/v1/blocks/"+pageId+"/children" && op==="PATCH"){
        const body=data.body.children[0].paragraph.rich_text.map(r=>r.text.content).join("");globalThis.__writes.push({provider:"notion",body});
        return response({object:"list",results:[{object:"block",id:blockId,type:"paragraph",parent:{type:"page_id",page_id:pageId},paragraph:data.body.children[0].paragraph}]});
      }
      globalThis.__unhandled.push([op,route]);return {status:404,data:{error:"unhandled fixture"}};
    }).persist();
    setGlobalDispatcher(mock);
  },{root,versions});
}
module.exports={installProviderFixtures};
