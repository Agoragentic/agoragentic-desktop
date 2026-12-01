"use strict";
const http = require("node:http");
const assert = require("node:assert/strict");
const { createDesktopInference } = require("../src/desktop-inference.cjs");

async function main() {
  let request;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      request = { headers: req.headers, body: JSON.parse(body) };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "loopback smoke response" } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  let state = {};
  const api = createDesktopInference({
    getState: () => structuredClone(state),
    updateState: (fn) => { const next = structuredClone(state); fn(next); state = next; },
    encrypt: (value) => value,
    decrypt: (value) => value,
    scratchRoot: "D:/Agoragentic/inference-smoke",
  });
  try {
    const detected = await api.rpc("snapshot");
    assert.equal(typeof detected.detected.codex, "boolean");
    assert.equal(typeof detected.detected.claude, "boolean");
    const endpoint = "http://127.0.0.1:" + port + "/v1/chat/completions";
    api.rpc("save", { provider: "api", model: "smoke-model", endpoint, apiKey: "smoke-key" });
    const answer = await api.complete([{ role: "user", content: "smoke" }], undefined, api.identity());
    assert.equal(answer, "loopback smoke response");
    assert.equal(request.headers.authorization, "Bearer smoke-key");
    assert.equal(request.body.model, "smoke-model");
    assert.equal(state.settings.provider, "desktop-inference");
    assert.doesNotMatch(JSON.stringify(state), /smoke-key/);
    console.log(JSON.stringify({ ok: true, detected: detected.detected, authenticated: detected.authenticated, provider: "api" }));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
