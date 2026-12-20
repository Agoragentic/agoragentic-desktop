"use strict";
// Actual Electron main/preload/UI and two read-only workspace instances. All
// profiles/messages/keys are synthetic; no provider or existing user profile.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict"), net = require("node:net");
const { _electron } = require("playwright-core");
const { createRemoteWorkspaces } = require("../src/remote-workspace.cjs");
const http = require("node:http");
const root = path.resolve(__dirname, ".."), output = process.env.AG_PARITY_SMOKE_DIR;
if (!output || !path.isAbsolute(output) || fs.existsSync(output)) throw Error("Set AG_PARITY_SMOKE_DIR to a fresh absolute isolated directory.");
fs.mkdirSync(output, { recursive:true }); const profile = path.join(output,"profile"); fs.mkdirSync(profile);
fs.writeFileSync(path.join(profile,"workspace.json"),JSON.stringify({version:1,setupComplete:true,agentRuntime:"desktop",settings:{provider:"starter",model:""},updates:{auto:false},usageReporting:{enabled:false},autopilot:{enabled:false,everEnabled:true,paused:true},
 personalAgents:{agents:[{id:"gateway-agent",name:"Gateway agent",model:{provider:"openai",model:"unconfigured-model"}}]},
 messagingGateways:{configs:{discord:{enabled:true,paused:true,channelId:"123",ownerId:"77",agentId:"gateway-agent",revision:"synthetic-grant",replyModel:{provider:"starter",model:"agoragentic-starter",label:"Included Qwen starter",destination:"This computer"}}},ledger:{old:{id:"old",runId:"old-run",platform:"discord",state:"unknown",messageId:"1",failureStage:"resource-wait",progress:{stage:"resource-wait",reasonCode:"memory-headroom",at:1}},...Object.fromEntries(Array.from({length:6},(_,i)=>["recent"+i,{id:"recent"+i,runId:"recent"+i,platform:"discord",state:"completed",receiptProjected:true,messageId:String(i+2)}]))}},
 conversations:[{id:"local-test",title:"Parity smoke",messages:[{role:"user",content:"LOCAL SYNTHETIC CANARY"}]},{id:"gateway-test",title:"Gateway transcript",messagingContext:"synthetic-context",messages:[{role:"assistant",content:"Synthetic prepared reply",kind:"gateway-reply",gatewayRunId:"native-prepared",gatewayDelivery:"prepared",gatewaySource:{platform:"discord"}}]}]}));
