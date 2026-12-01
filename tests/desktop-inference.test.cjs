"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDesktopInference, normalizeMessages, identity } = require("../src/desktop-inference.cjs");

function fixture(fetchImpl = async () => Response.json({choices:[{message:{content:"ok"}}]})) {
  let state = {};
  const api = createDesktopInference({
    getState: () => structuredClone(state),
    updateState: (fn) => { const next = structuredClone(state); fn(next); state = next; },
    encrypt: (value) => Buffer.concat([Buffer.from("enc:"), value]),
    decrypt: (value) => value.subarray(4),
    fetchImpl,
    scratchRoot: "D:/Agoragentic/inference-test-scratch",
  });
  return { api, get state() { return state; } };
}

test("custom API requires safe endpoint and stores key encrypted", () => {
  const f = fixture();
  assert.throws(() => f.api.rpc("save", { provider: "api", endpoint: "http://example.com/v1", model: "x" }), /HTTPS/);
  const saved = f.api.rpc("save", { provider: "api", endpoint: "http://127.0.0.1:1234/v1", model: "x", apiKey: "secret" });
  assert.equal(saved.hasApiKey, true);
  assert.equal(f.state.settings.provider, "desktop-inference");
  assert.doesNotMatch(JSON.stringify(f.state), /secret/);
});

test("provider is explicit; automatic fallback is rejected", () => {
  const f = fixture();
  assert.throws(() => f.api.rpc("save", { provider: "auto", model: "x" }), /Choose/);
});

test("identity changes with selected provider, model, and endpoint", () => {
  const first = identity({ desktopInference: { provider: "api", model: "a", endpoint: "https://one.example/v1" } });
  const second = identity({ desktopInference: { provider: "api", model: "b", endpoint: "https://one.example/v1" } });
  assert.notEqual(first, second);
});

test("message normalization bounds roles and content", () => {
  const result = normalizeMessages([{ role: "evil", content: "x".repeat(30000) }]);
  assert.equal(result[0].role, "user");
  assert.equal(result[0].content.length, 24000);
});

test("API completion binds identity and sends no redirect", async () => {
  let request;
  const f = fixture(async (url, options) => {
    request = { url, options };
    return Response.json({choices:[{message:{content:"fixture answer"}}]});
  });
  f.api.rpc("save", { provider: "api", endpoint: "http://127.0.0.1:1234/v1/chat/completions", model: "fixture", apiKey: "secret" });
  const result = await f.api.complete([{ role: "user", content: "hello" }], undefined, f.api.identity());
  assert.equal(result, "fixture answer");
  assert.equal(request.options.redirect, "error");
  assert.equal(request.options.headers.authorization, "Bearer secret");
});

test("credentials stay with their endpoint and rotation invalidates an in-flight reply", async()=>{
  let release;
  const requests=[];
  const f=fixture(async(url,options)=>{
    requests.push({url,headers:options.headers});
    if(requests.length===1)await new Promise(done=>{release=done;});
    return Response.json({choices:[{message:{content:"accepted"}}]});
  });
  const same={provider:"api",model:"a",endpoint:"https://one.example/v1/chat/completions"};
  f.api.rpc("save",{...same,apiKey:"first"});
  const pending=f.api.complete([{role:"user",content:"hello"}],undefined,f.api.identity());
  f.api.rpc("save",{...same,apiKey:"second"});release();
  await assert.rejects(pending,/changed/);
  f.api.rpc("save",{...same,endpoint:"https://two.example/v1/chat/completions"});
  await f.api.complete([{role:"user",content:"hello"}],undefined,f.api.identity());
  assert.equal(requests[0].headers.authorization,"Bearer first");
  assert.equal(requests[1].headers.authorization,undefined);
  assert.throws(()=>f.api.rpc("save",{...same,endpoint:"ftp://localhost/api"}),/HTTPS/);
});

test("rejects an oversized API response before accepting model text", async()=>{
  const f=fixture(async()=>({ok:true,status:200,headers:{get:()=>String(3*1024*1024)},json:async()=>({choices:[]})}));
  f.api.rpc("save",{provider:"api",endpoint:"http://127.0.0.1:1234/v1",model:"fixture"});
  await assert.rejects(f.api.complete([{role:"user",content:"hello"}]),/too large/);
});

test("bounds a chunked API response by bytes and cancels the body", async()=>{
  let cancelled=false;
  const bytes=Buffer.alloc(2*1024*1024+1,65);
  const f=fixture(async()=>({ok:true,status:200,body:{getReader(){let done=false;return {async read(){if(done)return {done:true};done=true;return {done:false,value:bytes};},async cancel(){cancelled=true;},releaseLock(){}};}}}));
  f.api.rpc("save",{provider:"api",endpoint:"http://127.0.0.1:1234/v1",model:"fixture"});
  await assert.rejects(f.api.complete([{role:"user",content:"hello"}]),/too large/);
  assert.equal(cancelled,true);
});
