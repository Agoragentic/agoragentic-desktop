"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const {createDesktopRuntimes,localEndpoint}=require("../src/desktop-runtimes.cjs");
test("localEndpoint accepts loopback only",()=>{assert.ok(localEndpoint("http://127.0.0.1:1234/v1"));assert.equal(localEndpoint("https://example.com"),null);assert.equal(localEndpoint("http://0.0.0.0:1234"),null);});
test("inventory reports bundled files and fixed external probes",async()=>{const dir=await fs.mkdtemp(path.join(__dirname,".runtime-"));await fs.writeFile(path.join(dir,"llama-server.exe"),"x");await fs.mkdir(path.join(dir,"vulkan"));await fs.writeFile(path.join(dir,"vulkan","llama-server.exe"),"x");const seen=[];const api=createDesktopRuntimes({resources:dir,appVersion:"1.0.0",getState:()=>({settings:{provider:"starter"}}),probe:async(c,args)=>{seen.push([c,args]);return {stdout:c+" 1.2.3"};}});const out=await api("inventory");assert.equal(out.builtins.find(x=>x.id==="starter-cpu").present,true);assert.equal(out.builtins.find(x=>x.id==="starter-vulkan").present,true);assert.equal(out.external.length,4);assert.deepEqual(seen.map(x=>x[1]),[["--version"],["--version"],["--version"],["--version"]]);await fs.rm(dir,{recursive:true,force:true});});
test("verify reports missing bundled binaries without installing",async()=>{const dir=await fs.mkdtemp(path.join(__dirname,".runtime-"));const api=createDesktopRuntimes({resources:dir,getState:()=>({settings:{}}),probe:async()=>{throw Object.assign(new Error("missing"),{code:"ENOENT"});}});const out=await api("verify");assert.equal(out.ok,false);assert.deepEqual(out.missing.sort(),["starter-cpu","starter-vulkan"]);await fs.rm(dir,{recursive:true,force:true});});

test("discovers and proof-selects a fixed loopback server with one chat test",async()=>{
  const calls=[]; let selected;
  const responses=[
    {ok:true,json:async()=>({data:[{id:"local-model"}]})},
    {ok:true,json:async()=>({choices:[{message:{content:"READY"}}]})},
  ];
  const fetchImpl=async(url,options={})=>{calls.push({url,method:options.method||"GET"});return responses.shift()||{ok:false,status:503,json:async()=>({})};};
  const api=createDesktopRuntimes({resources:__dirname,appVersion:"1",getState:()=>({settings:{}}),probe:async()=>{throw Object.assign(new Error("missing"),{code:"ENOENT"});},fetchImpl,loopbackEndpoints:[{id:"ollama",label:"Ollama",endpoint:"http://127.0.0.1:11434/v1"}],selectServer:async(value)=>{selected=value;}});
  const found=(await api("discoverServers"))[0];
  assert.equal(found.runnable,true); assert.equal(found.model,"local-model");
  const result=await api("selectServer",{proof:found.proof,endpoint:found.endpoint,model:found.model});
  assert.equal(result.selected,true); assert.deepEqual(selected,{endpoint:found.endpoint,model:found.model});
  assert.deepEqual(calls.map((x)=>x.method),["GET","POST"]);
  await assert.rejects(api("selectServer",{proof:found.proof,endpoint:found.endpoint,model:"other"}),/test again/);
});

