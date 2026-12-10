"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const http = require("node:http"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { createDesktopRuntimes } = require("../src/desktop-runtimes.cjs");
const { saveModelSettings } = require("../src/model-settings.cjs");
const { serverModelChoices, resolveServerModelChoice } = require("../src/local-server-models.cjs");
const { createChat } = require("../src/chat.cjs");

test("Magnitude HTTP contract: discover, test, save, restart, stream default and pinned-agent replies", async t => {
  const calls = [], dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-magnitude-flow-"));
  let store = openStore(dir);
  const server = http.createServer(async (req, res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method, url: req.url, body });
    if (req.url === "/inference/v1/models") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ data: [{ id: "local/exact-model", name: "Display name is not the ID" }] }));
    }
    if (req.url !== "/inference/v1/chat/completions" || body?.model !== "local/exact-model") {
      res.writeHead(404); return res.end();
    }
    if (body.stream) {
      res.setHeader("Content-Type", "text/event-stream");
      for (const content of ["A streamed ", "local answer."]) res.write("data: " + JSON.stringify({ choices: [{ index: 0, delta: { content } }] }) + "\n\n");
      res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } else {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: "READY" } }] }));
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { store.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const endpoint = `http://127.0.0.1:${server.address().port}/inference/v1`;
  const runtime = createDesktopRuntimes({ resources: dir, getState: store.getState,
    loopbackEndpoints: [{ id: "magnitude", label: "Magnitude", endpoint }],
    selectServer: async choice => saveModelSettings(store, { provider: "server", ...choice }) });
  const [found] = await runtime("discoverServers");
  assert.deepEqual(found.models, ["local/exact-model"]);
  assert.deepEqual(calls.map(x => x.method), ["GET"]);
  const proof = await runtime("testServer", { id: "magnitude", model: found.models[0] });
  assert.equal(proof.runnable, true);
  await runtime("selectServer", proof);
  store.close(); store = openStore(dir);
  const chosen = resolveServerModelChoice(store.getState(), { endpoint, model: "local/exact-model" }, "desktop");
  assert.equal(serverModelChoices(store.getState())[0].label, "Magnitude");
  const chunks = [];
  const ownedEngine = { connect: async () => { throw Error("An external server must not launch the bundled engine"); } };
  const noLease = () => { throw Error("External inference must not acquire a Desktop engine lease"); };
  let chat = createChat({ ...store, engine: ownedEngine, acquireResourceLease: noLease, onText: e => chunks.push(e.textDelta) });
  const conversation = await chat("new");
  await chat("send", { id: conversation.id, text: "Explain the fixture briefly." });
  assert.equal((await chat("get", { id: conversation.id })).messages.at(-1).content, "A streamed local answer.");
  assert.equal(chunks.join(""), "A streamed local answer.");
  saveModelSettings(store, { provider: "starter", model: "" });
  chat = createChat({ ...store, engine: ownedEngine, acquireResourceLease: noLease, agentModel: () => chosen, onText: () => {} });
  await chat("send", { id: conversation.id, text: "Continue with the agent's pinned model." });
  const last = calls.at(-1);
  assert.equal(last.body.model, "local/exact-model");
  assert.equal(last.body.messages.filter(m => m.role === "assistant").at(-1).content, "A streamed local answer.");
  store.close(); store = openStore(dir);
  assert.equal(store.getState().conversations[0].messages.length, 4);
});

test("Magnitude request cancellation does not publish a late answer", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-magnitude-cancel-"));
  const store = openStore(dir);
  let started, release;
  const requested = new Promise(resolve => { started = resolve; });
  const server = http.createServer(async (req, res) => {
    for await (const _ of req) { /* Drain request. */ }
    release = () => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ choices: [{ message: { content: "Late answer" } }] })); };
    started();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { store.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  saveModelSettings(store, { provider: "server", endpoint: `http://127.0.0.1:${server.address().port}/inference/v1`, model: "m" });
  const chat = createChat({ ...store, engine: {} });
  const { id } = await chat("new");
  const pending = chat("send", { id, text: "Wait for cancellation." });
  const rejected = assert.rejects(pending);
  await requested;
  await chat("cancel", { id }); release();
  await rejected;
  assert.equal((await chat("get", { id })).messages.some(m => m.content === "Late answer"), false);
});