let hostState={conversations:[{id:"remote-test",title:"REMOTE SYNTHETIC ROADMAP",messages:[{role:"assistant",content:"REMOTE SYNTHETIC RESULT"}]},{id:"private-test",title:"NOT SHARED",messages:[{content:"UNSHARED CANARY"}]}],chatSchedules:[],modelLibrary:{models:{}}};
let deferNext=false,requestBegan,releaseServer;
const host=createRemoteWorkspaces({getState:()=>structuredClone(hostState),updateState:fn=>{const s=structuredClone(hostState);fn(s);hostState=s;},encrypt:x=>"synthetic:"+x,decrypt:x=>x.slice(10),serverFactory:handler=>http.createServer(async(req,res)=>{if(deferNext&&req.url.includes("/models")){deferNext=false;requestBegan?.();await new Promise(r=>releaseServer=r);}handler(req,res);})});
let desktop; const errors=[]; const receipt={schema:"agoragentic.desktop.parity-native.v1",platform:process.platform,status:"failed",liveProviders:false,sshChild:false,checks:[]};
async function launch(){ desktop=await _electron.launch({executablePath:process.argv[2]||require("electron"),args:process.argv[2]?[]:[root],env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,AGORAGENTIC_DESKTOP_DATA:profile},timeout:45000});const p=await desktop.firstWindow();p.setDefaultTimeout(15000);p.on("pageerror",e=>errors.push(e.message));return p; }
async function click(p,name){await (name==="Messages"?p.locator('button[data-page="chat"]'):p.getByRole("button",{name,exact:true})).click();}
(async()=>{
 try{
  const reservation=net.createServer();await new Promise(r=>reservation.listen(0,"127.0.0.1",r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
  const shared=await host.rpc("share",{conversationIds:["remote-test"],port,confirmReadAccess:true});
  let p=await launch();receipt.version=await desktop.evaluate(({app})=>app.getVersion());receipt.packaged=await desktop.evaluate(({app})=>app.isPackaged);
  await click(p,"Messages");await p.getByText("Parity smoke",{exact:true}).click();
  await click(p,"Choose a chat model");await p.getByText(/^Local conversation mode: Direct model\./).waitFor();await click(p,"Close");
  await click(p,"Connectors");await p.locator("summary").getByText("Technical connections and tools",{exact:true}).click();
  await p.locator("summary").getByText("Messaging replies",{exact:true}).click();
  await p.getByText(/^Pinned model: Included Qwen starter\. Destination: This computer\./).waitFor();
  assert.equal(await p.getByLabel("Discord channel ID",{exact:true}).inputValue(),"123");
  await p.getByRole("button",{name:"Acknowledge without retry",exact:true}).waitFor();
  await p.getByText("Unconfirmed · Earlier setup · Channel unknown · source message 1 · Waiting for resources (memory headroom)",{exact:true}).waitFor();
  // Leave a real connector form focused while a separate ledger write reaches
  // the main process through IPC. Do not remount or manually refresh the panel.
  const slackChannel=p.getByLabel("Slack channel ID",{exact:true}),slackOwner=p.getByLabel("Slack owner ID",{exact:true}),slackToken=p.getByLabel("Slack bot token",{exact:true});
  await slackChannel.fill("synthetic-unsaved-channel");await slackOwner.fill("synthetic-unsaved-owner");await slackToken.fill("synthetic-unsaved-token");
  await slackToken.focus();await slackToken.evaluate(node=>node.setSelectionRange(3,8));
  const panelStore=require("../src/store.cjs").openStore(profile);
  panelStore.updateState(s=>{s.messagingGateways.ledger.panel={id:"panel",runId:"native-panel",platform:"discord",channelId:"123",ownerId:"77",revision:"synthetic-grant",completedAt:Date.now(),messageId:"native-panel-source",providerMessageId:"synthetic-panel-provider",state:"completed",receiptProjected:false};});panelStore.close();
  await p.evaluate(async()=>{await window.workspace.chat("pin",{id:"local-test",on:true});await window.workspace.messagingGateways("tick");});
  await p.getByRole("article").filter({has:p.getByLabel("Discord channel ID",{exact:true})}).getByText(/^Channel 123 · source message native-panel-source · Delivered · answer unverified · /).waitFor();
  assert.equal(await slackChannel.inputValue(),"synthetic-unsaved-channel");assert.equal(await slackOwner.inputValue(),"synthetic-unsaved-owner");
  assert.deepEqual(await slackToken.evaluate(node=>({value:node.value,focused:document.activeElement===node,start:node.selectionStart,end:node.selectionEnd})),{value:"synthetic-unsaved-token",focused:true,start:3,end:8});
  receipt.checks.push("open messaging panel receives a completed ledger receipt through real IPC without replacing an unsaved form or its caret");
  await p.getByRole("article").filter({has:p.getByLabel("Discord channel ID",{exact:true})}).getByRole("button",{name:"Stop replies",exact:true}).click();
  assert.equal((await p.evaluate(()=>window.workspace.messagingGateways("snapshot"))).gateways.discord.enabled,false);
  await click(p,"Messages");await p.getByText("Gateway transcript",{exact:true}).click();
  await p.getByLabel("Gateway delivery status",{exact:true}).getByText("Prepared · delivery not yet confirmed",{exact:true}).waitFor();
  // Seed only a synthetic terminal ledger result, then use actual IPC to reload
  // the SQLite revision and project its receipt while this chat remains open.
  const fixtureStore=require("../src/store.cjs").openStore(profile);fixtureStore.updateState(s=>{s.messagingGateways.ledger.native={id:"native",runId:"native-prepared",platform:"discord",messageId:"99",providerMessageId:"synthetic-provider-id",state:"completed",receiptProjected:false};});fixtureStore.close();
  await p.evaluate(async()=>{await window.workspace.chat("pin",{id:"gateway-test",on:true});await window.workspace.messagingGateways("tick");});
  await p.getByLabel("Gateway delivery status",{exact:true}).getByText("Delivered to discord",{exact:true}).waitFor();
  await p.getByRole("log",{name:"Conversation timeline"}).getByText(/Reply delivery confirmed by discord.*synthetic-provider-id/).waitFor();
  receipt.checks.push("gateway UI uses persisted model destination and exposes older unresolved receipts", "open chat delivery badge and durable receipt refresh through real IPC");
  await click(p,"Connectors");await p.locator("summary").getByText("Technical connections and tools",{exact:true}).click();
  await p.locator("summary").getByText("Capability and testing inventory",{exact:true}).click();await p.getByRole("searchbox",{name:"Search capabilities"}).fill("Remote workspace");await p.getByText("Remote workspace · SSH",{exact:true}).waitFor();
  await p.locator("summary").getByText("Remote workspaces",{exact:true}).click();
  await p.locator("summary").getByText("Share selected conversations",{exact:true}).click();await p.getByRole("checkbox",{name:"Parity smoke",exact:true}).check();
  const localPort=net.createServer();await new Promise(r=>localPort.listen(0,"127.0.0.1",r));const sharePort=localPort.address().port;await new Promise(r=>localPort.close(r));
  await p.getByLabel("Local workspace port",{exact:true}).fill(String(sharePort));await p.getByLabel(/^Allow paired readers/).check();await click(p,"Enable sharing / replace access key");
  const sourceHost=(await p.evaluate(()=>window.workspace.remoteWorkspaces("snapshot"))).sharing.hostId;await p.getByText("This Desktop’s host identity: "+sourceHost,{exact:true}).waitFor();
  await click(p,"Stop sharing");await p.getByText("Sharing stopped. The saved access key has been revoked.",{exact:true}).waitFor();
  await p.locator("summary").getByText("Share selected conversations",{exact:true}).click();await p.getByText("This Desktop’s host identity: "+sourceHost,{exact:true}).waitFor();
  receipt.checks.push("Direct model capability readiness displayed", "searchable source-bound capability inventory", "sharing host identity visible after apply and reopen; stop status accurate");
  await p.locator("summary").getByText("Connect another Desktop",{exact:true}).click();
  await p.getByLabel("Server origin",{exact:true}).fill("http://127.0.0.1:"+port);await p.getByLabel("Workspace access key",{exact:true}).fill(shared.accessKey);
  await click(p,"Check server");await click(p,"Confirm host and connect");await click(p,"Search");await p.getByText("REMOTE SYNTHETIC ROADMAP",{exact:true}).waitFor();await click(p,"View messages");await p.getByText("REMOTE SYNTHETIC RESULT",{exact:true}).waitFor();
  assert.equal(await p.getByText("UNSHARED CANARY",{exact:true}).count(),0);
  await p.screenshot({path:path.join(output,"remote-workspace-light.png"),animations:"disabled"});
  receipt.checks.push("actual main/preload/renderer paired HTTP reader", "selected messages visible; unshared data excluded");
  const before=await p.evaluate(()=>window.workspace.remoteWorkspaces("snapshot"));assert.equal(before.connections.length,1);assert.equal(before.receipts.length,2);
  deferNext=true;let timeout;const began=new Promise((resolve,reject)=>{requestBegan=resolve;timeout=setTimeout(()=>reject(Error("Delayed fixture was not reached.")),15000);});
  await click(p,"Models");await began;clearTimeout(timeout);await click(p,"Messages");
  // Renderer disposal posts cancellation before a subsequent IPC observation.
  await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));releaseServer();
  assert.equal((await p.evaluate(()=>window.workspace.remoteWorkspaces("snapshot"))).receipts.length,2);
  receipt.checks.push("navigation cancels pending remote read without a completed receipt");
  const file=path.join(output,"synthetic.agbackup");await desktop.evaluate(({dialog},f)=>{dialog.showSaveDialog=async()=>({filePath:f,canceled:false});dialog.showOpenDialog=async()=>({filePaths:[f],canceled:false});},file);
  await p.evaluate(()=>window.workspace.settings("exportBackup",{passphrase:"synthetic-parity-backup-passphrase"}));
  const preview=await p.evaluate(()=>window.workspace.settings("previewBackup",{passphrase:"synthetic-parity-backup-passphrase"}));
  assert.equal(preview.provenance.sha256.length,64);
  await p.evaluate(token=>window.workspace.settings("restoreBackupHistory",{token}),preview.token);
  await desktop.close();desktop=null;p=await launch();
  const restoredGateway=await p.evaluate(()=>window.workspace.messagingGateways("snapshot"));
  const unresolved=restoredGateway.receipts.find(r=>r.id==="old");
  assert.equal(unresolved.failureStage,"resource-wait");assert.equal(unresolved.progress.reasonCode,"memory-headroom");
  receipt.checks.push("bounded failure stage renders in the native panel and persists through restart");
  const after=await p.evaluate(()=>window.workspace.remoteWorkspaces("snapshot"));assert.equal(after.connections[0].id,before.connections[0].id);assert.equal(after.receipts.length,2);
  const backup=await p.evaluate(()=>window.workspace.settings("backupStatus"));assert.equal(backup.receipts.length,2);
  const result=await p.evaluate(id=>window.workspace.remoteWorkspaces("read",{id,operation:"models"}),after.connections[0].id);assert.equal(result.data.entries[0].provider,"starter");
  await p.evaluate(id=>window.workspace.remoteWorkspaces("disconnect",{id}),after.connections[0].id);assert.equal((await p.evaluate(()=>window.workspace.remoteWorkspaces("snapshot"))).connections.length,0);
  receipt.checks.push("OS-encrypted pairing and receipts survive restart", "backup provenance and import receipts survive restart", "disconnect removes saved pairing");assert.deepEqual(errors,[]);receipt.status="passed";
 }finally{if(desktop)await desktop.close();await host.close();receipt.errors=errors;fs.writeFileSync(path.join(output,"receipt.json"),JSON.stringify(receipt,null,2));}
})().catch(error=>{fs.writeFileSync(path.join(output,"failure.txt"),error.stack||error.message);console.error(error);process.exitCode=1;});
