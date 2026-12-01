"use strict";

// Real-binary, no-cost transport rehearsal. The model provider is a loopback
// Responses fixture; no credentials, personal prompt, or external network path
// is available to the child.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const root = path.join(__dirname, "..");
const scratch=fs.mkdtempSync(path.join(root,".smoke-codex-"));
const codexHome = path.join(scratch, "codex-home");
const workdir = path.join(scratch, "empty-workspace");
fs.mkdirSync(codexHome, { recursive: true });
fs.mkdirSync(workdir, { recursive: true });

const {cliArguments,resolveCommand,cliEnvironment}=require("../src/desktop-inference.cjs");
function sse(res, type, data) {
  res.write("event: " + type + "\n");
  res.write("data: " + JSON.stringify(data) + "\n\n");
}

async function main() {
  const requests = [];
  const server = require("node:http").createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch {}
      requests.push({ method: req.method, path: req.url, authorization: Boolean(req.headers.authorization), model: parsed?.model, toolNames: Array.isArray(parsed?.tools) ? parsed.tools.map(tool => tool.name || tool.type || "unnamed").slice(0, 100) : [], toolCount: Array.isArray(parsed?.tools) ? parsed.tools.length : 0 });
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "close" });
      sse(res, "response.created", { type: "response.created", response: { id: "fixture-response", status: "in_progress", output: [] } });
      const item={id:"fixture-answer",type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"fixture transport reply"}]};
      sse(res,"response.output_item.added",{type:"response.output_item.added",output_index:0,item:{...item,status:"in_progress",content:[]}});
      sse(res, "response.output_text.delta", { type: "response.output_text.delta", delta: "fixture transport reply" });
      sse(res, "response.output_text.done", { type: "response.output_text.done", text: "fixture transport reply" });
      sse(res,"response.output_item.done",{type:"response.output_item.done",output_index:0,item});
      sse(res, "response.completed", { type: "response.completed", response: { id: "fixture-response", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "fixture transport reply" }] }] } });
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const command=resolveCommand("codex");
  const args=cliArguments({provider:"codex",model:"fixture-model"},workdir);
  args.splice(1,0,"-c",'model_provider="fixture"',"-c",'model_providers.fixture.name="fixture"',
    "-c",'model_providers.fixture.base_url="http://127.0.0.1:'+port+'/v1"',"-c",'model_providers.fixture.wire_api="responses"',
    "-c","model_providers.fixture.requires_openai_auth=false");
  const child = spawn(command.file, [...command.prefix,...args], {
    cwd: workdir, shell: false, windowsHide: true,
    env: {...cliEnvironment(workdir),CODEX_HOME:codexHome,USERPROFILE:scratch,HOME:scratch},
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdin.end("Summarize the synthetic release.\n");
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(Error("Codex fixture timed out.")); }, 45000);
    child.on("error", reject);
    child.on("close", value => { clearTimeout(timer); resolve(value); });
  });
  await new Promise(resolve => server.close(resolve));
  if (code !== 0) throw Error("Codex exited with code " + code + ". Diagnostic: " + stderr.slice(-2400));
  if (stdout.trim()!=="fixture transport reply") throw Error("Codex produced no fixture reply. Diagnostic: " + stderr.slice(-2400));
  assert.equal(requests.length, 1, "Expected one synthetic provider request.");
  const request = requests[0];
  assert.equal(request.path, "/v1/responses");
  assert.equal(request.authorization, false);
  assert.equal(request.model,"fixture-model");
  assert.equal(request.toolCount,0,"The model received tools in answer-only mode.");
  const reportedTools = request.toolNames;
  console.log(JSON.stringify({ok:true,launcher:command.file,model:request.model,path:request.path,
    toolCount:request.toolCount,toolNames:reportedTools,receivedExactReply:true,authorizationSent:false,scratch}));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
