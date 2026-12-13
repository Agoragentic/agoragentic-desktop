"use strict";
const {_electron}=require("playwright-core"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {recoverHistory}=require("../src/workspace-recovery.cjs");
const root=path.resolve(__dirname,".."),output=process.env.AG_RECOVERY_SMOKE_DIR;
if(!output||!path.isAbsolute(output)||fs.existsSync(output))throw Error("Set AG_RECOVERY_SMOKE_DIR to a new absolute test directory.");
fs.mkdirSync(output,{recursive:true});const profile=path.join(output,"profile");fs.mkdirSync(profile);
fs.writeFileSync(path.join(profile,"workspace.json"),JSON.stringify({version:1,setupComplete:true,settings:{provider:"starter"},conversations:[{id:"history",title:"Recovered history",messages:[{role:"user",content:"Historical owner instructions"}]}],autopilot:{enabled:false,paused:true,everEnabled:true}}));
let desktop;
async function launch(){desktop=await _electron.launch({executablePath:process.argv[2]||require("electron"),args:process.argv[2]?[]:[root],env:{...process.env,AGORAGENTIC_DESKTOP_DATA:profile,ELECTRON_RUN_AS_NODE:undefined},timeout:45000});return desktop.firstWindow();}
(async()=>{try{
 const originalPage=await launch();await originalPage.waitForLoadState("domcontentloaded");
 await originalPage.waitForFunction(async()=>{const status=await window.workspace.settings("backupStatus");if(status.lastError)throw Error(status.lastError);return Boolean(status.lastBackup);},undefined,{timeout:45000,polling:100});
 await desktop.evaluate(async({session})=>session.defaultSession.cookies.set({url:"https://recovery.invalid",name:"original-profile-canary",value:"do-not-copy",expirationDate:Date.now()/1000+3600}));await desktop.close();desktop=null;
 const snapshots=fs.readdirSync(path.join(profile,"backups")).filter(x=>x.endsWith(".sqlite"));assert.ok(snapshots.length);
 const database=path.join(profile,"workspace.sqlite");fs.writeFileSync(database,"synthetic damaged database");const before=fs.readFileSync(database);
 const recovered=recoverHistory(profile,path.join(profile,"backups",snapshots[0]));const page=await launch();
 const proof=await desktop.evaluate(async({app,session})=>({userData:app.getPath("userData"),sessionData:app.getPath("sessionData"),cookies:await session.defaultSession.cookies.get({url:"https://recovery.invalid"})}));
 assert.equal(path.resolve(proof.userData),path.resolve(recovered.directory));assert.equal(path.resolve(proof.sessionData),path.resolve(recovered.directory));assert.deepEqual(proof.cookies,[]);
 const history=await page.evaluate(id=>window.workspace.chat("get",{id,tail:10}),recovered.conversationIds[0]);assert.equal(history.messages[0].kind,"restored-history");assert.equal(history.messages[0].privateWork,true);assert.deepEqual(fs.readFileSync(database),before);
 await page.screenshot({animations:"disabled",path:path.join(output,"fresh-recovered-profile.png")});
 fs.writeFileSync(path.join(output,"receipt.json"),JSON.stringify({ok:true,sourceLaunch:!process.argv[2],version:await desktop.evaluate(({app})=>app.getVersion()),proof,historyCount:history.messages.length,checks:["real Electron selects child profile before ready","original persistent Chromium cookie absent in recovered profile","inert history opens through preload API","corrupted original bytes remain untouched"],scope:"Recovery chooser/relaunch callback tested separately with synthetic dialog; this run tests the actual next-process startup route. Snapshot preparation uses the matching source recovery helper."},null,2));console.log(JSON.stringify({ok:true,output}));
 }finally{if(desktop)await desktop.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
