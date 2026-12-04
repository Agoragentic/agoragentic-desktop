"use strict";
// Real Electron/main/preload/UI with an isolated profile and a loopback inference fixture.
const {_electron}=require("playwright-core"),fs=require("node:fs"),path=require("node:path"),http=require("node:http"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,".."),output=process.env.AG_RELIABILITY_SMOKE_DIR;
if(!output||!path.isAbsolute(output)||fs.existsSync(output))throw Error("Set AG_RELIABILITY_SMOKE_DIR to a new absolute test directory.");
fs.mkdirSync(output,{recursive:true});const profile=path.join(output,"profile");fs.mkdirSync(profile);
const requests=[],errors=[];let desktop,partialResolve,finishResponse;
const server=http.createServer(async(req,res)=>{
 let raw="";for await(const data of req)raw+=data;const body=raw?JSON.parse(raw):{};requests.push({path:req.url,stream:body.stream===true});
 if(req.url.endsWith("/models")){res.setHeader("content-type","application/json");res.end(JSON.stringify({data:[{id:"synthetic-model"}]}));return;}
 if(body.stream){res.writeHead(200,{"content-type":"text/event-stream"});res.write('data: '+JSON.stringify({choices:[{delta:{content:"A visible partial reply"}}]})+'\n\n');
  finishResponse=()=>{if(!res.destroyed){res.end('data: '+JSON.stringify({choices:[{delta:{content:" completed."}}]})+'\n\ndata: [DONE]\n\n');}};partialResolve?.();return;}
 res.setHeader("content-type","application/json");res.end(JSON.stringify({choices:[{message:{content:"A synthetic answer."}}]}));
});
async function launch(){desktop=await _electron.launch({executablePath:process.argv[2]||require("electron"),args:process.argv[2]?[]:[root],env:{...process.env,AGORAGENTIC_DESKTOP_DATA:profile,ELECTRON_RUN_AS_NODE:undefined},timeout:45000});const p=await desktop.firstWindow();p.setDefaultTimeout(15000);p.on("pageerror",e=>errors.push(e.message));return p;}
async function send(p,text){await p.locator("textarea").last().fill(text);await p.getByRole("button",{name:/^Send/}).click();}
async function bounded(promise){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error("Timed out waiting for the loopback fixture.")),15000))]);}finally{clearTimeout(timer);}}
(async()=>{
 await new Promise(r=>server.listen(0,"127.0.0.1",r));const endpoint=`http://127.0.0.1:${server.address().port}/v1`;
 fs.writeFileSync(path.join(profile,"workspace.json"),JSON.stringify({version:1,setupComplete:true,agentRuntime:"desktop",settings:{provider:"server",endpoint,model:"synthetic-model",uiScale:1,modelIdleMinutes:15},conversations:[{id:"test",title:"Reliability test",messages:[{role:"user",content:"Preserved history"}]}],workspace:{agents:[],projects:[]},autopilot:{enabled:false,paused:true,everEnabled:true}}));
 try{
  let p=await launch();await p.getByRole("button",{name:"Reliability test",exact:true}).click();
  let partial=new Promise(r=>partialResolve=r);await send(p,"Say hello briefly.");await bounded(partial);await p.locator(".reply-stream").getByText("A visible partial reply",{exact:true}).waitFor();
  await p.screenshot({animations:"disabled",path:path.join(output,"streaming-light.png")});finishResponse();await p.getByRole("log",{name:"Conversation timeline"}).getByText("A visible partial reply completed.",{exact:true}).waitFor();
  partial=new Promise(r=>partialResolve=r);await send(p,"Say goodbye briefly.");await bounded(partial);await p.getByRole("button",{name:"Cancel this reply",exact:true}).click();finishResponse();
  await p.locator(".working-line").waitFor({state:"hidden"});
  const saved=await p.evaluate(()=>window.workspace.chat("get",{id:"test",tail:100}));assert.equal(saved.messages.filter(x=>x.content==="A visible partial reply completed.").length,1);
  await p.evaluate(()=>window.workspace.settings("chatModel",{kind:"starter"}));
  const prefs=await p.evaluate(()=>window.workspace.settings("get"));assert.equal(prefs.modelIdleMinutes,15);
  await desktop.close();desktop=null;p=await launch();await p.getByRole("button",{name:"Reliability test",exact:true}).click();await p.getByRole("log",{name:"Conversation timeline"}).getByText("A visible partial reply completed.",{exact:true}).waitFor();
  const restored=await p.evaluate(()=>window.workspace.chat("get",{id:"test",tail:100}));assert.equal(restored.messages.filter(x=>x.content==="A visible partial reply completed.").length,1);assert.ok(fs.existsSync(path.join(profile,"workspace.sqlite")));
  await p.getByRole("button",{name:"Work",exact:true}).click();await p.getByRole("region",{name:"Work overview",exact:true}).waitFor();await p.getByRole("button",{name:"All work",exact:true}).waitFor();await p.screenshot({animations:"disabled",path:path.join(output,"work-light.png")});
  const portable=path.join(output,"native.agbackup");
  await desktop.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({filePath:file,canceled:false});dialog.showOpenDialog=async()=>({filePaths:[file],canceled:false});},portable);
  const exported=await p.evaluate(()=>window.workspace.settings("exportBackup",{passphrase:"synthetic-native-backup-passphrase"}));assert.equal(exported.saved,true);
  const preview=await p.evaluate(()=>window.workspace.settings("previewBackup",{passphrase:"synthetic-native-backup-passphrase"}));
  const imported=await p.evaluate(token=>window.workspace.settings("restoreBackupHistory",{token}),preview.token);assert.ok(imported.restored>0);
  const archive=await p.evaluate(id=>window.workspace.chat("get",{id,tail:100}),imported.conversationIds[0]);assert.equal(archive.messages[0].privateWork,true);
  const rejected=await p.evaluate(async id=>{try{await window.workspace.chat("send",{id,text:"Send email now"});return false;}catch(e){return /read-only/.test(e.message);}},archive.id);assert.equal(rejected,true);
  await p.screenshot({animations:"disabled",path:path.join(output,"after-restart.png")});assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(output,"receipt.json"),JSON.stringify({ok:true,sourceLaunch:!process.argv[2],version:await desktop.evaluate(({app})=>app.getVersion()),requests,errors,checks:["real main/preload/UI streamed partial text","cancel discarded late answer","preferences preserved through composer model switch","SQLite migration and reply survived restart","Work overview rendered","encrypted backup export/preview/inert import through IPC","restored chat rejected execution"]},null,2));console.log(JSON.stringify({ok:true,output}));
 }finally{if(desktop)await desktop.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;server.close();});
