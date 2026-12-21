"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createAgentFamilies } = require("../src/agent-families.cjs");

const root = "11111111-1111-4111-8111-111111111111";
const child = "22222222-2222-4222-8222-222222222222";
function harness(reply = { families: [] }) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, text: async () => JSON.stringify(reply) };
  };
  return { api: createAgentFamilies({ token: "a".repeat(32), fetchImpl }), calls };
}

test("family list and snapshot use the loopback bearer transport", async () => {
  const h = harness({ families: [{ rootId: root, goal: "ship" }] });
  assert.deepEqual(await h.api.rpc("list"), { families: [{ rootId: root, goal: "ship" }] });
  await h.api.rpc("snapshot", { rootId: root });
  assert.equal(h.calls[0].url, "http://127.0.0.1:47831/v1/families");
  assert.equal(h.calls[0].init.headers.Authorization, "Bearer " + "a".repeat(32));
  assert.equal(h.calls[0].init.redirect, "error");
  assert.match(h.calls[1].url, /\/v1\/families\/11111111-1111-4111-8111-111111111111$/);
});

test("control posts a bounded action and target", async () => {
  const h = harness({ rootId: root, agents: [] });
  await h.api.rpc("control", { rootId: root, target: child, action: "pause" });
  assert.equal(h.calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(h.calls[0].init.body), { action: "pause", target: child });
});

test("preview and deploy bind the mandate digest to the loopback service", async () => {
  const mandate = { approved: true, requestId: "desktop-test-1", model: "extract" };
  const h = harness({ digest: "sha256:test", rootId: root });
  assert.deepEqual(await h.api.rpc("preview", { mandate }), { digest: "sha256:test", rootId: root });
  assert.equal(h.calls[0].url, "http://127.0.0.1:47831/v1/families/preview");
  assert.equal(h.calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(h.calls[0].init.body), { mandate });
  assert.deepEqual(await h.api.rpc("deploy", { mandate, digest: "sha256:test" }), { digest: "sha256:test", rootId: root });
  assert.equal(h.calls[1].init.method, "POST");
  assert.deepEqual(JSON.parse(h.calls[1].init.body), { mandate, digest: "sha256:test" });
});

test("invalid token, IDs and actions fail before network", async () => {
  const h = harness();
  const bad = createAgentFamilies({ token: "short", fetchImpl: async () => { throw Error("network"); } });
  await assert.rejects(() => bad.rpc("list"), /AGORAGENTIC_FAMILY_TOKEN/);
  await assert.rejects(() => h.api.rpc("snapshot", { rootId: "bad" }), /valid family root ID/);
  await assert.rejects(() => h.api.rpc("control", { rootId: root, target: child, action: "delete" }), /Unsupported/);
  assert.equal(h.calls.length, 0);
});

test("end-to-end loopback server serves list, snapshot and control", async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ path: req.url, auth: req.headers.authorization, method: req.method });
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/families") return res.end(JSON.stringify({ families: [{ rootId: root, goal: "loopback" }] }));
      if (req.url === `/v1/families/${root}`) return res.end(JSON.stringify({ rootId: root, agents: [{ id: child, parent: root, depth: 1, permissions: { tools: ["read"] } }], receipts: [] }));
      if (req.url === `/v1/families/${root}/actions`) return res.end(JSON.stringify({ ok: true, action: JSON.parse(body).action }));
      res.statusCode = 404; res.end(JSON.stringify({ error: "missing" }));
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const api = createAgentFamilies({ origin: `http://127.0.0.1:${port}`, token: "b".repeat(32) });
  assert.equal((await api.rpc("list")).families[0].rootId, root);
  assert.equal((await api.rpc("snapshot", { rootId: root })).agents[0].parent, root);
  assert.equal((await api.rpc("control", { rootId: root, target: child, action: "pause" })).action, "pause");
  assert.deepEqual(seen.map(x => x.method), ["GET", "GET", "POST"]);
  assert.ok(seen.every(x => x.auth === "Bearer " + "b".repeat(32)));
});

test("rejects non-loopback origins, oversized responses and hung requests", async () => {
  assert.throws(() => createAgentFamilies({ origin: "https://example.test", token: "a".repeat(32) }), /loopback/);
  const oversized = createAgentFamilies({ token: "a".repeat(32), fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => String(1024 * 1024 + 1) }, text: async () => "{}" }) });
  await assert.rejects(() => oversized.rpc("list"), /too large/);
  const hung = createAgentFamilies({ token: "a".repeat(32), fetchImpl: async (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(Object.assign(Error("aborted"), { name: "AbortError" }))) ) });
  await assert.rejects(() => hung.rpc("list"), /timed out/);
});
