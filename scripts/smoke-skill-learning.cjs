"use strict";
const {_electron}=require("playwright-core");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const {installProviderFixtures}=require("./fixtures/provider-transport.cjs");
const {accountKey}=require("../src/delegation-policy.cjs");
const root=path.resolve(__dirname,".."),profileRoot=fs.mkdtempSync(path.join(root,".smoke-skill-learning-")),profile=path.join(profileRoot,"profile");
fs.mkdirSync(profile);
const installed=process.argv.slice(2).find(a=>!a.startsWith("--"));
const exe=installed||require("electron"),sourceMode=!installed,chatId="room-chat",roomId="review-room";
const env={...process.env,AGORAGENTIC_DESKTOP_DATA:profile,COMPOSIO_API_KEY:"synthetic-only",ELECTRON_RUN_AS_NODE:undefined};
for(const key of ["GH_TOKEN","GITHUB_TOKEN","GITHUB_ENTERPRISE_TOKEN","GH_ENTERPRISE_TOKEN"])delete env[key];
const realReplay=process.argv.includes("--real-replay");
const workflowMode=process.argv.includes("--workflow");
const legacy=process.argv.find(a=>a.startsWith("--upgrade-from="))?.slice("--upgrade-from=".length);
let launchExe=legacy||exe;
let previousWrites=0;
const calls=[],errors=[],versions={github:0,gmail:0,notion:0};
const server=http.createServer(async(req,res)=>{
  let body="";for await(const chunk of req)body+=chunk;
  res.setHeader("content-type","application/json");
  if(req.url==="/v1/models")return res.end(JSON.stringify({data:[{id:"room-fixture"}]}));
  if(req.url==="/v1/chat/completions"){
    const input=JSON.parse(body);calls.push(input.messages);
    const system=input.messages[0]?.content||"",last=input.messages.at(-1).content;
    const revision=Number(last.match(/Revision\s+(\d+)/i)?.[1]||last.match(/release item (\d+)/i)?.[1]||0);
    const facts=["Review release item "+revision+".","Confirm the date for release item "+revision+"."];
    const bullet=/bullet/i.test(system);
    const planner=/planner/i.test(system)||(/\"lead\"\s*:\s*\"planner\"/i.test(last)), lead=planner?"planner":"reviewer";
    const content=!workflowMode?(system.includes("lead agent")?(bullet?facts.map(f=>"- "+f).join("\n"):"Hello everyone, here is the latest update. "+facts.join(" ")+" Thanks for reading this update."):"Evidence: release item "+revision+" needs review. Confirm the date for release item "+revision+"."):system.includes("lead agent")?(bullet?[`- Review ${lead} evidence for release item ${revision}.`,`- Confirm the source changes for release item ${revision}.`,`Owner: ${lead}`].join("\n"):"Hello everyone, here is the latest update. "+facts.join(" ")+" Thanks for reading this update."):
      (planner?"Planner planner planner evidence: release item "+revision+" needs review. Confirm the source changes.":"Reviewer evidence: release item "+revision+" needs review. Confirm the date.");
    return res.end(JSON.stringify({choices:[{message:{role:"assistant",content}}]}));
  }res.writeHead(404);res.end("{}");
});
const userId="desktop-smoke-user",pageId="a".repeat(32);
function seed(token){
  const label="Launch review",members=["reviewer","planner"],stamp=new Date().toISOString();
  const origin={id:"selected-repo",title:"Connected intake",messages:[],updated:stamp,
    githubRepo:{selectionId:"sel-1",account:{id:8,login:"fixture-user"},repo:{id:77,fullName:"fixture-org/fixture-repo",url:"https://github.com/fixture-org/fixture-repo"},rows:[],watch:null},
    workSources:{selectionId:"sel-1",revision:1,selected:[["gmail","abc123","Fixture design review","https://mail.google.com/mail/u/0/#all/abc123"],["notion",pageId,"Fixture plan","https://www.notion.so/"+pageId]].map(([provider,id,title,url])=>({provider,id,title,url,accountKey:accountKey("ca_fixture_"+provider),seen:true,entries:[]}))}};
  fs.writeFileSync(path.join(profile,"workspace.json"),JSON.stringify({version:1,setupComplete:true,settings:{provider:"server",endpoint:"http://127.0.0.1:"+server.address().port+"/v1",model:"room-fixture"},
    accounts:{github:{cliLinked:false,token,expiresAt:null,account:{id:8,login:"fixture-user"}}},managedUserId:userId,composio:{pending:[],connections:["gmail","notion"].map(provider=>({provider,id:"ca_fixture_"+provider,userId,authConfigId:"ac_fixture_"+provider,status:"ACTIVE"}))},
    autopilot:{enabled:false,everEnabled:true,running:false,paused:true,steps:[],receipts:[],events:[]},connections:{sources:[],records:[],activity:[]},
    conversations:[origin,{id:chatId,roomId,title:label,messages:[],updated:stamp}],workspace:{agents:members.map(id=>({id,name:id,goal:"Review project evidence"}))},
    roomLibrary:{rooms:[{id:roomId,name:label,memberAgentIds:members,ownerAgentId:members[0],conversationIds:[chatId]}],folders:[],pages:[],activity:[]}}));
}
let desktop,page;
async function launch(){desktop=await _electron.launch({executablePath:launchExe,args:sourceMode && launchExe===exe?[root]:[],env,timeout:45000});}
async function surface(){await installProviderFixtures(desktop,root,versions);page=await desktop.firstWindow();page.setDefaultTimeout(20000);
  page.on("pageerror",e=>errors.push(e.message));await page.getByRole("button",{name:"Launch review",exact:true}).click();}
const ipc=(group,action,input={})=>page.evaluate(([group,action,p])=>window.workspace[group](action,p),[group,action,{conversationId:chatId,...input}]);
async function until(check,why,timeout=50000){const stop=Date.now()+timeout;while(Date.now()<stop){const v=await check();if(v)return v;await new Promise(r=>setTimeout(r,140));}throw Error(why);}
const readChat=()=>ipc("chat","get",{id:chatId});
const results=async()=>(await readChat()).messages.filter(m=>m.roomSkillId && m.kind==="room-goal-result");
async function main(){
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  seed(null);await launch();await surface();
  {const goals=page.locator("details.room-work-controls").first();await goals.waitFor({state:"attached"});if(!(await goals.evaluate(d=>d.open)))await goals.locator(":scope > summary").click();}const goalBox=page.getByRole("textbox",{name:"Room goal"});
  await goalBox.fill("Prepare a concise release handoff from the evidence.");
  await page.getByRole("button",{name:"Start room goal",exact:true}).click();
  const goal=await until(async()=>(await ipc("roomGoals","snapshot")).find(g=>g.status==="completed"),"Original room goal failed.");
  {const goals=page.locator("details.room-work-controls").first();await goals.waitFor({state:"attached"});if(!(await goals.evaluate(d=>d.open)))await goals.locator(":scope > summary").click();}await page.getByLabel("Skill name",{exact:true}).fill("Release updates");
  await page.getByLabel("Method",{exact:true}).fill("Draft a release handoff from the current evidence.");
  await page.getByRole("button",{name:"Save as skill",exact:true}).click();
  await page.getByText("Skill saved.",{exact:true}).waitFor();
  const [skill]=await ipc("roomSkills","snapshot");
  const setting=(action,p={})=>ipc("roomSkills",action,{id:skill.id,...p});
  const [source]=(await ipc("roomSkills","sources")).filter(s=>s.provider==="notion");
  await setting("sourceWatch",{sourceKeys:[source.key],enabled:false});

  async function generateRun(n){
    versions.notion=n;await desktop.evaluate((_e,v)=>{globalThis.__versions={...v};},versions);
    const started=await setting("run");
    return until(async()=>{
      const chat=await readChat(),msg=chat.messages.find(m=>m.skillRunId===started.id && m.draftId);
      if(msg)return msg;
      if(chat.messages.some(m=>m.skillRunReceipt?.id===started.id && m.skillRunReceipt.status==="failed"))throw Error("Room draft failed");
    },"Room draft was not generated.");
  }
  const providerWrites=()=>desktop.evaluate(()=>globalThis.__writes);
  const seen=[];
  for(let i=1;i<=(workflowMode||realReplay?3:6);i++){
    const msg=await generateRun(i);seen.push(msg.skillRunId);
    if(!realReplay && i>=4)assert.match(msg.followUpDraft,/^- Review release item/,"Promoted instructions were not used by the live lead.");
    const body=workflowMode?"- Review planner planner planner evidence for release item "+i+".\n- Confirm the source changes for release item "+i+".\nOwner: planner\nApproval only marker #"+i:
      "- Review release item "+i+".\n- Confirm the date for release item "+i+(i>3?"?":".")+"\nApproval only marker #"+i;
    if(realReplay && i===3)await ipc("settings","save",{provider:"starter",endpoint:"http://127.0.0.1:1234/v1",model:""});
    const op=(action,input={})=>ipc("followUps",action,{draftId:msg.draftId,...input});
    if(i===1){
      await page.getByRole("button",{name:"Launch review",exact:true}).click();
      const article=page.locator("article.turn").filter({has:page.locator(".follow-up-draft")}).last();
      await article.locator(".follow-up-draft > summary").click();
      await article.getByRole("button",{name:"Edit follow-up",exact:true}).click();
      await article.getByLabel("Follow-up text").fill(body);await article.getByRole("button",{name:"Save edit",exact:true}).click();
      await article.getByRole("button",{name:"Choose destination"}).click();
      await article.getByLabel("Destination",{exact:true}).selectOption({label:"Notion · Fixture plan"});
      await article.getByRole("button",{name:"Preview action"}).click();
      assert.equal(await article.locator(".follow-preview .follow-body").textContent(),body);
      await article.getByRole("button",{name:"Approve and append"}).click();
      await article.getByText("Receipt · Confirmed by provider · Notion",{exact:true}).waitFor();
    }else{
      const edit=await op("save",{revision:msg.draftRevision,body});
      const preview=await op("preview",{revision:edit.revision,targetKey:source.key});
      await op("approve",{revision:edit.revision,previewId:preview.preview.id});
    }
    const writes=await providerWrites();assert.equal(writes.length+previousWrites,i);assert.equal(writes.at(-1).body,body);
    if(legacy && i===3){
      assert.ok(msg.followUpDraft.includes(" synthesis:"),"Expected the actual 0.8 draft format.");
      assert.equal(await desktop.evaluate(({app})=>app.getVersion()),"0.8.0");
      previousWrites=writes.length;await desktop.close();launchExe=exe;await launch();await surface();
      assert.equal(await desktop.evaluate(({app})=>app.getVersion()),require("../package.json").version);
    }
    if(i%3===0){
      const verdict=await until(async()=>{
        const s=await setting("learning");
        if(s.error)throw Error(s.error);
        return s.history.length>=i/3 && s.history[0];
      },"No automatic decision after the third confirmed run.",realReplay?600000:45000);
      assert.equal(verdict.trainingRunIds.length,1);assert.equal(verdict.holdoutRunIds.length,2);
      assert.equal((await providerWrites()).length+previousWrites,i);
      if(workflowMode && realReplay)assert.equal(verdict.workflowTrial?.traces?.length,2,"Both historical pairs must finish on the bundled engine");
      if(!realReplay){
        assert.equal(verdict.accepted,i===3,JSON.stringify(verdict));
        assert.equal(verdict.version,2);
        if(i===6)assert.equal(verdict.protectedRunIds.length,2);
        if(workflowMode){
          assert.equal(verdict.workflowTrial.accepted,true,JSON.stringify(verdict.workflowTrial));
          assert.equal(verdict.workflowTrial.candidate.leadId,"planner");
          assert.ok(verdict.workflowTrial.candidate.steps.includes("review"));
          assert.ok(verdict.workflowTrial.candidate.tools.includes("evidence-index"));
          assert.equal(verdict.workflowTrial.traces.length,2);
        }
      }
    }
  }
  const before=await setting("learning"),writesBefore=await providerWrites();
  assert.ok(!calls.some(messages=>JSON.stringify(messages).includes("Approval only marker")),"Approved reference leaked into a generation prompt.");
  await page.getByRole("button",{name:"Launch review",exact:true}).click();
  const chat=await readChat();assert.equal(chat.messages.filter(m=>m.kind==="room-skill-learning").length,before.history.length);
  const article=page.locator("article.turn").filter({has:page.getByText("Replay results",{exact:true})}).last();
  await article.getByText("Replay results",{exact:true}).click();
  await article.locator("table").first().waitFor({state:"attached"});
  await page.screenshot({path:path.join(profileRoot,"learning-receipt.png")});
  if(!realReplay && !workflowMode){
    const next=await generateRun(7);assert.match(next.followUpDraft,/^- Review release item 7\./);
    const proof=await ipc("roomSkills","evidence",{runId:next.skillRunId});assert.equal(proof.methodVersion,2);assert.equal(proof.method,before.method);
    assert.equal((await providerWrites()).length+previousWrites,6);
  }
  if(workflowMode && !realReplay){
    const next=await generateRun(4);
    assert.match(next.followUpDraft,/planner evidence|Owner: planner/i,"Winning workflow was not used by the live room run.");
    const proof=await ipc("roomSkills","evidence",{runId:next.skillRunId});
    assert.equal(proof.methodVersion,2);
    assert.equal((await providerWrites()).length+previousWrites,3);
  }
  await desktop.close();await launch();await surface();
  const reopened=await setting("learning");
  assert.deepEqual(reopened.history,before.history);assert.equal(reopened.method,before.method);assert.equal(reopened.version,before.version);
  assert.equal((await providerWrites()).length,0);assert.deepEqual(errors,[]);
  const receiptIds=(await readChat()).actionReceipts.filter(r=>r.status==="confirmed").map(r=>r.id);
  assert.equal(new Set(receiptIds).size,writesBefore.length+previousWrites);
  let restored=false;
  if(!realReplay){
    const previous=await setting("restoreMethod",{version:reopened.version});
    assert.equal(previous.method,skill.method.text);assert.equal(previous.enabled,false);assert.equal(previous.version,3);restored=true;
    await desktop.close();await launch();await surface();assert.equal((await setting("learning")).version,3);
  }
  const report=path.join(profileRoot,workflowMode?"workflow-learning.json":"skill-learning.json");
  fs.writeFileSync(report,JSON.stringify({ok:true,exe,realReplay,upgradeFrom:legacy||null,providerTransport:"isolated HTTP fixtures",approvedWrites:writesBefore.length+previousWrites,
    replayWrites:0,referenceLeak:false,workflowMode,automaticDecisions:reopened.history.length,version:reopened.version,decisions:reopened.history.map(r=>({
      id:r.id,accepted:r.accepted,model:r.model,fresh:r.holdoutRunIds.length,protected:r.protectedRunIds.length,scores:r.scores,reason:r.reason,workflow:r.workflowTrial
    })),postPromotionRoomRun:!realReplay,restored,restarted:true,rendererErrors:errors},null,2));
  console.log(JSON.stringify({ok:true,report,realReplay}));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;}).finally(async()=>{await desktop?.close().catch(()=>{});server.closeAllConnections();server.close();});
