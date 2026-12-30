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

test("native Prime discovers the receipt reader and follows cited evidence using the local host", async t => {
  const { createPrimeTurn } = require("../src/prime-turn.cjs");
  const { createAgentCommerce } = require("../src/agent-commerce.cjs");
  const { createProjectContext } = require("../src/project-context.cjs");
  const { createToolDiscovery } = require("../src/tool-discovery.cjs");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "prime-retrieval-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  await fs.mkdir(path.join(root, "prime-agent"));
  await fs.copyFile(binary, path.join(root, "prime-agent", path.basename(binary)));
  const repo = path.join(root, "project");
  await fs.mkdir(repo);
  await fs.writeFile(path.join(repo, "job.md"), "Review [evidenced by](receipt.md)");
  await fs.writeFile(path.join(repo, "receipt.md"), "The fee was USD 8.");
  const state = { workspace: { projects: [{ id: "test", path: repo, name: "Demo" }] } };
  const pc = createProjectContext({ dataDir: root, getState: () => state, updateState: f => f(state) });
  let actions = 0;
  const market = createAgentCommerce({ market: () => { actions++; throw Error("No commerce permitted"); } });
  const pool = [...market.tools({}), ...pc.tools()];
  const tools = createToolDiscovery(pool, 2).tools;
  const responses = [];
  let failure;
  const server = http.createServer(async (req, res) => {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      const prior = input.messages.filter(m => m.role === "tool");
      const call = (name, args) => ({ role: "assistant", content: null, tool_calls: [
        { id: "step-" + prior.length, type: "function", function: { name, arguments: JSON.stringify(args) } },
      ] });
      let message;
      if (!prior.length) message = call("tools_search", { query: "proof of purchase" });
      else {
        const last = JSON.parse(prior.at(-1).content);
        responses.push(last);
        if (prior.length === 1) {
          assert.equal(last.tools[0].tool, "market_receipt");
          message = call("tools_search", { query: "project_context" });
        } else if (prior.length === 2) {
          assert.equal(last.tools[0].tool, "project_context");
          message = call("tools_call", { tool: last.tools[0].tool, arguments: {
            project: "Demo", query: "job.md", investigate: true, follow: ["evidenced_by"], requirements: ["USD 8"],
          } });
        } else {
          assert.equal(last.verified_quotes, 1);
          assert.equal(last.status, "matched");
          const leaf = last.results.at(-1);
          message = { role: "assistant", content: leaf.quotes[0].quote + " (" + leaf.path + ")", tool_calls: [] };
        }
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "test-" + prior.length, choices: [{ message, finish_reason: message.content ? "stop" : "tool_calls" }] }));
    } catch (err) { failure = err; res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const turn = createPrimeTurn(root);
  const result = await turn({ endpoint: "http://127.0.0.1:" + server.address().port + "/v1", model: "scripted",
    messages: [{ role: "user", content: "Find proof of purchase and check the recorded fee." }],
    assistantTools: { catalog: () => [] }, agentTools: { builtin: [], extra: tools } })
    .catch(err => { throw failure || err; });
  assert.equal(result.text, "USD 8 (receipt.md)");
  assert.equal(responses.length, 3);
  assert.equal(actions, 0);
  assert.equal(result.progress.receipts.length, 3);
  assert(result.progress.receipts.every(row => row.state === "completed" && row.resultDigest));
});
