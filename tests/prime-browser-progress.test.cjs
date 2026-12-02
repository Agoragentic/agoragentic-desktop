"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {EventEmitter}=require("node:events");
const {PassThrough,Writable}=require("node:stream");
const {createAgentBrowser}=require("../src/agent-browser.cjs");
const {createPrimeTurn}=require("../src/prime-turn.cjs");
const {openStore}=require("../src/store.cjs");
const persistence=require("../src/prime-persistence.cjs");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");

class FakeWindow extends EventEmitter {
  constructor(options){super();this.url="";this.destroyed=false;this.webContents=new EventEmitter();
    this.webContents.setWindowOpenHandler=()=>{};this.webContents.getURL=()=>this.url;
    this.webContents.getTitle=()=>"Fixture";this.webContents.getUserAgent=()=>"Fixture";this.webContents.isLoading=()=>false;
    this.webContents.executeJavaScriptInIsolatedWorld=async(_world,scripts)=>{
      if(scripts[0]?.code.includes(".click()")) {
        FakeWindow.clickEffects++;
        if(FakeWindow.failClick){FakeWindow.failClick=false;throw Error("connection lost after click")}
      }
      return {url:this.url,title:"Fixture",text:"fixture",
      elements:[{id:"1",kind:"button",label:"Continue",href:null}]};
    };
    this.webContents.executeJavaScript=async code=>{
      if(FakeWindow.failClick){FakeWindow.failClick=false;FakeWindow.clickEffects++;throw Error("connection lost after click")};
      setImmediate(()=>this.webContents.emit("did-stop-loading"));return null};
  }
  async loadURL(url){this.url=url;this.webContents.emit("did-navigate",{},url);return this;}
  isDestroyed(){return this.destroyed} isVisible(){return false} show(){} hide(){} focus(){}
  close(){this.destroyed=true;this.emit("closed")}
}
function browser(){return createAgentBrowser({BrowserWindow:FakeWindow,session:{fromPartition:()=>({setPermissionRequestHandler(){}})},trustCheck:async()=>null,queueApproval:()=> "approval"});}
function runner(events){return ()=>{const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();let i=0;
  child.stdin=new Writable({write(bytes,_enc,done){const e=events[i++];if(e)setImmediate(()=>{child.stdout.write(JSON.stringify(e)+"\n");if(e.kind==="assistant")child.emit("close",0)});done();}});
  child.kill=()=>true;return child;};}
const base={endpoint:"http://127.0.0.1:1234/v1",model:"fixture",messages:[{role:"user",content:"Read"}]};
const call=(id,name,args={})=>({kind:"tool_call",call_id:id,name,arguments:args});

test("actual browser tools reach a second page and persist same-page duplicate blocking",async t=>{
  FakeWindow.clickEffects=0;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"prime-browser-progress-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const store=openStore(dir),runId="browser-run",app=browser(),who={agentId:"orbit",agentName:"Orbit"},extra=app.tools(who);
  const reserve=request=>store.updateState(state=>persistence.reserveTool(state,runId,request));
  const progress=async value=>store.updateState(state=>persistence.saveProgress(state,runId,value));
  const run=createPrimeTurn(".",{spawn:runner([call("open","browser_open",{url:"https://one.test"}),call("read1","browser_read"),call("click-page1","browser_click",{id:"1"}),call("open2","browser_open",{url:"https://two.test"}),call("read2","browser_read"),call("click-page2","browser_click",{id:"1"}),{kind:"assistant",text:"done"}])});
  const result=await run({...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra},reserveTool:reserve,onProgress:progress});
  assert.equal(result.text,"done");
  assert.equal(FakeWindow.clickEffects,2);
  assert.equal(Object.keys(store.getState().primeToolJournal).length,2);

  const duplicate=createPrimeTurn(".",{spawn:runner([call("click1","browser_click",{id:"1"}),call("click2","browser_click",{id:"1"})])});
  await assert.rejects(duplicate({...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra},reserveTool:reserve,onProgress:progress}),/unconfirmed prior outcome/);
  assert.equal(FakeWindow.clickEffects,2);
});

test("recreated browser cannot bypass an unknown same-page effect hold",async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"prime-browser-unknown-"));
  const store=openStore(dir),who={agentId:"orbit",agentName:"Orbit"};
  try {
  FakeWindow.failClick=true;FakeWindow.clickEffects=0;
  const first=browser();
  const firstTools=first.tools(who);await firstTools.find(t=>t.wire==="browser_open").execute({url:"https://same.test"});
  const fail=createPrimeTurn(".",{spawn:runner([call("old","browser_click",{id:"1"}),{kind:"assistant",text:"must stop"}])});
  const firstRun="browser-unknown-1";
  await assert.rejects(fail({...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra:firstTools},
    reserveTool:request=>store.updateState(state=>persistence.reserveTool(state,firstRun,request)),
    onProgress:value=>store.updateState(state=>persistence.saveProgress(state,firstRun,value))}),/unknown/);
  assert.equal(FakeWindow.clickEffects,1);
  store.updateState(state=>persistence.recoverJournal(state));
  const second=browser(),secondTools=second.tools(who);
  await secondTools.find(t=>t.wire==="browser_open").execute({url:"https://other.test"});
  await secondTools.find(t=>t.wire==="browser_open").execute({url:"https://same.test"});
  const retry=createPrimeTurn(".",{spawn:runner([call("new","browser_click",{id:"1"})])});
  await assert.rejects(retry({...base,assistantTools:{catalog:()=>[]},agentTools:{builtin:[],extra:secondTools},
    reserveTool:request=>store.updateState(state=>persistence.reserveTool(state,"browser-unknown-2",request))}),/unconfirmed prior outcome/);
  assert.equal(FakeWindow.clickEffects,1);
  } finally { fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}); }
});
