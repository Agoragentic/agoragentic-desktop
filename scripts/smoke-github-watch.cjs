"use strict";
const {_electron}=require("playwright-core");
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const root=path.resolve(__dirname,".."), sourceMode=process.argv.includes("--source");
const exe=sourceMode?require("electron"):path.resolve(process.argv[2]);
const data=fs.mkdtempSync(path.join(root,".smoke-github-watch-")), profile=path.join(data,"profile");
const programFiles=path.join(data,"program-files"), bin=path.join(programFiles,"GitHub CLI"), tmp=path.join(data,"tmp");
for(const dir of [profile,bin,tmp,path.join(data,"gh-config")])fs.mkdirSync(dir,{recursive:true});
const fullName="fixture-owner/desktop-test", repoUrl="https://github.com/"+fullName;
const repo={id:11111,full_name:fullName,html_url:repoUrl,private:false};
function json(value){return '"'+JSON.stringify(value).replace(/\\/g,"\\\\").replace(/"/g,'\\"')+'"';}
const issue=n=>({number:n,title:n===7?"Package the installer":"Review the layout",body:"",labels:[{name:"blocked"}],html_url:repoUrl+"/issues/"+n});
const fixtureSource=`using System;
using System.IO;
using System.Linq;
class Fixture {
  static int Main(string[] args) {
    string dir=Environment.GetEnvironmentVariable("AGORA_FIXTURE");
    if(String.IsNullOrEmpty(dir)) return 9;
    string auth=Path.Combine(dir,"authorized");
    string route=args.LastOrDefault()??"";
    string log=String.Join(" ",args);
    if(args.Length>=2 && args[0]=="auth" && args[1]=="login") {
      File.WriteAllText(auth,"fixture login completed"); Console.Error.WriteLine("ABCD-1234");
      System.Threading.Thread.Sleep(150); return 0;
    }
    if(!File.Exists(auth))return 3;
    if(route=="user") Console.Write(${json({id:123456,login:"fixture-user"})});
    else if(route.StartsWith("user/repos?")) Console.Write(${json([repo])});
    else if(route=="repos/${fullName}") Console.Write(${json(repo)});
    else if(route=="repos/${fullName}/issues?state=open&per_page=50") {
      // Each scan requests this exact issue collection once.
      File.WriteAllText(Path.Combine(dir,Guid.NewGuid().ToString()+".scan"),"issues");
      if(File.ReadAllText(Path.Combine(dir,"generation"))=="2") Console.Write(${json([issue(7),issue(9)])});
      else Console.Write(${json([issue(7)])});
    } else if(route=="repos/${fullName}/pulls?state=open&per_page=50")Console.Write("[]");
    else return 4;
    return 0;
  }
}`;
const cs=path.join(tmp,"Fixture.cs");
fs.writeFileSync(cs,fixtureSource);
execFileSync(path.join(process.env.WINDIR,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),
  ["/nologo","/target:exe","/out:"+path.join(bin,"gh.exe"),cs],
  {env:{...process.env,TEMP:tmp,TMP:tmp},windowsHide:true,stdio:"pipe"});
const env={};
for(const [name,value] of Object.entries(process.env)){
  if(!/^(?:programfiles(?:\(x86\))?|localappdata|gh_.*|github_token|github_enterprise_token|agoragentic_github_client_id|electron_run_as_node|composio_api_key)$/i.test(name))env[name]=value;
}
Object.assign(env,{ProgramFiles:programFiles,"ProgramFiles(x86)":programFiles,LOCALAPPDATA:tmp,GH_CONFIG_DIR:path.join(data,"gh-config"),
  AGORAGENTIC_DESKTOP_DATA:profile,TEMP:tmp,TMP:tmp,AGORA_FIXTURE:data});
// A disposable copy shares read-only project/package files with the original. Only
// the external GitHub CLI is a fixture. Never modify the copy's linked files.
const staged=path.join(data,"desktop");
const realRoot=sourceMode?root:path.dirname(exe);
function linkTree(from,to,exclude) {
  fs.mkdirSync(to,{recursive:true});
  for(const row of fs.readdirSync(from,{withFileTypes:true})){
    if(exclude?.(row.name))continue;
    const src=path.join(from,row.name),dst=path.join(to,row.name);
    if(row.isDirectory())linkTree(src,dst);
    else if(row.isFile())fs.linkSync(src,dst);
  }
}
let launchExe=exe;
if(sourceMode){
  fs.mkdirSync(staged);
  for(const name of ["src","ui"])linkTree(path.join(root,name),path.join(staged,name));
  fs.linkSync(path.join(root,"package.json"),path.join(staged,"package.json"));
  fs.symlinkSync(path.join(root,"node_modules"),path.join(staged,"node_modules"),"junction");
  const vendor=path.join(staged,"vendor");fs.mkdirSync(vendor);
  for(const name of ["prime","prime-agent","starter"])fs.symlinkSync(path.join(root,"vendor",name),path.join(vendor,name),"junction");
}else{
  linkTree(realRoot,staged,name=>["resources","workspace-data","installed.flag"].includes(name));
  linkTree(path.join(realRoot,"resources"),path.join(staged,"resources"),name=>name==="github-cli");
  launchExe=path.join(staged,path.basename(exe));
}
const helperDir=path.join(staged,sourceMode?"vendor":"resources","github-cli");
fs.mkdirSync(helperDir);
fs.copyFileSync(path.join(bin,"gh.exe"),path.join(helperDir,"gh.exe"),fs.constants.COPYFILE_EXCL);
const scans=()=>fs.readdirSync(data).filter(n=>n.endsWith(".scan")).length;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function poll(f,message,duration=30000){
  const deadline=Date.now()+duration;
  while(Date.now()<deadline){if(await f())return;await wait(125);}
  throw Error(message);
}
let desktop,receipt={ok:false},page;
const errors=[],pids=[];
async function launch(){
desktop=await _electron.launch({executablePath:launchExe,args:sourceMode?[staged]:[],env,timeout:45000,artifactsDir:tmp});
  pids.push(await desktop.evaluate(()=>process.pid));
  page=await desktop.firstWindow();page.setDefaultTimeout(25000);page.on("pageerror",e=>errors.push(e.message));
}
async function quit(){await desktop.close();desktop=null;}
const readChat=id=>page.evaluate(id=>window.workspace.chat("get",{id}),id);
const box=()=>page.getByRole("textbox",{name:"Message your local model",exact:true});
async function say(text){await box().fill(text);await box().press("Enter");}
(async()=>{
  fs.writeFileSync(path.join(data,"generation"),"1");
  await launch();
  await page.getByRole("button",{name:"Sign in to GitHub",exact:true}).click();
  await poll(async()=>{
    const status=await page.evaluate(()=>window.workspace.githubRepo("status"));
    if(!status.authPending && !status.account && status.authMessage)throw Error(status.authMessage);
    return fs.existsSync(path.join(data,"authorized"));
  },"The disposable GitHub CLI was not used for login.");
  const picker=page.getByRole("combobox",{name:"Repository"});
  await picker.selectOption("11111");
  await page.getByRole("button",{name:"Analyze blockers",exact:true}).click();
  await page.getByRole("log").getByRole("link",{name:"Issue #7",exact:true}).waitFor();
  const history=await page.evaluate(()=>window.workspace.chat("list"));
  assert.equal(history.length,1);const id=history[0].id;
  const first=await readChat(id);assert.equal(first.githubRepo.account.id,123456);
  // Observe the OS browser handoff for this non-existent fixture URL.
  await desktop.evaluate(({shell})=>{globalThis.__fixtureLink=null;shell.openExternal=async url=>{globalThis.__fixtureLink=url;};});
  await page.getByRole("log").getByRole("link",{name:"Issue #7",exact:true}).click();
  await poll(async()=>await desktop.evaluate(()=>globalThis.__fixtureLink)===repoUrl+"/issues/7","Citation click did not reach the system browser handoff.");
  assert.equal(first.messages.at(-1).githubSources[0].url,repoUrl+"/issues/7");assert.equal(scans(),1);
  await say("watch this");await page.getByRole("button",{name:"Stop watching",exact:true}).waitFor();
  assert.equal((await readChat(id)).githubRepo.watch.enabled,true);
  await quit();fs.writeFileSync(path.join(data,"generation"),"2");
  await launch();
  await page.getByRole("log").getByRole("link",{name:"Issue #9",exact:true}).waitFor();
  const second=await readChat(id);assert.equal(scans(),2);
  assert.equal(second.messages.filter(m=>m.kind==="github-watch-update").length,1);
  assert.equal(second.messages.at(-1).githubSources.some(s=>s.url===repoUrl+"/issues/9"),true);
  await quit();await launch();await box().waitFor();
  await poll(async()=>(await readChat(id)).githubRepo.watch.lastCheckedAt>second.githubRepo.watch.lastCheckedAt,"Unchanged relaunch did not finish the GitHub check.");
  const third=await readChat(id);assert.equal(scans(),3);assert.equal(third.messages.length,second.messages.length);
  await say("stop watching");await page.getByText("Watch stopped",{exact:true}).waitFor();
  assert.equal((await readChat(id)).githubRepo.watch.enabled,false);
  await quit();await launch();await page.getByText("Watch stopped",{exact:true}).waitFor();
  await wait(1000);
  assert.equal(scans(),3);assert.equal((await readChat(id)).githubRepo.watch.enabled,false);
  assert.equal((await page.evaluate(()=>window.workspace.chat("list"))).length,1);
  assert.equal(new Set(pids).size,4);assert.deepEqual(errors,[]);
  await page.screenshot({path:path.join(data,"same-chat.png"),timeout:5000,animations:"disabled"}).catch(()=>{});
  receipt={ok:true,sourceMode,exe,externalCli:"disposable process fixture",conversationId:id,appProcessIds:pids,githubLogin:true,issueScansAcrossStarts:[1,2,3,3],
    initialSources:first.messages.at(-1).githubSources,changedSources:second.messages.at(-1).githubSources,
    citationOpened:true,unchangedWasQuiet:true,stopPersisted:true,rendererErrors:errors};
})().catch(e=>{receipt.error=e.stack;process.exitCode=1;}).finally(async()=>{
  try{if(desktop)await quit();}finally{
    const report=path.join(data,"github-watch.json");
    fs.writeFileSync(report,JSON.stringify(receipt,null,2));
    console.log(JSON.stringify({ok:receipt.ok,report,error:receipt.error}));
  }
});
