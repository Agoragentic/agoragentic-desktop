"use strict";
// Real Electron and a disposable loopback model. No customer profile or connected account.
const { _electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const root = path.resolve(__dirname,"..");
const dir = fs.mkdtempSync(path.join(process.argv[2] || require("node:os").tmpdir(),"chat-work-"));
const profile = path.join(dir,"profile");
const calls = [], gates = [];
const errors = [];
let desktop, page;
const server = http.createServer(async (req,res)=>{
  if(req.url === "/v1/models") return res.end(JSON.stringify({data:[{id:"fixture"}]}));
  const chunks = [];
  for await (const part of req) chunks.push(part);
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const index = calls.push(input.messages.at(-1).content)-1;
  const message = {role:"assistant",content:["First answer arrived.","Edited request complete.","This should be stopped."][index]||"Unexpected reply."};
  if (index < 4) await new Promise(resolve=>{gates[index]=resolve;});
  if(!input.stream){
    res.setHeader("content-type","application/json");
    return res.end(JSON.stringify({id:"fixture",choices:[{message,finish_reason:"stop",index:0}]}));
  }
  res.writeHead(200,{"content-type":"text/event-stream"});
  for(const [delta,finish_reason] of [[message,null],[{},"stop"]])
    res.write("data: "+JSON.stringify({id:"fixture",choices:[{index:0,delta,finish_reason}]})+"\n\n");
  res.end("data: [DONE]\n\n");
});
const pause = ms => new Promise(r=>setTimeout(r,ms));
async function until(test,label) {
  for(let i=0;i<180;i++){if(await test())return;await pause(80);}
  throw Error("Missing "+label);
}
const btn = name=>page.getByRole("button",{name,exact:true}).last();
const composer = ()=>page.locator(".compose textarea").last();
async function send(text){
  await composer().fill(text); await composer().press("Enter");
}
const shot = name=>page.screenshot({animations:"disabled",path:path.join(dir,name+".png")});
async function launch(){
  desktop=await _electron.launch({executablePath:require("electron"),args:[
    // Keep Chromium painting the disposable profile while a Windows CI
    // desktop is occluded. Still exercise real input, resize and screenshots.
    ...(process.platform==="win32" ? ["--disable-backgrounding-occluded-windows","--disable-features=CalculateNativeWinOcclusion"] : []),
    root
  ],timeout:90000,
    env:{...process.env,AGORAGENTIC_DESKTOP_DATA:profile,AGORAGENTIC_DESKTOP_TEST:"1",ELECTRON_RUN_AS_NODE:undefined}});
  page=await desktop.firstWindow({timeout:90000});page.setDefaultTimeout(30000);
  page.on("pageerror",e=>errors.push(e.message));
  // DOM readiness can precede the first visible native frame on a runner
  // launching several Electron profiles. Real clicks need a visible window.
  const windowHandle=await desktop.browserWindow(page);
  await windowHandle.evaluate(win=>{if(win.isMinimized())win.restore();win.show();win.focus();});
  await page.bringToFront();
  await page.waitForFunction(()=>!document.hidden && !!window.workspace,null,{polling:100});
  await page.locator('nav button[data-page="chat"]').waitFor();
  // A visible DOM can precede the first compositor frame on a cold
  // Windows runner. Wait for painted, actionable UI before using real input.
  await page.waitForFunction(() => !document.hidden && !!document.querySelector(".quick-row"),
    null, { polling:"raf", timeout:30000 });
  await page.getByRole("button",{name:/^Prime/}).first().click({timeout:30000});
  await composer().waitFor();
}
(async()=>{
  console.log(dir);
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  fs.mkdirSync(profile);
  fs.writeFileSync(path.join(profile,"workspace.json"),JSON.stringify({
    version:1, setupComplete:true,agentRuntime:"pi",
    connections:{records:[{id:"qa-calendar",provenance:{provider:"googlecalendar"},data:{events:[
      {id:"qa",title:"Review the product launch",start:new Date(Date.now()+3600000).toISOString()}
    ]}}]},
    settings:{provider:"server",model:"fixture",endpoint:"http://127.0.0.1:"+server.address().port+"/v1"},
    conversations:[{id:"work-chat",agentId:"work-agent",title:"Prime",messages:[],updated:new Date().toISOString()}],
    personalAgents:{webTools:true,agents:[{id:"work-agent",name:"Prime",role:"Your primary agent",primary:true,avatarSeed:123,tools:["workspace.snapshot"],conversationId:"work-chat"}],checkIn:{enabled:false}},
    autopilot:{enabled:false,everEnabled:true,paused:true,running:false}
  }));
  await launch();
  await desktop.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.unmaximize();w.setSize(1360,900);});
  await send("Describe our project outline.");
  await until(()=>gates[0],"first model call");
  await page.locator(".chat-work-strip button").waitFor();
  await composer().fill("Add an initial appendix.");
  await page.locator(".compose .send").filter({hasText:"Queue"}).click();
  await page.locator(".chat-work-strip button").filter({hasText:"1 queued"}).waitFor();
  await send("Are you doing anything right now?");
  await page.locator(".chat-work-list").waitFor();
  assert.equal(calls.length,1);
  await btn("Edit").click();
  await page.getByLabel("Edit follow-up").fill("Add an edited appendix.");
  await btn("Save edit").click();
  await page.locator(".chat-work-list").getByText("Add an edited appendix.").waitFor();
  await shot("wide"); await btn("Done").click();
  await composer().fill("Keep this unsent draft");
  gates[0]();
  await until(()=>gates[1],"edited follow-up");
  assert.match(JSON.stringify(calls[1]),/edited appendix/);
  assert.doesNotMatch(JSON.stringify(calls[1]),/initial appendix/);
  gates[1]();
  await page.getByText("Edited request complete.",{exact:true}).first().waitFor();
  await page.locator(".compose .send").filter({hasText:"Send"}).waitFor();
  assert.equal(await composer().inputValue(),"Keep this unsent draft");
  await btn("Save note").click();
  assert.equal(await page.getByLabel("Note text").inputValue(),"Edited request complete.");
  await btn("Save to Knowledge").click();
  await page.locator("dialog[open]").waitFor({state:"hidden"});
  await desktop.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.unmaximize();w.setSize(900,720);});
  await send("Prepare a new outline.");
  await until(()=>gates[2],"third model call");
  await page.locator(".chat-work-strip button").click();
  await shot("compact");
  await btn("Stop this reply").click();
  gates[2]();
  await btn("Done").click();
  await until(()=>page.evaluate(async()=>!(await window.workspace.chat("work",{id:"work-chat"})).running),"cancellation");
  await desktop.close();desktop=null;
  await launch();
  const messages=await page.evaluate(async()=>(await window.workspace.chat("get",{id:"work-chat"})).messages.map(m=>m.content));
  assert.equal(messages.filter(t=>t==="Edited request complete.").length,1);
  assert(!messages.includes("This should be stopped."));
  assert.equal(calls.length,3);
  const saved=await page.evaluate(async()=>window.workspace.schedules("create",{conversationId:"work-chat",kind:"interval",intervalMinutes:60,prompt:"Report the fixture time."}));
  await send("What’s running?");
  await btn("Schedule details").click();
  await btn("Pause schedule").click();
  await btn("Resume schedule").waitFor();
  const state=await page.evaluate(async()=>window.workspace.schedules("list"));
  assert.equal(state.schedules.find(r=>r.id===saved.id).enabled,false);
  await btn("Resume schedule").click();
  await btn("Pause schedule").waitFor();
  await btn("Run now").click();
  await until(()=>gates[3],"scheduled model request");
  await btn("Stop this run").click();
  gates[3]();
  await until(()=>page.evaluate(async()=>(await window.workspace.schedules("list")).schedules[0]?.lastRun?.result==="cancelled"),"stopped schedule receipt");
  await btn("Check status").click();
  await page.locator("dialog[open]").getByText(/cancelled/).first().waitFor();
  await btn("Pause schedule").waitFor();
  await shot("details");
  await btn("Done").click();
  await page.locator('nav button[data-page="work"]').click();
  await btn("History and controls").click();
  await btn("Pause schedule").waitFor();
  await btn("Done").click();
  await btn("Today’s brief").click();
  const brief=page.locator("dialog.daily-brief");
  await brief.getByText("Review the product launch",{exact:true}).waitFor();
  await shot("today");
  await brief.getByRole("button",{name:"Schedule & sources"}).click();
  await brief.getByLabel("Brief at").selectOption("10");
  await brief.getByLabel("Check every").selectOption("60");
  await brief.getByLabel("Post a daily brief to Agent updates").check();
  assert.equal(await brief.getByLabel("Check selected connected apps").isChecked(),false);
  await shot("preferences");
  await btn("Save preferences").click();
  await brief.getByText("Preferences saved.").waitFor();
  await page.keyboard.press("Escape");
  await brief.waitFor({state:"detached"});
  await desktop.close();desktop=null;
  await launch();
  const opts=await page.evaluate(()=>window.workspace.proactive("snapshot"));
  assert.equal(opts.briefHour,10);
  assert.equal(opts.intervalMinutes,60);
  assert.equal(opts.briefing,true);
  assert.equal(opts.enabled,false);
  assert.equal(calls.length,4);
  assert.deepEqual(errors,[]);
  console.log("PASS queued edit, local status, unsent draft, save note, stop and restart, schedule stop + history in Work, Today preview, preferences after relaunch, model calls="+calls.length);
})().catch(async e=>{
  console.error(e.message,errors,"calls",calls.length);
  if(page&&!page.isClosed()){
    await shot("failure").catch(error=>console.error("Screenshot unavailable",error.message));
    console.error((await page.locator("body").innerText().catch(()=>"")).slice(-700));
  }
  process.exitCode=1;
}).finally(async()=>{ for(const gate of gates)gate(); if(desktop)await desktop.close();server.closeAllConnections();server.close();});
