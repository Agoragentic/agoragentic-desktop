"use strict";
const { readSmokeWorkspace } = require("./smoke-workspace-storage.cjs");
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {randomUUID,createHash}=require("node:crypto");
const {execFileSync}=require("node:child_process");
const {_electron}=require("playwright-core");
const root=path.resolve(__dirname,".."),exe=process.argv[2]||require("electron");
const reports=path.join(root,"release","0.17-verification");
fs.mkdirSync(reports,{recursive:true});
const out=fs.mkdtempSync(path.join(reports,"project-note-")),profile=path.join(out,"profile"),repo=path.join(out,"repo");
fs.mkdirSync(profile);fs.mkdirSync(repo);
const file=path.join(profile,"workspace.json"),cid="release-note-chat";
const original=JSON.stringify({version:1,settings:{provider:"starter",model:""},setupComplete:true,
  conversations:[{id:cid,title:"Repository notes",updated:new Date().toISOString(),messages:[]}],workspace:{projects:[],agents:[]},
  autopilot:{enabled:false,everEnabled:true,paused:true,running:false},agentRuntime:"prime"});
fs.writeFileSync(file,original);
fs.writeFileSync(path.join(repo,"README.md"),"# Starling\n\nStarling is an offline bird survey notebook. Record the species and observation date for each sighting.\n");
fs.writeFileSync(path.join(repo,"package.json"),JSON.stringify({name:"starling-survey",version:"1.0.0",description:"An offline bird survey notebook."}));
execFileSync("git",["init","--quiet",repo],{windowsHide:true});
const sha=b=>createHash("sha256").update(b).digest("hex");
const read=()=>readSmokeWorkspace(profile);
const tasks=()=>read().conversations.find(c=>c.id===cid).messages.filter(m=>m.kind==="project-note-task").map(m=>m.projectTask);
const errors=[],launches=[],timing={};
let app,page;
async function waitFor(fn,ms=120000) {
  const end=Date.now()+ms;
  while(Date.now()<end) {const v=await fn();if(v)return v;await new Promise(resolve=>setTimeout(resolve,90));}
  throw Error("Timed out waiting for task state. "+JSON.stringify(tasks().map(t=>[t.status,t.events.at(-1).detail])));
}
async function launch() {
  const started=Date.now();
  app=await _electron.launch({executablePath:exe,args:process.argv[2]?[]:[root],
    env:{...process.env,TEMP:out,TMP:out,AGORAGENTIC_DESKTOP_DATA:profile,ELECTRON_RUN_AS_NODE:undefined},timeout:45000});
  page=await app.firstWindow();page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  await page.getByRole("button",{name:/^Repository notes(?:$| )/}).first().click();
  await page.getByRole("button",{name:"Project note",exact:true}).waitFor();
  launches.push(await app.evaluate(({app})=>({version:app.getVersion(),exe:process.execPath,pid:process.pid})));
  return Date.now()-started;
}
async function draft(objective,importProject=false) {
  await page.getByRole("button",{name:"Project note",exact:true}).click();
  const modal=page.getByRole("dialog");
  if(importProject) {
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});},repo);
    await modal.getByRole("button",{name:"Choose folder…"}).click();
  }
  await modal.getByLabel("README.md",{exact:true}).waitFor();
  await modal.getByLabel("What should the note accomplish?").fill(objective);
  const start=Date.now();
  await modal.getByRole("button",{name:"Draft locally"}).click();
  const t=await waitFor(()=>{
    const found=tasks().find(t=>t.objective===objective);
    if(found?.status==="failed")throw Error(found.events.at(-1).detail);
    return found?.status==="awaiting-approval" && found;
  });
  const card=page.locator('[data-note-id="'+t.id+'"]');
  await card.getByRole("button",{name:"Approve and create file"}).waitFor();
  assert.ok(t.draft.length>80);assert.equal(t.runtime,"Prime Agent");assert.ok(t.model);
  assert.deepEqual(t.sources.map(x=>x.name),["README.md","package.json"]);
  assert.equal(t.context.classification,"local-governance");assert.ok(t.context.policyReceipt);assert.equal(t.context.citations.length,2);
  assert.match(t.draft,/## Sources/);assert.ok(!fs.existsSync(path.join(repo,t.file)));
  return {t,card,elapsed:Date.now()-start};
}
async function run() {
  timing.startupMs=await launch();
  const migrated=read().desktopProfile;
  assert.equal(migrated.backgroundOnClose,false);assert.equal(fs.readFileSync(path.join(profile,migrated.backup),"utf8"),original);
  const first=await draft("Write two onboarding tips for a Starling survey volunteer.",true);
  timing.localDraftMs=first.elapsed;
  await page.setViewportSize({width:1440,height:1020});
  await first.card.locator("h3").scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(out,"approval.png")});
  await app.close();timing.reopenApprovalMs=await launch();
  const card=page.locator('[data-note-id="'+first.t.id+'"]'),editor=card.getByRole("textbox",{name:"Exact Markdown to create"});
  const edited=(await editor.inputValue())+"\nReviewer addition: record each observation date.\n";
  await editor.fill(edited);
  assert.ok(await card.getByRole("button",{name:"Approve and create file"}).isDisabled());
  await card.getByRole("button",{name:"Save draft edits"}).click();
  await waitFor(()=>tasks()[0].digest!==first.t.digest);
  const oldDenied=await page.evaluate(async t=>{
    try{await window.workspace.projectNotes("approve",{id:t.id,conversationId:t.conversationId,revision:t.revision,digest:t.digest});return false;}catch{return true;}
  },first.t);
  assert.equal(oldDenied,true);
  await card.getByRole("button",{name:"Approve and create file"}).click();
  const verified=await waitFor(()=>{
    const t=tasks()[0];if(t.memory?.error)throw Error(t.memory.error);
    return t.status==="completed" && t.memory?.id && t;
  });
  assert.equal(fs.readFileSync(path.join(repo,verified.file),"utf8"),edited);
  assert.equal(verified.receipt.sha256,sha(edited));
  await card.getByText(/Local file receipt/).click();
  await card.getByText("Memory checkpoint "+verified.memory.id,{exact:true}).waitFor();
  await page.screenshot({path:path.join(out,"receipt.png")});
  const second=await draft("Draft a short field note about what to record for each sighting.");
  // Terminate this disposable executable just after the real artifact is flushed and before its receipt is written.
  await app.evaluate((_electron,target)=>{
    const fs=process.getBuiltinModule("fs"),oldOpen=fs.openSync,oldSync=fs.fsyncSync;
    let artifactFd=-1;
    fs.openSync=function(file,...args){const fd=oldOpen.call(fs,file,...args);if(file===target && args[0]==="wx")artifactFd=fd;return fd;};
    fs.fsyncSync=function(fd){oldSync.call(fs,fd);if(fd===artifactFd)process.kill(process.pid,"SIGKILL");};
  },path.join(repo,second.t.file));
  const crash=app.waitForEvent("close",{timeout:30000});
  await second.card.getByRole("button",{name:"Approve and create file"}).click().catch(()=>{});
  await crash;
  assert.equal(tasks()[1].status,"writing");const artifact=path.join(repo,second.t.file),identity=fs.statSync(artifact,{bigint:true});
  timing.reopenUncertainMs=await launch();
  assert.equal(tasks()[1].status,"uncertain");
  const recovered=page.locator('[data-note-id="'+second.t.id+'"]');
  await recovered.getByRole("button",{name:"Check existing file"}).click();
  const checked=await waitFor(()=>{const t=tasks()[1];return t.receipt?.reconciled && t.memory?.id && t;});
  const after=fs.statSync(artifact,{bigint:true});
  assert.equal(identity.ino,after.ino);assert.equal(identity.mtimeNs,after.mtimeNs);
  assert.equal(checked.receipt.sha256,sha(fs.readFileSync(artifact)));
  assert.equal(fs.readdirSync(repo).filter(n=>n.startsWith("project-note-")).length,2);
  assert.deepEqual(errors,[]);assert.ok(launches.every(x=>x.version===require("../package.json").version));
  const performance=await app.evaluate(({app})=>app.getAppMetrics().map(p=>({type:p.type,cpu:p.cpu.percentCPUUsage,workingSetKiB:p.memory.workingSetSize})));
  const menu=page.locator("details").filter({has:page.locator("button[data-page=ecosystem]")}).first();
  if(!await page.locator("button[data-page=ecosystem]").isVisible())await menu.locator("summary").first().click();
  await page.locator("button[data-page=ecosystem]").click();
  const directory=page.getByLabel("Search registered integrations");
  await directory.fill("agent-os");
  await page.getByText("Agent OS Control Plane · ready",{exact:true}).click();
  await page.getByText(/agent-os\/agent_os_node.mjs/).first().waitFor();
  const catalog=await page.evaluate(()=>window.workspace.ecosystem("searchIntegrations",{query:"agent-os"}));
  assert.equal(catalog.catalogSize,112);assert.ok(catalog.entries.every(row=>row.executable===false));
  await page.screenshot({path:path.join(out,"directory.png")});
  let backgroundClose;
  if(process.argv[2] && (await page.evaluate(()=>window.workspace.settings("get"))).canRunInTray) {
    await page.getByRole("button",{name:"Settings",exact:true}).click();
    const toggle=page.getByLabel("Keep working in the tray after I close the window");
    assert.equal(await toggle.isChecked(),false);
    await toggle.check();await waitFor(()=>read().desktopProfile.backgroundOnClose===true);
    await app.close();await launch();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
    await page.getByRole("button",{name:"Settings",exact:true}).click();
    await page.getByLabel("Keep working in the tray after I close the window").uncheck();
    await waitFor(()=>read().desktopProfile.backgroundOnClose===false);
    const f=tasks()[0];
    await page.evaluate(async row=>window.workspace.projectNotes("start",{requestId:crypto.randomUUID(),objective:"Write a closing test note",sources:["README.md"],projectId:row.projectId,conversationId:row.conversationId}),f);
    const exited=app.waitForEvent("close",{timeout:30000});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close()).catch(()=>{});
    await exited;await launch();
    assert.equal(tasks()[2].status,"interrupted");
    assert.equal(fs.existsSync(path.join(repo,tasks()[2].file)),false);
    backgroundClose={offByDefault:true,explicitChoiceSurvivedRestart:true,closeWhenEnabledHidWindow:true,closeWhenDisabledInterruptedActiveTask:true};
  }
  const report={version:require("../package.json").version,exe,launches,timing,hardware:os.cpus()[0].model,ramGiB:Math.round(os.totalmem()/1024**3),
    sampledAppProcesses:performance,backupVerified:true,runtime:verified.runtime,model:verified.model,pendingApprovalRecovered:true,oldApprovalDenied:oldDenied,
    contextGovernance:verified.context,verifiedReceipt:verified.receipt,reconciledReceipt:checked.receipt,memoryCheckpointIds:[verified.memory.id,checked.memory.id],
    catalog:{count:catalog.catalogSize,commit:catalog.commit,version:catalog.version},backgroundClose,processExitAfterFlush:true,unchangedFileAfterReconciliation:true,errors,out};
  fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}
run().catch(async e=>{console.error(e.stack);if(page && !page.isClosed()) {console.error((await page.locator("body").innerText().catch(()=>"")).slice(-1300));await page.screenshot({path:path.join(out,"failure.png")}).catch(()=>{});}process.exitCode=1;}).finally(async()=>{if(app)await app.close().catch(()=>{});});
