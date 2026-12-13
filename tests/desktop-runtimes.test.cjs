"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const {createDesktopRuntimes,localEndpoint}=require("../src/desktop-runtimes.cjs");
test("localEndpoint accepts only normalized loopback API endpoints",()=>{assert.ok(localEndpoint("http://127.0.0.1:1234/v1"));assert.equal(localEndpoint("https://example.com"),null);assert.equal(localEndpoint("http://0.0.0.0:1234/v1"),null);assert.equal(localEndpoint("http://127.0.0.1:1234/v1?token=secret"),null);assert.equal(localEndpoint("http://127.0.0.1:1234/other"),null);});
test("inventory reports bundled files and fixed external probes",async()=>{const dir=await fs.mkdtemp(path.join(__dirname,".runtime-"));await fs.writeFile(path.join(dir,"llama-server.exe"),"x");await fs.mkdir(path.join(dir,"vulkan"));await fs.writeFile(path.join(dir,"vulkan","llama-server.exe"),"x");const seen=[];const api=createDesktopRuntimes({resources:dir,platform:"win32",appVersion:"1.0.0",getState:()=>({settings:{provider:"starter"}}),probe:async(c,args)=>{seen.push([c,args]);return {stdout:c+" 1.2.3"};}});const out=await api("inventory");assert.equal(out.builtins.find(x=>x.id==="starter-cpu").present,true);assert.equal(out.builtins.find(x=>x.id==="starter-vulkan").present,true);assert.equal(out.external.length,5);assert.deepEqual(seen.map(x=>x[1]),[["--version"],["--version"],["--version"],["--version"],["--version"]]);await fs.rm(dir,{recursive:true,force:true});});
test("verify reports missing bundled binaries without installing",async()=>{const dir=await fs.mkdtemp(path.join(__dirname,".runtime-"));const api=createDesktopRuntimes({resources:dir,platform:"win32",getState:()=>({settings:{}}),probe:async()=>{throw Object.assign(new Error("missing"),{code:"ENOENT"});}});const out=await api("verify");assert.equal(out.ok,false);assert.deepEqual(out.missing.sort(),["starter-cpu","starter-vulkan"]);await fs.rm(dir,{recursive:true,force:true});});

test("discovers with GET only, then tests and proof-selects the exact model",async()=>{
  const calls=[]; let selected;
  const responses=[
    {ok:true,json:async()=>({data:[{id:"local-model"}]})},
    {ok:true,json:async()=>({data:[{id:"local-model"}]})},
    {ok:true,json:async()=>({choices:[{message:{content:"READY"}}]})},
  ];
  const fetchImpl=async(url,options={})=>{calls.push({url,method:options.method||"GET"});return responses.shift()||{ok:false,status:503,json:async()=>({})};};
  const api=createDesktopRuntimes({resources:__dirname,appVersion:"1",getState:()=>({settings:{}}),probe:async()=>{throw Object.assign(new Error("missing"),{code:"ENOENT"});},fetchImpl,loopbackEndpoints:[{id:"ollama",label:"Ollama",endpoint:"http://127.0.0.1:11434/v1"}],selectServer:async(value)=>{selected=value;}});
  const found=(await api("discoverServers"))[0];
  assert.equal(found.runnable,false); assert.deepEqual(found.models,["local-model"]);
  assert.deepEqual(calls.map((x)=>x.method),["GET"]);
  const tested=await api("testServer",{id:"ollama",model:"local-model"});
  assert.equal(tested.runnable,true); assert.equal(tested.model,"local-model");
  const result=await api("selectServer",{id:tested.id,proof:tested.proof,endpoint:tested.endpoint,model:tested.model});
  assert.equal(result.selected,true); assert.deepEqual(selected,{endpoint:found.endpoint,model:tested.model});
  assert.deepEqual(calls.map((x)=>x.method),["GET","GET","POST"]);
  await assert.rejects(api("selectServer",{id:tested.id,proof:tested.proof,endpoint:found.endpoint,model:"other"}),/test again/);
});

