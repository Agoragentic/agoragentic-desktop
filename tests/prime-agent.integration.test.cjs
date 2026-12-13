"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createPrimeAgent } = require("../src/prime-agent.cjs");
const binary = process.env.AGORAGENTIC_PRIME_TEST_BINARY ||
  path.resolve("prime-agent-loop", "target", "release", "agoragentic-pa-runner" + (process.platform === "win32" ? ".exe" : ""));
test.before(async () => { await fs.access(binary); });

async function fixtureServer(base = "/v1") {
  let calls = 0; const requests = [];
  const server = http.createServer(async (req, res) => {
    if (req.url !== base + "/chat/completions" || req.method !== "POST") { res.writeHead(404); return res.end(); }
    let body = ""; for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    calls += 1;
    const response = calls === 1
      ? { id: "fixture-1", choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "knowledge.read", arguments: JSON.stringify({ query: "goal" }) } }] }, finish_reason: "tool_calls" }] }
      : { id: "fixture-2", choices: [{ message: { role: "assistant", content: "Finished from the tool result.", tool_calls: [] }, finish_reason: "stop" }] };
    res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(response));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, endpoint: `http://127.0.0.1:${server.address().port}${base}`, get calls() { return calls; }, requests };
}

for (const base of ["/v1", "/inference/v1"]) test("production Prime wrapper completes a real tool round-trip at " + base, async () => {
  await fs.access(binary);
  const fixture = await fixtureServer(base);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "agora-prime-"));
  const targetDir = path.join(temp, "prime-agent"); await fs.mkdir(targetDir);
  await fs.copyFile(binary, path.join(targetDir, "agoragentic-pa-runner" + (process.platform === "win32" ? ".exe" : "")));
  try {
    const turn = createPrimeAgent({ resources: temp });
    const callbacks = [];
    const result = await turn({ endpoint: fixture.endpoint, model: "fixture-model", messages: [{ role: "user", content: "Read my goal" }], tools: [{ name: "knowledge.read", description: "Read approved knowledge", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }], execute: async (name, args) => { callbacks.push([name, args]); return { approved: "goal result" }; } });
    assert.equal(result.text, "Finished from the tool result.");
    assert.deepEqual(callbacks, [["knowledge.read", { query: "goal" }]]);
    assert.equal(fixture.calls, 2);
    assert.equal(fixture.requests[0].chat_template_kwargs.enable_thinking, false);
    assert.equal(fixture.requests[0].max_tokens, 512);
    assert.equal(Array.isArray(fixture.requests[0].tools), true);
  } finally { await new Promise((resolve) => fixture.server.close(resolve)); await fs.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); }
});

