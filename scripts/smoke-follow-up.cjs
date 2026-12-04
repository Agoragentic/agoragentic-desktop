"use strict";
const { readSmokeWorkspace } = require("./smoke-workspace-storage.cjs");
const { _electron }=require("playwright-core");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {accountKey}=require("../src/delegation-policy.cjs");
const root=path.resolve(__dirname,".."),run=fs.mkdtempSync(path.join(root,".smoke-follow-up-"));
const profile=path.join(run,"profile");fs.mkdirSync(profile);
const installed=process.argv[2],executablePath=installed||require("electron"),chatId="approval-chat";
const userId="desktop-smoke-user",threadId="abc123",pageId="a".repeat(32);
const title="Review approval flow",responseId="b".repeat(32);
const source=(provider,id,title,url)=>({provider,id,title,url,accountKey:accountKey("ca_fixture_"+provider),seen:true,entries:[]});
const sources=[source("gmail",threadId,"Fixture design review","https://mail.google.com/mail/u/0/#all/"+threadId),source("notion",pageId,"Fixture plan","https://www.notion.so/"+pageId)];
const env={...process.env,AGORAGENTIC_DESKTOP_DATA:profile,COMPOSIO_API_KEY:"synthetic-only",ELECTRON_RUN_AS_NODE:undefined};
for(const k of ["GH_TOKEN","GITHUB_TOKEN","GITHUB_ENTERPRISE_TOKEN","GH_ENTERPRISE_TOKEN"])delete env[k];
const at=new Date().toISOString(),repo={id:77,fullName:"fixture-org/fixture-repo",url:"https://github.com/fixture-org/fixture-repo",private:true};
function seed(token){
  const state={version:1,settings:{provider:"starter",model:""},setupComplete:true,managedUserId:userId,
    accounts:{github:{cliLinked:false,token,expiresAt:null,account:{id:8,login:"fixture-user"}}},
    composio:{pending:[],connections:["gmail","notion"].map(p=>({id:"ca_fixture_"+p,userId,provider:p,authConfigId:"ac_fixture_"+p,status:"ACTIVE"}))},
    connections:{sources:[],records:[],activity:[]},autopilot:{enabled:false,everEnabled:true,running:false,paused:true,cadenceMs:900000,steps:[],receipts:[],events:[]},
    conversations:[{id:chatId,title,updated:at,messages:[{role:"assistant",kind:"work-source-draft",privateWork:true,content:"Review this follow-up.",created:at,followUpDraft:"Original private draft."}],
      githubRepo:{selectionId:"fixture",repo,account:{id:8,login:"fixture-user"},rows:[],watch:null},workSources:{selectionId:"fixture",revision:1,selected:sources}}]};
  fs.writeFileSync(path.join(profile,"workspace.json"),JSON.stringify(state));
}
let desktop,errors=[];
async function open(){desktop=await _electron.launch({executablePath,args:installed?[]:[root],env,timeout:45000});}
const {installProviderFixtures}=require("./fixtures/provider-transport.cjs");
const fixtureTransport=()=>installProviderFixtures(desktop,root);
async function selectChat(){
  const page=await desktop.firstWindow();page.setDefaultTimeout(15000);page.on("pageerror",e=>errors.push(e.message));
  await page.getByRole("button",{name:title,exact:true}).click();
  await page.getByText("Draft follow-up",{exact:true}).click();
  return page;
}
async function main(){
  seed(null);await open();
  const token=await desktop.evaluate(({safeStorage})=>safeStorage.encryptString("synthetic-github-token").toString("base64"));await desktop.close();await new Promise(resolve=>setTimeout(resolve,1000));
  seed(token);await open();await fixtureTransport();let page=await selectChat();
  const body="Release handoff — approved for review.\n\nPlease confirm the owner & timeline.";
  await page.getByRole("button",{name:"Edit follow-up",exact:true}).click();
  await page.getByLabel("Follow-up text").fill(body);await page.getByRole("button",{name:"Save edit",exact:true}).click();await page.getByLabel("Follow-up text").waitFor({state:"hidden"});
  const pick=async provider=>{
    const chooser=page.getByRole("button",{name:"Choose destination",exact:true});if(await chooser.count())await chooser.click();
    const options=page.getByLabel("Destination",{exact:true});await options.selectOption({label:{gmail:"Gmail · Fixture design review",notion:"Notion · Fixture plan",github:"GitHub · fixture-org/fixture-repo"}[provider]});
    if(provider==="gmail")await page.getByLabel("Recipient email",{exact:true}).fill("reviewer@example.test");
    if(provider==="github")await page.getByLabel("Issue or pull request number",{exact:true}).fill("7");
    await page.getByRole("button",{name:"Preview action",exact:true}).click();
    try{await page.getByRole("heading",{name:"Review before approving"}).waitFor();}catch(e){throw Error("Preview "+provider+" failed: "+(await page.locator(".follow-up-draft .status").innerText())+" "+JSON.stringify(await desktop.evaluate(()=>globalThis.__unhandled)));}
    assert.equal(await page.locator(".follow-panel > .follow-preview .follow-body").textContent(),expectedBody);
  };
  let expectedBody=body;
  await pick("gmail");await page.getByRole("button",{name:"Cancel preview"}).click();
  const writes=()=>desktop.evaluate(()=>globalThis.__writes);assert.equal((await writes()).length,0);
  const receipts=[];
  for(const provider of ["gmail","github","notion"]){
    await pick(provider);assert.equal((await writes()).length,receipts.length);
    if(provider==="gmail"){await page.screenshot({path:path.join(run,"approval.png")});}
    await page.getByRole("button",{name:{gmail:"Approve and send",github:"Approve and post",notion:"Approve and append"}[provider],exact:true}).click();
    const count=receipts.length+1;
    await page.waitForFunction(n=>[...document.querySelectorAll(".follow-receipt summary")].filter(s=>s.textContent.includes("Confirmed by provider")).length===n,count,{timeout:14000}).catch(async()=>{throw Error("No confirmed "+provider+" receipt: "+await page.locator(".follow-panel").textContent()+" "+await page.locator(".follow-up-draft .status").textContent());});
    const list=await writes();assert.equal(list.length,count);const obj=list.at(-1);assert.equal(obj.provider,provider);
    if(provider==="gmail"){
      assert.equal(obj.threadId,"abc123");assert.match(obj.raw,/^To: reviewer@example\.test\r?$/im);assert.match(obj.raw,/In-Reply-To: <fixture-1@example\.test>/i);
      const payload=obj.raw.split(/\r?\n\r?\n/);let sent=payload.slice(1).join("\r\n\r\n");if(/Content-Transfer-Encoding: base64/i.test(payload[0]))sent=Buffer.from(sent,"base64").toString("utf8");
      assert.equal(sent.replaceAll("\r\n","\n"),body);
    }else assert.equal(obj.body,body);
    receipts.push(provider);
  }
  // Use a new draft revision so the target-change case is a distinct action.
  await page.getByRole("button",{name:"Edit follow-up",exact:true}).click();
  expectedBody=body+"\nTarget-change rehearsal.";
  await page.getByLabel("Follow-up text").fill(expectedBody);
  await page.getByRole("button",{name:"Save edit",exact:true}).click();await page.getByLabel("Follow-up text").waitFor({state:"hidden"});
  // A provider target may change after approval preview but before the write.
  // The original preview must be rejected and no external write may occur.
  await pick("github");
  await desktop.evaluate(()=>{globalThis.__mutateIssue=true;});
  await page.getByRole("button",{name:"Approve and post",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector(".follow-up-draft > .status")?.textContent.includes("changed"),null,{timeout:14000});
  assert.equal((await writes()).length,3);
  await desktop.evaluate(()=>{globalThis.__mutateIssue=false;});
  // The provider can accept a request and lose the response. The reservation
  // must become unconfirmed and survive restart without offering a replay.
  await pick("gmail");
  await desktop.evaluate(()=>{globalThis.__dropGmailWrite=true;});
  await page.getByRole("button",{name:"Approve and send",exact:true}).click();
  const end=Date.now()+14000;
  while(!(await desktop.evaluate(()=>globalThis.__attempts.filter(a=>a.provider==="gmail").length===2))){
    if(Date.now()>end)throw Error("The second Gmail dispatch never reached the transport.");
    await new Promise(r=>setTimeout(r,100));
  }
  const inFlight=readSmokeWorkspace(profile).conversations.find(c=>c.id===chatId);
  assert.equal(inFlight.actionReceipts.at(-1).status,"sending");assert.equal((await writes()).length,3);
  await desktop.close();await open();await fixtureTransport();page=await selectChat();
  await page.getByText("Receipt · Confirmed by provider · Notion",{exact:true}).waitFor();
  await page.getByText("Receipt · Delivery unconfirmed · Gmail",{exact:true}).waitFor();
  assert.equal(await page.locator(".follow-receipt").count(),4);assert.equal(await page.getByRole("button",{name:"Approve and send",exact:true}).count(),0);assert.deepEqual(await writes(),[]);assert.deepEqual(errors,[]);
  const composer=page.locator(".compose textarea");
  await composer.fill("draft the follow-up");await composer.press("Enter");
  await page.waitForFunction(()=>document.querySelectorAll(".follow-up-draft").length===2 || document.querySelector(".chat-error")?.textContent?.trim(),null,{timeout:120000}).catch(async error=>{
    throw Error(error.message+" · "+await page.locator(".chat-error").allTextContents()+" · "+JSON.stringify(await desktop.evaluate(()=>globalThis.__unhandled)));
  });
  assert.equal(await page.locator(".chat-error").first().textContent(),"", "Draft generation error: "+await page.locator(".chat-error").allTextContents());
  const generated=page.locator(".follow-up-draft").last();await generated.locator("summary").first().click();
  await generated.getByRole("button",{name:"Edit follow-up",exact:true}).click();
  const original=await generated.getByLabel("Follow-up text").inputValue();assert.ok(original.trim().length>8);
  const edited="The launch review is ready. Please confirm ownership.";
  await generated.getByLabel("Follow-up text").fill(edited);await generated.getByRole("button",{name:"Save edit"}).click();
  await generated.getByRole("button",{name:"Choose destination"}).click();
  await generated.getByLabel("Destination",{exact:true}).selectOption({label:"Notion · Fixture plan"});
  await generated.getByRole("button",{name:"Preview action"}).click();
  assert.equal(await generated.locator(".follow-preview .follow-body").textContent(),edited);
  await generated.getByRole("button",{name:"Approve and append"}).click();
  await generated.getByText("Receipt · Confirmed by provider · Notion",{exact:true}).waitFor();
  assert.deepEqual(await writes(),[{provider:"notion",body:edited}]);assert.deepEqual(errors,[]);
  const evidence={ok:true,generatedDraftEditedAndAppended:true,executablePath,normalRenderer:true,syntheticHttp:true,oldDraftMigrated:true,exactBody:true,recipient:"reviewer@example.test",cancelledWithoutWrite:true,providers:receipts,restarted:true,targetChangeRejected:true,closedDuringProviderWrite:true,interruptedReservationUnconfirmed:true,duplicateWrites:0,errors};
  const filename=path.join(run,"approval-receipts.json");fs.writeFileSync(filename,JSON.stringify(evidence,null,2));console.log(JSON.stringify({...evidence,filename}));
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(async()=>{await desktop?.close().catch(()=>{});});