test("Magnitude is a fixed loopback candidate and rejects arbitrary test targets",async()=>{
  const calls=[];
  const fetchImpl=async(url,options={})=>{calls.push({url,method:options.method||"GET"});return {ok:true,json:async()=>({data:[{id:"magnitude-model"}]})};};
  const api=createDesktopRuntimes({resources:__dirname,getState:()=>({settings:{}}),fetchImpl,probe:async()=>{throw Object.assign(new Error("missing"),{code:"ENOENT"});}});
  const found=(await api("discoverServers")).find(x=>x.id==="magnitude");
  assert.equal(found.endpoint,"http://127.0.0.1:10100/inference/v1");
  assert.deepEqual(calls.filter(x=>x.url.includes("10100")).map(x=>x.method),["GET"]);
  await assert.rejects(api("testServer",{id:"other",model:"magnitude-model"}),/discovered local model servers/);
  const notAdvertised=await api("testServer",{id:"magnitude",model:"other"});
  assert.match(notAdvertised.reason,/advertised/);
});

test("discovery preserves HTTP failures, empty lists and filters malformed model ids",async()=>{
  let mode="http";
  const fetchImpl=async()=> mode === "http"
    ? {ok:false,status:503,json:async()=>({})}
    : {ok:true,json:async()=>({data:[{id:{bad:true}},{id:""},{id:"  good-model  "},{id:"x".repeat(513)}]})};
  const api=createDesktopRuntimes({resources:__dirname,getState:()=>({settings:{}}),fetchImpl,loopbackEndpoints:[{id:"magnitude",label:"Magnitude",endpoint:"http://127.0.0.1:10100/inference/v1"}]});
  const failed=(await api("discoverServers"))[0];
  assert.deepEqual(failed.models,[]); assert.match(failed.reason,/HTTP 503/);
  mode="empty";
  const empty=(await api("discoverServers"))[0];
  assert.deepEqual(empty.models,["good-model"]); assert.match(empty.reason,/Models found/);
});

test("proofs are single-use, exact and expire against an injected clock",async()=>{
  let clock=1000, selected=0;
  const fetchImpl=async(_url,options={})=> options.method === "POST"
    ? {ok:true,json:async()=>({choices:[{message:{content:"READY"}}]})}
    : {ok:true,json:async()=>({data:[{id:"model"}]})};
  const api=createDesktopRuntimes({resources:__dirname,getState:()=>({settings:{}}),now:()=>clock,fetchImpl,loopbackEndpoints:[{id:"magnitude",label:"Magnitude",endpoint:"http://127.0.0.1:10100/inference/v1"}],selectServer:async()=>{selected++;}});
  const tested=await api("testServer",{id:"magnitude",model:"model"});
  await api("selectServer",{id:"magnitude",proof:tested.proof,endpoint:tested.endpoint,model:tested.model});
  assert.equal(selected,1);
  await assert.rejects(api("selectServer",{id:"magnitude",proof:tested.proof,endpoint:tested.endpoint,model:tested.model}),/test again/);
  const fresh=await api("testServer",{id:"magnitude",model:"model"}); clock+=60001;
  await assert.rejects(api("selectServer",{id:"magnitude",proof:fresh.proof,endpoint:fresh.endpoint,model:fresh.model}),/test again/);
});


test("a short Magnitude test uses the selected model's advertised reasoning options and releases its lease", async () => {
  const endpoint = "http://127.0.0.1:10100/inference/v1";
  const { serverProbeOptions } = require("../src/desktop-runtimes.cjs");
  const listing = { data: [
    { id: "normal", reasoning: { supported_efforts: ["high"] } },
    { id: "test", reasoning: { supported_efforts: ["none", "high"] } },
  ] };
  assert.deepEqual(serverProbeOptions(endpoint, "normal", listing), {});
  assert.deepEqual(serverProbeOptions("http://localhost:1234/v1", "test", listing), {});
  assert.deepEqual(serverProbeOptions(endpoint, "test", {}), {});
  let active = 0, fail = false;
  const api = createDesktopRuntimes({
    loopbackEndpoints: [{ id: "magnitude", label: "Magnitude", endpoint }],
    beginServer: async (settings, options) => {
      assert.equal(settings.model, "test");
      assert.equal(options.kind, "foreground");
      active++;
      return { release: () => { active--; } };
    },
    fetchImpl: async (url, options) => {
      if (url.endsWith("/models")) return { ok: true, json: async () => listing };
      assert.equal(active, 1);
      if (fail) return { ok: false, status: 503 };
      const body = JSON.parse(options.body);
      return { ok: true, json: async () => ({ choices: [{ message: {
        content: body.reasoning_effort === "none" ? "READY" : "",
      } }] }) };
    },
  });
  const request = { id: "magnitude", model: "test" };
  assert.equal((await api("testServer", request)).runnable, true);
  assert.equal(active, 0);
  fail = true;
  assert.match((await api("testServer", request)).reason, /503/);
  assert.equal(active, 0);
});
