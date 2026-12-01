"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createPrimeAgent } = require("../src/prime-agent.cjs");
const binary = path.resolve("prime-agent-loop", "target", "release", "agoragentic-pa-runner" + (process.platform === "win32" ? ".exe" : ""));
test.before(async () => { await fs.access(binary); });

async function fixtureServer() {
  let calls = 0; const requests = [];
  const server = http.createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions" || req.method !== "POST") { res.writeHead(404); return res.end(); }
    let body = ""; for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    calls += 1;
    const response = calls === 1
      ? { id: "fixture-1", choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "knowledge.read", arguments: JSON.stringify({ query: "goal" }) } }] }, finish_reason: "tool_calls" }] }
      : { id: "fixture-2", choices: [{ message: { role: "assistant", content: "Finished from the tool result.", tool_calls: [] }, finish_reason: "stop" }] };
    res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(response));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, endpoint: `http://127.0.0.1:${server.address().port}/v1`, get calls() { return calls; }, requests };
}

test("production Prime wrapper completes a real tool round-trip against loopback model fixture", async () => {
  await fs.access(binary);
  const fixture = await fixtureServer();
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
  const server = http.createServer((_req, res) => { res.writeHead(302, { location: "https://example.com/" }); res.end(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "agora-prime-redirect-")); const dir = path.join(temp, "prime-agent"); await fs.mkdir(dir);
  await fs.copyFile(binary, path.join(dir, "agoragentic-pa-runner" + (process.platform === "win32" ? ".exe" : "")));
  try { const turn = createPrimeAgent({ resources: temp }); await assert.rejects(turn({ endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: "m", messages: [{ role: "user", content: "redirect" }] }), /302|HTTP|redirect|decoding|exited|Prime Agent/i); }
  finally { await new Promise((resolve) => server.close(resolve)); await fs.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); }
});

test("Prime wrapper cancels a hung loopback request and denies redirects", async () => {
  await fs.access(binary);
  const server = http.createServer(() => {}); await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "agora-prime-cancel-")); const dir = path.join(temp, "prime-agent"); await fs.mkdir(dir);
  await fs.copyFile(binary, path.join(dir, "agoragentic-pa-runner" + (process.platform === "win32" ? ".exe" : "")));
  const controller = new AbortController(); const turn = createPrimeAgent({ resources: temp });
  const pending = turn({ endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: "m", signal: controller.signal, messages: [{ role: "user", content: "wait" }] });
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(() => turn({ endpoint: "https://example.com/v1", model: "m", signal: controller.signal }), /local/);
  await assert.rejects(pending, /exited|killed|closed|Prime Agent/i);
  await new Promise((resolve) => server.close(resolve)); await fs.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
});
