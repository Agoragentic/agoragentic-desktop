"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const http = require("node:http"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { createDesktopRuntimes } = require("../src/desktop-runtimes.cjs");
const { saveModelSettings } = require("../src/model-settings.cjs");
const { serverModelChoices, resolveServerModelChoice } = require("../src/local-server-models.cjs");
const { createChat, normalizeEndpoint } = require("../src/chat.cjs");
const { createResourceManager } = require("../src/resource-manager.cjs");
const { createServerExecution } = require("../src/server-execution.cjs");
const { ResourceWaitError } = require("../src/resource-plan.cjs");

test("Magnitude HTTP contract: discover, test, save, restart, stream default and pinned-agent replies", async t => {
  const calls = [], dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-magnitude-flow-"));
  let store = openStore(dir);
  const server = http.createServer(async (req, res) => {
    // Slow disk-backed saves can outlive a pooled loopback socket between test steps.
    res.setHeader("Connection", "close");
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
  const leases = [];
  const acquireResourceLease = async (kind, admissionKind, signal, targetKind) => {
    leases.push({ kind, admissionKind, targetKind, aborted: Boolean(signal?.aborted) });
    return () => leases.push({ released: true });
  };
  let chat = createChat({ ...store, engine: ownedEngine, acquireResourceLease, onText: e => chunks.push(e.textDelta) });
  const conversation = await chat("new");
  await chat("send", { id: conversation.id, text: "Explain the fixture briefly." });
  assert.equal((await chat("get", { id: conversation.id })).messages.at(-1).content, "A streamed local answer.");
  assert.equal(chunks.join(""), "A streamed local answer.");
  assert.equal(leases.filter(row => row.kind === "work").length, 1);
  saveModelSettings(store, { provider: "starter", model: "" });
  chat = createChat({ ...store, engine: ownedEngine, acquireResourceLease, agentModel: () => chosen, onText: () => {} });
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

test("Magnitude uses real pressure admission for scheduled work, preserves foreground work, and releases on cancel/error", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-magnitude-resource-"));
  const store = openStore(dir);
  let availableRamMiB = 1000, clock = 1000, mode = "ok", requests = 0, engineConnects = 0, unloads = 0;
  const manager = createResourceManager({
    now: () => clock,
    policy: { recoveryDwellMs: 0 },
    readSnapshot: async () => ({ capturedAt: clock, ramMiB: 16000, availableRamMiB, gpuDevice: { name: "fixture-gpu", memoryMiB: 12000, freeMiB: 7000 } }),
  });
  await manager.refresh();
  manager.registerResource("external-magnitude", { activeCount: () => 0, unload: async () => { unloads++; return true; } });
  const server = http.createServer(async (req, res) => {
    // Slow disk-backed saves can outlive a pooled loopback socket between test steps.
    res.setHeader("Connection", "close");
    if (req.url !== "/inference/v1/chat/completions") { res.writeHead(404); return res.end(); }
    requests++;
    for await (const _ of req) { /* drain */ }
    if (mode === "error") { res.writeHead(503); return res.end("fixture unavailable"); }
    if (mode === "hold") return;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: "Magnitude fixture reply" } }] }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { manager.stop(); store.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const endpoint = `http://127.0.0.1:${server.address().port}/inference/v1`;
  const acquireResourceLease = require("../src/resource-manager.cjs").createResourceLeaseAcquirer(
    manager, { work: 0 }, { work: "all" }, new AbortController().signal,
  );
  const engine = { connect: async () => { engineConnects++; throw Error("Magnitude must not launch the bundled engine"); } };
  saveModelSettings(store, { provider: "server", endpoint, model: "fixture" });
  const serverExecution = createServerExecution({ acquireResourceLease, normalizeEndpoint: value => String(value).replace(/\/$/, ""), gameMode: () => mode === "game" });
  const chat = createChat({ ...store, engine, acquireResourceLease, beginLocal: (settings, options) => serverExecution.begin(settings, options) });
  const conversation = await chat("new");
  const scheduleId = "schedule-1", runId = "run-1";
  store.updateState(state => state.chatSchedules = [{ id: scheduleId, conversationId: conversation.id, lastRun: { runId, result: "running", slot: "slot-1" } }]);
  const scheduled = chat("send", { id: conversation.id, text: "Run while resources recover.", scheduled: scheduleId, scheduleRunId: runId });
  await assert.rejects(scheduled, ResourceWaitError);
  const waiting = store.getState().chatSchedules[0].lastRun;
  assert.equal(waiting.result, "waiting-memory");
  assert.equal(waiting.resourceWait.phase, "before-inference");
  assert.equal(requests, 0, "scheduled Magnitude work waits under pressure");
  assert.equal(manager.snapshot().work.background, 0, "waiting work does not create a lease");
  availableRamMiB = 8000; clock++; await manager.refresh();
  const recovered = await chat("send", { id: conversation.id, text: "Run while resources recover.", scheduled: scheduleId, scheduleRunId: runId });
  assert.equal(recovered.messages.at(-1).content, "Magnitude fixture reply");
  assert.equal(manager.snapshot().work.background, 0);

  availableRamMiB = 1000; clock++;
  mode = "game";
  await manager.refresh();
  const interactive = await chat("send", { id: conversation.id, text: "Foreground work stays available." });
  assert.equal(interactive.messages.at(-1).content, "Magnitude fixture reply");
  assert.equal(manager.snapshot().work.foreground, 0);

  mode = "hold";
  const pending = chat("send", { id: conversation.id, text: "Cancel this request." });
  for (let i = 0; i < 30 && requests < 3; i++) await new Promise(resolve => setTimeout(resolve, 5));
  await chat("cancel", { id: conversation.id });
  await assert.rejects(pending, error => error.name === "AbortError");
  assert.equal(manager.snapshot().work.foreground, 0, "cancel releases the external-server lease");

  mode = "error";
  await assert.rejects(chat("send", { id: conversation.id, text: "Surface a server error." }), /HTTP 503/);
  assert.equal(manager.snapshot().work.foreground, 0, "server errors release the external-server lease");
  assert.equal(engineConnects, 0, "external Magnitude never launches bundled inference");
  assert.equal(unloads, 0, "Desktop never unloads the externally owned Magnitude daemon");
});

test("server execution gates Game Mode and serializes background work without double leases", async () => {
  let game = false, activeLeases = 0, leaseCalls = 0;
  const acquire = async (_kind, admissionKind, _signal, _target, options = {}) => {
    leaseCalls++;
    activeLeases++;
    let released = false;
    return () => { if (!released) { released = true; activeLeases--; } };
  };
  const execution = createServerExecution({ acquireResourceLease: acquire, normalizeEndpoint, gameMode: () => game, now: () => 1000 });
  await assert.rejects(execution.begin({ provider: "server", endpoint: "https://example.com", model: "m" }), /loopback|local/i);
  assert.equal(activeLeases, 0, "invalid endpoint is rejected before lease acquisition");
  game = true;
  const backgroundInGame = await execution.begin({ provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" }, { kind: "background", deferIfWaiting: true, onReady: meta => assert.equal(meta.gameMode, true) });
  assert.equal(execution.snapshot().background, 1);
  backgroundInGame.release();
  const foreground = await execution.begin({ provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" }, { kind: "foreground" });
  assert.equal(execution.snapshot().foreground, 1);
  game = false;
  foreground.release(); foreground.release();
  assert.equal(execution.snapshot().foreground, 0);
  const backgroundA = await execution.begin({ provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" }, { kind: "background" });
  const backgroundB = await execution.begin({ provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" }, { kind: "background" });
  await assert.rejects(execution.begin({ provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" }, { kind: "background", deferIfWaiting: true }), ResourceWaitError);
  backgroundA.release(); backgroundB.release();
  game = true;
  const background = await execution.begin({ provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" }, { kind: "background" });
  assert.equal(execution.snapshot().background, 1);
  await assert.rejects(execution.begin({ provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" }, { kind: "background", deferIfWaiting: true }), ResourceWaitError);
  background.release();
  game = false;
  await assert.rejects(execution.begin({ provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" }, { kind: "foreground", onReady: () => { throw Error("fixture ready failure"); } }), /fixture ready failure/);
  assert.equal(execution.snapshot().foreground, 0);
  assert.equal(activeLeases, 0);
  assert.equal(leaseCalls, 6);
  const shutdown = new AbortController();
  const shutdownExecution = createServerExecution({ acquireResourceLease: acquire, normalizeEndpoint, shutdownSignal: shutdown.signal });
  const blocker = await shutdownExecution.begin({ provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" }, { kind: "foreground" });
  const pending = shutdownExecution.begin({ provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" }, { kind: "background" });
  shutdown.abort();
  await assert.rejects(pending, error => error.name === "AbortError");
  blocker.release();
});

test("a failing server wait observer cannot replace the scheduler's original wait error", async () => {
  const waiting = new ResourceWaitError("fixture memory pressure");
  const execution = createServerExecution({ normalizeEndpoint, acquireResourceLease: async () => { throw waiting; } });
  const settings = { provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" };
  for (const onWait of [() => { throw Error("observer"); }, async () => { throw Error("async observer"); }]) {
    await assert.rejects(execution.begin(settings, { kind: "background", deferIfWaiting: true, onWait }), e => e === waiting);
    assert.equal(execution.snapshot().background, 0);
  }
});

test("external servers use fresh RAM on CPU-only hosts and retain observed GPU pressure", async t => {
  let clock = 10000;
  let sample = { capturedAt: clock, ramMiB: 16000, availableRamMiB: 12000 };
  const manager = createResourceManager({
    readSnapshot: async () => sample, now: () => clock,
    policy: { maxSampleAgeMs: 1000, recoveryDwellMs: 0 },
  });
  t.after(() => manager.stop());
  const admitted = () => manager.admission("background", "server").allowed;
  assert.equal(admitted(), false);
  await manager.refresh();
  assert.equal(admitted(), true);
  assert.equal(manager.admission("background", "all").allowed, false, "unknown backend policy stays conservative");
  clock += 1001;
  assert.equal(admitted(), false, "stale RAM");
  sample = { ...sample, capturedAt: ++clock, gpuDevice: { memoryMiB: 12000, freeMiB: 300 } };
  await manager.refresh();
  assert.equal(admitted(), false, "low GPU headroom");
  sample = { ...sample, capturedAt: ++clock, gpuDevice: null };
  await manager.refresh();
  assert.equal(admitted(), false, "missing GPU after a valid measurement");
  sample = { ...sample, capturedAt: ++clock, gpuDevice: { memoryMiB: 12000, freeMiB: 9000 } };
  await manager.refresh();
  assert.equal(admitted(), true);
});