test("Prime native provider does not follow an unexpected HTTP redirect", async () => {
  await fs.access(binary);
  let followed = 0;
  const canary = http.createServer((_req, res) => {
    followed++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Redirect followed." }, finish_reason: "stop" }] }));
  });
  await new Promise(resolve => canary.listen(0, "127.0.0.1", resolve));
  const destination = `http://127.0.0.1:${canary.address().port}/redirect-canary`;
  const server = http.createServer((_req, res) => { res.writeHead(302, { location: destination }); res.end(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "agora-prime-redirect-")); const dir = path.join(temp, "prime-agent"); await fs.mkdir(dir);
  await fs.copyFile(binary, path.join(dir, "agoragentic-pa-runner" + (process.platform === "win32" ? ".exe" : "")));
  try {
    const turn = createPrimeAgent({ resources: temp });
    await assert.rejects(turn({ endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: "m", messages: [{ role: "user", content: "redirect" }] }), /302|HTTP|redirect|decoding|exited|Prime Agent/i);
    assert.equal(followed, 0);
  } finally {
    await Promise.all([server, canary].map(client => new Promise(resolve => client.close(resolve))));
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test("Prime cancels after the fixture receives the request and the native child closes", { timeout: 8000 }, async t => {
  await fs.access(binary);
  let received;
  const requestReceived = new Promise(resolve => { received = resolve; });
  let requests = 0;
  const server = http.createServer((request) => {
    requests++;
    request.resume();
    request.once("end", () => received({ url: request.url, method: request.method }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "agora-prime-cancel-")); const dir = path.join(temp, "prime-agent"); await fs.mkdir(dir);
  await fs.copyFile(binary, path.join(dir, "agoragentic-pa-runner" + (process.platform === "win32" ? ".exe" : "")));
  const controller = new AbortController();
  let childClosed;
  const turn = createPrimeAgent({ resources: temp, spawn: (...args) => {
    const child = spawn(...args);
    childClosed = once(child, "close");
    childClosed.catch(() => {});
    return child;
  } });
  try {
    const pending = turn({ endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: "m",
      signal: AbortSignal.any([controller.signal, t.signal]), messages: [{ role: "user", content: "wait" }] });
    assert.deepEqual(await Promise.race([requestReceived, pending]), { url: "/v1/chat/completions", method: "POST" });
    const cancelled = assert.rejects(pending, { name: "AbortError" });
    controller.abort();
    await cancelled;
    const [code, signal] = await childClosed;
    assert.ok(signal || (typeof code === "number" && code !== 0), "The directly spawned native agent must exit after Cancel.");
    assert.equal(requests, 1);
    const wrongScheme = `https://127.0.0.1:${server.address().port}/v1`;
    await assert.rejects(() => turn({ endpoint: wrongScheme, model: "m" }), /local/);
  } finally {
    controller.abort();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test("native Prime finds tool 150 beside the browser, requests approval, and respects a revoked connector",async t=>{
  const {createPrimeTurn}=require("../src/prime-turn.cjs");
  const {createPersonalAgents}=require("../src/personal-agents.cjs");
  const {createMcpConnectors}=require("../src/mcp-connectors.cjs");
  const {createAgentBrowser}=require("../src/agent-browser.cjs");
  const {createProjectContext}=require("../src/project-context.cjs");
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"agora-prime-discovery-"));
  const folder=path.join(temp,"prime-agent");await fs.mkdir(folder);await fs.copyFile(binary,path.join(folder,path.basename(binary).endsWith(".exe")?"agoragentic-pa-runner.exe":"agoragentic-pa-runner"));
  t.after(()=>fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const connector={id:"qa000000",name:"QA",tools:Array.from({length:150},(_,i)=>({
    name:"lookup_"+(i+1),description:"Look up fixture "+(i+1),policy:"ask",schema:{type:"object",properties:{item:{type:"string"}}},
  }))};
  const state={conversations:[],workspace:{agents:[]},mcpConnectors:{servers:[connector],pending:[]}};
  const memory={getState:()=>state,updateState:f=>f(state)};
  let opened=0;
  const mcp=createMcpConnectors({...memory,openClient:async()=>{opened++;throw Error("No live connector");}});
  const browser=createAgentBrowser({});
  const projects=createProjectContext({...memory,ecf:{}});
  const pa=createPersonalAgents({...memory,browserTools:who=>browser.tools(who),contextTools:()=>projects.tools(),
    mcpTools:(ids,who)=>mcp.toolsFor(ids).map(row=>({...row,label:row.serverName+" · "+row.tool,execute:(args,signal)=>mcp.call({serverId:row.serverId,tool:row.tool,args,...who,signal})}))});
  await pa.rpc("snapshot");
  const seed=structuredClone(state.personalAgents.agents.find(a=>a.primary));
  await pa.rpc("save",{...seed,tools:[...seed.tools,"browser.use"],connectors:[connector.id]});
  const id=seed.conversationId;
  if(!state.conversations.some(c=>c.id===id))state.conversations.push({id,agentId:seed.id,messages:[]});
  const ctx=pa.context({id,agentId:seed.id});
  const tools=mcp.toolsFor([connector.id]),wire=tools.at(-1).wire;
  const requests=[];
  const server=http.createServer(async(req,res)=>{
    let body="";for await(const chunk of req)body+=chunk;
    requests.push(JSON.parse(body));
    const n=requests.length;
    const message={role:"assistant",content:n>=3?"Waiting for review.":null,tool_calls:n>=3?[]:[{
      id:"call-"+n,type:"function",function:{name:n===1?"tools_search":"tools_call",arguments:JSON.stringify(n===1?{query:"lookup_150"}:{tool:wire,arguments:{item:"demo"}})}
    }]};
    res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({id:"fixture-"+n,choices:[{message,finish_reason:n>=3?"stop":"tool_calls"}]}));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const result=await createPrimeTurn(temp)({endpoint:"http://127.0.0.1:"+server.address().port+"/v1",model:"fixture",messages:[{role:"user",content:"Review the last fixture."}],
    assistantTools:{catalog:()=>ctx.builtin.map(name=>({name,description:name}))},agentTools:ctx});
  assert.equal(requests.length,3);
  const offered=requests[0].tools.map(row=>row.function.name);
  assert(offered.length<=12&&offered.includes("tools_call")&&!offered.includes(wire));
  assert.match(JSON.stringify(requests[1].messages),/lookup_150/);
  assert.equal(result.receipts.at(-1).status,"awaiting-approval");
  const pending=state.mcpConnectors.pending.at(-1);
  assert.equal(pending.tool,"lookup_150");assert.equal(pending.args.item,"demo");
  state.personalAgents.agents.find(a=>a.id===seed.id).connectors=[];
  const denied=await mcp.rpc("approve",{pendingId:pending.id});
  assert.equal(denied.status,"failed");
  assert.equal(opened,0);
});
