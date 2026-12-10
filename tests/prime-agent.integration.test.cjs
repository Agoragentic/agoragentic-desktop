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
