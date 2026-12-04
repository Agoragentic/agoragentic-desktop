"use strict";
const { containsWorkspacePlaintext } = require("./smoke-workspace-storage.cjs");
const {_electron}=require("playwright-core");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const {installProviderFixtures}=require("./fixtures/provider-transport.cjs");
const {accountKey}=require("../src/delegation-policy.cjs");
const root=path.resolve(__dirname,".."),profileRoot=fs.mkdtempSync(path.join(root,".smoke-skill-feeds-")),profile=path.join(profileRoot,"profile");
fs.mkdirSync(profile);
const installed=process.argv.slice(2).find(a=>!a.startsWith("--"));
const exe=installed||require("electron"),sourceMode=!installed,chatId="room-chat",roomId="review-room";
const env={...process.env,AGORAGENTIC_DESKTOP_DATA:profile,COMPOSIO_API_KEY:"synthetic-only",ELECTRON_RUN_AS_NODE:undefined};
const peerUrl=process.env.PEER_URL?.trim()||"";
async function readPeerToken(){
  if(!peerUrl)return "";
  if(process.stdin.isTTY)throw Error("PEER_URL requires the pairing token on stdin; pipe it without logging it.");
  const chunks=[];for await(const chunk of process.stdin)chunks.push(Buffer.from(chunk));
  const token=Buffer.concat(chunks).toString("utf8").trim();
  if(!token)throw Error("PEER_URL was provided but stdin contained no pairing token.");
  return token;
}
for(const key of ["GH_TOKEN","GITHUB_TOKEN","GITHUB_ENTERPRISE_TOKEN","GH_ENTERPRISE_TOKEN"])delete env[key];
let forcedRetry=false;
const calls=[],errors=[],versions={github:0,gmail:0,notion:0};
const server=http.createServer(async(req,res)=>{
  let body="";for await(const chunk of req)body+=chunk;
  res.setHeader("content-type","application/json");
  if(req.url==="/v1/models")return res.end(JSON.stringify({data:[{id:"room-fixture"}]}));
  if(req.url==="/v1/chat/completions"){
    const input=JSON.parse(body);calls.push(input.messages);
    const lead=input.messages[0]?.content||"";
    const repeat=!forcedRetry && lead.includes("lead agent") && lead.includes("Read selected evidence");
    if(repeat)forcedRetry=true;
    const content=repeat?Array(5).fill("The next release needs an owner and date").join(" "):"Launch review completed. Please confirm the owner and target date.";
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
async function launch(){desktop=await _electron.launch({executablePath:exe,args:sourceMode?[root]:[],env,timeout:45000});}
async function surface(){await installProviderFixtures(desktop,root,versions);page=await desktop.firstWindow();page.setDefaultTimeout(20000);
  page.on("pageerror",e=>errors.push(e.message));await page.getByRole("button",{name:"Launch review",exact:true}).click();}
const ipc=(group,action,input={})=>page.evaluate(([group,action,p])=>window.workspace[group](action,p),[group,action,{conversationId:chatId,...input}]);
async function until(check,why,timeout=peerUrl ? 150000 : 50000){const stop=Date.now()+timeout;while(Date.now()<stop){const v=await check();if(v)return v;await new Promise(r=>setTimeout(r,140));}throw Error(why);}
const readChat=()=>ipc("chat","get",{id:chatId});
const results=async()=>(await readChat()).messages.filter(m=>m.roomSkillId && m.kind==="room-goal-result");
async function main(){
  const peerToken=await readPeerToken();
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  seed(null);await launch();
  const encrypted=await desktop.evaluate(({safeStorage})=>safeStorage.encryptString("fixture-only-token").toString("base64"));await desktop.close();
  seed(encrypted);await launch();await surface();
  if(peerUrl){
    await page.evaluate(({roomId,url,token})=>window.workspace.tailnet("connect",{roomId,url,token,allowAutomatic:true}),{roomId,url:peerUrl,token:peerToken});
    const peer=await page.evaluate(()=>window.workspace.tailnet("snapshot"));
    assert.ok(peer.links?.some(link=>link.allowAutomatic===true),"live peer did not retain automatic permission");
  }
  {const goals=page.locator("details.room-work-controls").first();await goals.waitFor({state:"attached"});if(!(await goals.evaluate(d=>d.open)))await goals.locator(":scope > summary").click();}const goalBox=page.getByRole("textbox",{name:"Room goal"});await goalBox.fill("Review current source changes and produce a launch follow-up.");
  await page.getByRole("button",{name:"Start room goal",exact:true}).click();
  const goal=await until(async()=>(await ipc("roomGoals","snapshot")).find(g=>g.status==="completed"),"The initial room did not finish.");
  const sources=await ipc("roomSkills","sources");assert.deepEqual(sources.map(s=>s.provider).sort(),["github","gmail","notion"]);
  {const goals=page.locator("details.room-work-controls").first();await goals.waitFor({state:"attached"});if(!(await goals.evaluate(d=>d.open)))await goals.locator(":scope > summary").click();}await page.getByLabel("Skill name",{exact:true}).fill("Release handoff");
  await page.getByLabel("Method",{exact:true}).fill("Read selected evidence, then identify the next decision.");
  await page.getByLabel("Use paired agent for automatic runs",{exact:true}).check();
  await page.getByRole("button",{name:"Save as skill",exact:true}).click();
  const card=page.locator("article.room-skill-card").filter({has:page.getByText("Release handoff",{exact:true})});
  await card.getByText("Selected sources",{exact:true}).click();
  for(const name of ["GitHub · fixture-org/fixture-repo","Gmail · Fixture design review","Notion · Fixture plan"])
    await card.getByRole("checkbox",{name,exact:true}).check();
  await card.getByLabel("Watch for changes",{exact:true}).check();
  await card.getByRole("button",{name:"Save sources",exact:true}).click();
  await page.getByText("Sources saved.",{exact:true}).waitFor();
  const [skill]=await ipc("roomSkills","snapshot");assert.deepEqual(skill.sourceKeys.slice().sort(),sources.map(s=>s.key).sort());
  assert.equal(skill.peerEnabled,true,"saved skill must preserve the room-level peer opt-in");
  const skillId=skill.id;const control=(a,p={})=>ipc("roomSkills",a,{id:skillId,...p});
  if(process.argv.includes("--configuration-only")){
    await card.getByText("Edit schedule",{exact:true}).click();
    await card.getByLabel("Frequency").selectOption("weekly");await card.getByLabel("Time",{exact:true}).fill("09:42");
    await card.getByLabel("Mon",{exact:true}).check();await card.getByLabel("Thu",{exact:true}).check();
    await card.getByRole("button",{name:"Save schedule",exact:true}).click();await page.getByText("Schedule saved.",{exact:true}).waitFor();
    await card.getByText("Selected sources",{exact:true}).click();await card.getByLabel("Watch for changes",{exact:true}).uncheck();
    await card.getByRole("button",{name:"Save sources",exact:true}).click();await page.getByText("Sources saved.",{exact:true}).waitFor();
    await card.getByRole("button",{name:"Pause skill",exact:true}).click();await card.getByRole("button",{name:"Resume skill",exact:true}).waitFor();
    await desktop.close();await launch();await surface();
    const [saved]=await ipc("roomSkills","snapshot");assert.equal(saved.id,skillId);assert.equal(saved.enabled,false);assert.equal(saved.sourceTrigger.enabled,false);
    assert.deepEqual(saved.sourceKeys,skill.sourceKeys);assert.deepEqual(saved.schedule,{kind:"weekly",hour:9,minute:42,weekdays:[1,4]});
    const roomCard=page.locator("article.room-skill-card").filter({has:page.getByText("Release handoff",{exact:true})});
    await roomCard.getByRole("button",{name:"Resume skill",exact:true}).click();await roomCard.getByRole("button",{name:"Run now",exact:true}).click();
    await until(async()=>(await results()).length===1,"Manual run through the room did not finish.");
    await page.getByRole("button",{name:"Launch review",exact:true}).click();await roomCard.getByText("Run history",{exact:true}).click();
    await roomCard.getByText(/Run now · completed/).waitFor();
    assert.equal((await desktop.evaluate(()=>globalThis.__writes)).length,0);
    const report=path.join(profileRoot,"room-skills.json");fs.writeFileSync(report,JSON.stringify({ok:true,exe,weekly:saved.schedule,
      savedMethod:saved.method.text,sourceCount:saved.sourceKeys.length,watchPausedSeparately:true,pauseSurvivedRestart:true,manualRunCompleted:true,rendererErrors:errors},null,2));
    console.log(JSON.stringify({ok:true,report}));return;
  }
  await control("observe");
  assert.equal((await results()).length,0);
  let n=0;
  for(const provider of ["github","gmail","notion"]){
    versions[provider]++;
    await desktop.evaluate((_e,v)=>{globalThis.__versions={...v};},versions);
    if(provider==="github"){
      // Advance only the fixture clock. The production interval must discover this change without a renderer request.
      await desktop.evaluate(()=>{const clock=Date.now;Date.now=()=>clock()+16*60*1000;});
    }else await control("observe");
    n++;
    await until(async()=>(await results()).length===n,"Change to "+provider+" failed to produce a room result.");
    const writes=await desktop.evaluate(()=>globalThis.__writes);assert.equal(writes.length,0);
    await control("observe");assert.equal((await results()).length,n);
  }
  const changes=await results();assert.equal(new Set(changes.map(m=>m.skillRunId)).size,3);
  const prompts=calls.map(messages=>JSON.stringify(messages));
  for(const excerpt of ["Release handoff (open, 1 comments)","Launch ownership review is ready. Revision 1","Launch review is ready for an owner. Revision 1","Read selected evidence, then identify the next decision."])
    assert.ok(prompts.some(text=>text.includes(excerpt)),"Missing current evidence or user method in model input: "+excerpt);
  assert.equal(changes[0].outputCheck.attempts,2);assert.equal(forcedRetry,true);
  const last=changes.at(-1);assert.ok(last.draftId && last.followUpDraft);
  await page.getByRole("button",{name:"Launch review",exact:true}).click();
  const article=page.locator("article.turn").filter({has:page.locator(".skill-run-evidence")}).last();
  await article.getByText("What this run used",{exact:true}).click();
  await article.locator(".skill-run-evidence").getByText(/Participants/).waitFor();
  const evidence=await ipc("roomSkills","evidence",{runId:last.skillRunId});assert.equal(evidence.sources.length,3);assert.deepEqual(evidence.sources.filter(s=>s.changed).map(s=>s.provider),["notion"]);assert.equal(evidence.outputCheck.attempts,1);
  assert.ok(evidence.sources.every(s=>/^[a-f0-9]{64}$/.test(s.version)));
  await article.locator(".follow-up-draft > summary").click();
  await article.getByRole("button",{name:"Choose destination"}).click();
  await article.getByLabel("Destination",{exact:true}).selectOption({label:"Notion · Fixture plan"});
  await article.getByRole("button",{name:"Preview action"}).click();
  await article.getByRole("button",{name:"Approve and append"}).waitFor();
  assert.equal((await desktop.evaluate(()=>globalThis.__writes)).length,0);
  await article.getByRole("button",{name:"Approve and append"}).click();
  await article.getByText("Receipt · Confirmed by provider · Notion",{exact:true}).waitFor();
  const submitted=await desktop.evaluate(()=>globalThis.__writes);assert.equal(submitted.length,1);assert.equal(submitted[0].body,last.followUpDraft);
  await page.screenshot({path:path.join(profileRoot,"room-skill.png")});
  await desktop.close();await launch();await surface();await control("observe");
  assert.equal((await results()).length,3);
  const reopened=await readChat();assert.equal(reopened.actionReceipts.filter(r=>r.status==="confirmed").length,1);
  assert.equal((await desktop.evaluate(()=>globalThis.__writes)).length,0);assert.deepEqual(errors,[]);
  // Let an actual local minute elapse with Desktop closed. Reopening must consume that missed slot exactly once.
  const scheduled=await ipc("roomSkills","save",{goalId:goal.id,name:"Scheduled release review",method:"Prepare a short release review.",sourceKeys:skill.sourceKeys,peerEnabled:true});
  const at=new Date();at.setMinutes(at.getMinutes()+1,0,0);
  if(at.getTime()-Date.now()<8000)at.setMinutes(at.getMinutes()+1);
  // Reopen the room so that the externally seeded second skill is visible to the controls.
  await page.getByRole("button",{name:"Launch review",exact:true}).click();
  const scheduleCard=page.locator("article.room-skill-card").filter({has:page.getByText("Scheduled release review",{exact:true})});
  const controls = page.locator("details.room-work-controls");
  if (!(await controls.evaluate(details => details.open))) {
    await controls.getByText("Goals and skills", { exact: true }).click();
  }
  await scheduleCard.getByText("Edit schedule",{exact:true}).click();
  await scheduleCard.getByLabel("Time",{exact:true}).fill([at.getHours(),at.getMinutes()].map(x=>String(x).padStart(2,"0")).join(":"));
  await scheduleCard.getByRole("button",{name:"Save schedule",exact:true}).click();
  await page.getByText("Schedule saved.",{exact:true}).waitFor();
  await desktop.close();
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,at.getTime()-Date.now()+800)));
  await launch();await surface();
  const scheduledRun=await until(async()=>(await ipc("roomSkills","runs",{id:scheduled.id})).find(r=>r.status==="completed"),"Missed schedule did not run after reopen.");
  assert.equal(scheduledRun.trigger,"schedule");
  const scheduledDraft=page.locator("article.turn").filter({hasText:"Draft follow-up"}).last();
  await scheduledDraft.getByText("Draft follow-up",{exact:true}).click();
  await scheduledDraft.getByRole("button",{name:"Choose destination"}).click();
  await scheduledDraft.getByLabel("Destination",{exact:true}).selectOption({label:"Notion · Fixture plan"});
  await scheduledDraft.getByRole("button",{name:"Preview action"}).click();
  assert.equal((await desktop.evaluate(()=>globalThis.__writes)).length,0,"scheduled preview must not write before approval");
  await scheduledDraft.getByRole("button",{name:"Approve and append"}).click();
  await scheduledDraft.getByText("Receipt · Confirmed by provider · Notion",{exact:true}).waitFor();
  assert.equal((await desktop.evaluate(()=>globalThis.__writes)).length,1,"scheduled approval must produce exactly one write after restart");
  await desktop.close();await launch();await surface();
  const completed=await ipc("roomSkills","runs",{id:scheduled.id});assert.equal(completed.length,1);assert.equal(completed[0].id,scheduledRun.id);
  const finalChat=await readChat();assert.ok(finalChat.messages.some(m=>m.skillRunReceipt?.id===scheduledRun.id));assert.equal(finalChat.actionReceipts.length,2);
  const peerChecks=[];
  if(peerUrl){
    const sourceRuns=await ipc("roomSkills","runs",{id:skillId});
    assert.equal(sourceRuns.filter(run=>run.status==="completed").length,3);
    for(const run of [...sourceRuns.filter(row=>row.status==="completed"),scheduledRun]) {
      const events=finalChat.messages.filter(message=>message.handoffId===run.roomGoalId);
      assert.deepEqual(events.map(event=>event.handoffStage),["sent","contributed"]);
      const advice=events[1].content.split("\n\n").slice(1).join("\n\n");
      assert.ok(advice.length>0 && events[1].peerId);
      peerChecks.push({runId:run.id,goalId:run.roomGoalId,trigger:run.trigger,changedSources:run.changedSourceKeys,
        peerId:events[1].peerId,accepted:events[0].created,contributed:events[1].created,sample:advice.slice(0,180)});
    }
    const persisted=await page.evaluate(()=>window.workspace.tailnet("snapshot"));
    assert.equal(persisted.links.find(link=>link.roomId===roomId).allowAutomatic,true);
    assert.equal(containsWorkspacePlaintext(profile, peerToken), false);
  }
  const report=path.join(profileRoot,"source-change-runs.json");
  fs.writeFileSync(report,JSON.stringify({ok:true,exe,providerTransport:"isolated HTTP fixtures",model:"deterministic loopback",providers:Object.keys(versions),completedRuns:n,backgroundPoll:true,firstDraftRetried:true,methodAndThreeProviderExcerptsReachedModel:true,
    scheduledOnReopen:scheduledRun.id,reopenedTwice:true,duplicateRuns:0,automaticWrites:0,approvedWrites:2,sourcesInExplanation:evidence.sources.length,restarted:true,rendererErrors:errors,
    livePeer:peerUrl?{url:peerUrl,automaticRuns:peerChecks.length,goals:peerChecks}:null},null,2));
  console.log(JSON.stringify({ok:true,report}));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;}).finally(async()=>{await desktop?.close().catch(()=>{});server.closeAllConnections();server.close();});
