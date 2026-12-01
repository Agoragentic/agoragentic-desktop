"use strict";
// Read-only qualification, using a GitHub CLI session the operator has already signed in to.
const { _electron } = require("playwright-core");
const { execFileSync } = require("node:child_process");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,".."), sourceMode=process.argv.includes("--source");
const executable=sourceMode?require("electron"):path.resolve(process.argv[2]);
const data=fs.mkdtempSync(path.join(root,".smoke-github-live-"));
const profile=path.join(data,"profile");
fs.mkdirSync(profile);
// Begin from an empty profile to exercise the actual first-run window.
const env={...process.env, AGORAGENTIC_DESKTOP_DATA:profile,GH_PROMPT_DISABLED:"1"};
for(const k of ["GH_TOKEN","GITHUB_TOKEN","GH_ENTERPRISE_TOKEN","GITHUB_ENTERPRISE_TOKEN","GH_HOST","AGORAGENTIC_GITHUB_CLIENT_ID","ELECTRON_RUN_AS_NODE","COMPOSIO_API_KEY"])delete env[k];
let desktop, receipt={ok:false};
const errors=[];
async function poll(check,message){
  const deadline=Date.now()+90000;
  while(Date.now()<deadline){if(await check())return;await new Promise(resolve=>setTimeout(resolve,250));}
  throw Error(message);
}
async function launch(){
  desktop=await _electron.launch({executablePath:executable,args:sourceMode?[root]:[],env,timeout:45000});
  const page=await desktop.firstWindow();page.setDefaultTimeout(60000);
  page.on("pageerror",e=>errors.push(e.name));
  return page;
}
(async()=>{
  const gh=path.join(process.env.ProgramFiles,"GitHub CLI","gh.exe");
  const identity=execFileSync(gh,["api","--hostname","github.com","user","--jq",".id"],{env,encoding:"utf8",windowsHide:true,timeout:15000}).trim();
  assert.match(identity,/^\d+$/,"A previously signed-in GitHub CLI session is required.");
  let page=await launch();
  await page.getByRole("button",{name:"Sign in to GitHub",exact:true}).click();
  await poll(async()=>String((await page.evaluate(()=>window.workspace.githubRepo("status"))).account?.id)===identity,"Sign-in did not complete.");
  const picker=page.getByRole("combobox",{name:"Repository"});
  let option=picker.locator('option[data-private="false"]');
  await picker.locator("option[data-private]").first().waitFor({state:"attached"});
  for(let i=0;i<4 && !(await option.count());i++)await page.getByRole("button",{name:"Load more repositories"}).click();
  const selected=await option.evaluateAll(options=>{
    const best=options.find(o=>o.textContent.toLowerCase().includes("agoragentic/")) || options[0];
    return best?{id:best.value,name:best.textContent.split(" · ")[0]}:null;
  });
  assert.ok(selected,"No public repository offered on the available pages.");
  await picker.selectOption(selected.id);
  await page.getByRole("button",{name:"Analyze blockers",exact:true}).click();
  await page.getByRole("log").getByRole("link",{name:"Open issues",exact:true}).waitFor();
  const history=await page.evaluate(()=>window.workspace.chat("list"));
  assert.equal(history.length,1);const id=history[0].id;
  const chat=()=>page.evaluate(id=>window.workspace.chat("get",{id}),id);
  const initial=await chat();
  const brief=initial.messages.find(msg=>msg.kind==="github-blocker-brief");
  assert.equal(initial.githubRepo.repo.private,false);
  assert.equal(initial.githubRepo.repo.fullName,selected.name);
  assert.equal(brief.githubSources.every(s=>new URL(s.url).pathname.toLowerCase().startsWith("/"+selected.name.toLowerCase()+"/")),true);
  await page.getByRole("textbox",{name:"Message your local model"}).fill("watch this");
  await page.getByRole("textbox",{name:"Message your local model"}).press("Enter");
  await page.getByRole("button",{name:"Stop watching",exact:true}).waitFor();
  const watched=(await chat()).githubRepo.watch;
  await desktop.close();desktop=null;
  page=await launch();
  await page.getByRole("button",{name:history[0].title,exact:true}).click();
  await poll(async()=>{
    const w=(await chat()).githubRepo.watch;
    return w.enabled && Date.parse(w.lastCheckedAt)>Date.parse(watched.lastCheckedAt) && !w.lastError;
  },"The live watch did not complete a fresh startup scan.");
  const after=(await chat()).githubRepo;
  assert.ok(Date.parse(after.watch.lastCheckedAt)>Date.parse(watched.lastCheckedAt));
  await page.getByRole("textbox",{name:"Message your local model"}).fill("stop watching");
  await page.getByRole("textbox",{name:"Message your local model"}).press("Enter");
  await page.getByText("Watch stopped",{exact:true}).waitFor();
  assert.equal((await chat()).githubRepo.watch.enabled,false);
  let previewedPublicTarget=null;
  if(process.argv.includes("--preview")){
    const linked=initial.githubRepo.rows.map(r=>r.url.match(/\/(?:issues|pull)\/(\d+)$/)).find(Boolean);
    assert.ok(linked,"The public repository needs an issue or pull request to preview.");
    const box=page.getByRole("textbox",{name:"Message your local model"});await box.fill("draft the follow-up");await box.press("Enter");
    const draft=page.locator(".follow-up-draft").last();await draft.locator("summary").first().click();
    await draft.getByRole("button",{name:"Choose destination"}).click();
    await draft.getByLabel("Issue or pull request number").fill(linked[1]);
    await draft.getByRole("button",{name:"Preview action"}).click();
    await draft.getByRole("button",{name:"Approve and post"}).waitFor();
    assert.match(await draft.locator(".follow-preview").innerText(),new RegExp("#"+linked[1]+"\\b"));
    await draft.getByRole("button",{name:"Cancel preview"}).click();
    assert.equal((await chat()).actionReceipts?.length||0,0);
    previewedPublicTarget=linked[0];
  }
  assert.deepEqual(errors,[]);
  receipt={ok:true,previewedPublicTarget,sourceMode,executable,publicRepository:selected.name,repoId:after.repo.id,firstCheck:watched.lastCheckedAt,restartCheck:after.watch.lastCheckedAt,sourceCount:brief.githubSources.length,flaggedItems:initial.githubRepo.rows.length,sameConversation:true,stopped:true,rendererErrors:errors,authorization:"Previously authenticated GitHub CLI, linked through the renderer"};
})().catch(error=>{receipt.error=error.message;process.exitCode=1;}).finally(async()=>{
  try{await desktop?.close();}finally{
    const report=path.join(data,"github-live.json");
    fs.writeFileSync(report,JSON.stringify(receipt,null,2));
    console.log(JSON.stringify({...receipt,report}));
  }
});
