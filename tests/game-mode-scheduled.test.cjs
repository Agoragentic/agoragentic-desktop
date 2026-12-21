"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { createChat, normalizeEndpoint } = require("../src/chat.cjs");
const { createChatSchedules } = require("../src/chat-schedules.cjs");
const { createScheduledChatSender } = require("../src/scheduled-chat.cjs");
const { createPolicy } = require("../src/game-mode.cjs");
const { createLocalExecution } = require("../src/local-execution.cjs");
const { createServerExecution } = require("../src/server-execution.cjs");
const { ResourceWaitError, createResourcePlanCoordinator } = require("../src/resource-plan.cjs");
const { createWorkRouting } = require("../src/work-routing.cjs");

function harness(t, { model = "large-test", resourceFallback = false, agent = null, backend = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-wait-"));
  const now = () => clock;
  let clock = Date.parse("2026-12-04T12:00:00Z"), free = 1024;
  const calls = { local: [], hosted: 0, confirm: 0, backups: 0, plans: [] };
  const detect = createPolicy();
  const quiet = { fullscreen: false, gpu: 0, cpu: 0 };
  let conserving = !!detect({ ...quiet, fullscreen: true });
  let store = openStore(dir), schedules, chat, local, coordinator;
  store.updateState(state => {
    state.settings = { provider: "library", model, resourceFallback };
    state.modelLibrary = { selected: model, models: { [model]: { sha256: "a".repeat(64) } } };
    state.conversations.push({ id: "c", title: "Forecast", messages: [] });
  });
  function close() {
    assert.equal(coordinator.snapshot().reservations.length, 0);
    assert.equal(local.snapshot().active, false);
    local.stop();
    coordinator.stop();
    store.close();
  }
  t.after(() => {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function connect() {
    const sample = async () => ({
      capturedAt: clock, ramMiB: 32768, availableRamMiB: free,
      vulkanDevices: [{ index: 0, memoryMiB: 16384, freeMiB: 12000 }],
    });
    coordinator = createResourcePlanCoordinator({ now, readSnapshot: sample });
    const library = { plan: async ({ id, preferCpu, vision }) => ({
      modelId: id, sizeMiB: id === "small-test" ? 1600 : 4096,
      backend: preferCpu ? "cpu" : "vulkan", device: preferCpu ? null : "Vulkan0",
      vision, ...(vision ? { projectorPath: "mock" } : {}),
    }) };
    const engine = { connect: async plan => {
      calls.plans.push([plan.modelId, plan.backend]);
      return { model: plan.modelId, backend: backend || plan.backend, gameMode: plan.gameMode === true, endpoint: "http://127.0.0.1:1/v1" };
    } };
    local = createLocalExecution({ now, gameMode: () => conserving, readSnapshot: sample, engine, coordinator, library });
    const server = createServerExecution({
      normalizeEndpoint, gameMode: () => conserving, now,
      acquireResourceLease: async () => {
        if (free < 2048) throw new ResourceWaitError("Waiting for memory");
        return () => {};
      },
    });
    const hosted = async () => { calls.hosted++; return "Fixture answer"; };
    chat = createChat({
      ...store, engine, workRouting: createWorkRouting(store), agentModel: () => agent, cancelScheduledWait: id => schedules.cancelWaiting(id),
      beginLocal: (settings, options) => settings.provider === "server" ? server.begin(settings, options) : local.begin({
        ...settings, model: settings.model || store.getState().modelLibrary?.selected,
      }, options),
      piTurn: async ({ model }) => { calls.local.push(model); return { text: "Local Pi result" }; },
      fetchImpl: async () => { throw Error("Unexpected model transport"); },
      providers: { complete: hosted }, subscriptions: { complete: async () => ({ text: await hosted() }) },
      desktopInference: { complete: hosted }, inferenceIdentity: () => "desktop-test",
      confirmTransfer: async () => { calls.confirm++; return false; },
      primeTurn: async ({ model }) => { calls.local.push(model); return { text: "Local result" }; },
      backupRunner: async () => { calls.backups++; return null; },
    });
    const send = createScheduledChatSender({ store, chat, usage: { run: (_kind, run) => run() } });
    schedules = createChatSchedules({ ...store, send, now });
  }
  connect();
  return {
    calls,
    setAgent(value) { agent = value; },
    state: () => store.getState(),
    edit: mutate => store.updateState(mutate),
    restart() { close(); store = openStore(dir); connect(); },
    release() { free = 24000; },
    quiet() { for (let i = 0; i < 4; i++) conserving = !!detect(quiet); },
    advance(ms = 60000) { clock += ms; },
    async due() {
      const schedule = await schedules.rpc("create", {
        conversationId: "c", prompt: "Check the forecast", kind: "interval", intervalMinutes: 15,
      });
      clock = Date.parse(schedule.nextAt);
    },
    tick: () => schedules.tick(),
    rpc: (...args) => schedules.rpc(...args),
    chatCancel: () => chat("cancel", { id: "c" }),
    chat: text => chat("send", { id: "c", text }),
    row: () => store.getState().chatSchedules[0],
  };
}

async function wait(h) {
  await h.due();
  const [pending] = await h.tick();
  assert.equal(pending.result, "waiting-memory");
  assert.equal(h.row().lastRun.resourceWait.phase, "before-inference");
  assert.equal(h.state().conversations[0].messages.length, 0);
  assert.equal(h.calls.hosted, 0);
  assert.equal(h.calls.plans.length, 0);
  return h.row().lastRun.runId;
}

for (const provider of ["openai", "subscription", "desktop-inference"]) {
  test("a waiting local schedule cannot switch to " + provider + " after restart", async t => {
    const h = harness(t);
    const id = await wait(h);
    h.edit(s => { s.settings = { provider, runtime: "codex", model: "external" }; });
    h.restart();
    h.release();
    const [entry] = await h.tick();
    assert.equal(h.calls.hosted, 0);
    assert.equal(h.calls.backups, 0);
    assert.equal(h.calls.confirm, 0);
    assert.equal(entry.result, "unsupported");
    assert.equal(h.row().lastRun.runId, id);
    assert.equal(h.row().enabled, false);
    assert.match(h.row().pauseReason, /model.*wait/i);
    assert.equal(h.state().conversations[0].messages.length, 0);
    assert.deepEqual(await h.tick(), []);
  });
}

test("a pinned local schedule can resume the original slot after memory returns", async t => {
  const h = harness(t);
  const id = await wait(h);
  h.restart();
  h.release();
  await h.tick();
  assert.equal(h.row().lastRun.runId, id);
  assert.deepEqual(h.calls.local, ["large-test"]);
  assert.equal(h.calls.hosted, 0);
  assert.deepEqual(h.calls.plans, [["large-test", "cpu"]]);
  assert.equal(h.row().history.length, 1);
  assert.deepEqual(await h.tick(), []);
});

test("same-process retry cannot dispatch to a different agent destination", async t => {
  const h = harness(t);
  await wait(h);
  h.setAgent({ provider: "openai", model: "other" });
  h.release();
  await h.tick();
  assert.equal(h.calls.hosted, 0);
  assert.equal(h.row().enabled, false);
  assert.equal((await h.rpc("runNow", { id: h.row().id })).result, "paused");
  assert.deepEqual(h.calls.local, []);
});

test("a new run still honors an explicitly selected hosted agent", async t => {
  const h = harness(t, { agent: { provider: "openai", model: "other" } });
  await h.due();
  await h.tick();
  assert.equal(h.calls.hosted, 1);
  assert.equal(h.row().lastRun.model, "other");
  assert.equal(h.row().lastRun.localExecution, undefined);
});

for (const [label, edit] of [
  ["implicit library selection", state => { state.modelLibrary.selected = "small-test"; }],
  ["model weights", state => { state.modelLibrary.models = { "large-test": { sha256: "e".repeat(64) } }; }],
  ["agent runtime", state => { state.agentRuntime = "pi"; }],
  ["missing library hash", state => { delete state.modelLibrary.models["large-test"].sha256; }],
  ["starter", state => { state.settings.provider = "starter"; }],
  ["missing earlier model choice", state => { delete state.chatSchedules[0].lastRun.resourceWait.routeKey; }],
  ["missing earlier run ID", state => { delete state.chatSchedules[0].lastRun.runId; }],
]) {
  test("a changed or unconfirmed " + label + " pauses the waiting schedule", async t => {
    const h = harness(t);
    h.edit(state => { state.settings.model = ""; });
    await wait(h);
    h.edit(edit);
    h.release();
    h.restart();
    const [result] = await h.tick();
    assert.equal(result.result, "unsupported");
    assert.equal(h.row().enabled, false);
    assert.equal(h.row().history.length, 1);
    assert.equal(h.calls.hosted, 0);
    assert.equal(h.calls.plans.length, 0);
    assert.equal(h.state().conversations[0].messages.length, 0);
    assert.deepEqual(await h.tick(), []);
  });
}

for (const same of [true, false]) {
  test(same ? "the same normalized local server can resume" : "a changed server address pauses the slot", async t => {
    const h = harness(t);
    h.edit(s => { s.settings = { provider: "server", model: "local", endpoint: "http://127.0.0.1:4312/" }; });
    const id = await wait(h);
    const checkpoint = h.row().lastRun.resourceWait;
    assert.doesNotMatch(JSON.stringify(checkpoint), /127\.0\.0\.1|4312/);
    h.edit(s => { s.settings.endpoint = same ? "http://127.0.0.1:4312/v1" : "http://127.0.0.1:4313/v1"; });
    h.release();
    h.restart();
    await h.tick();
    assert.equal(h.row().lastRun.runId, id);
    assert.deepEqual(h.calls.local, same ? ["local"] : []);
    assert.equal(h.row().enabled, same);
    assert.equal(h.calls.hosted, 0);
    assert.equal(h.row().lastRun.localExecution, undefined);
  });
}

test("a wait cannot gain permission for a smaller model while asleep", async t => {
  const h = harness(t);
  await wait(h);
  h.edit(s => { s.settings.resourceFallback = true; });
  h.restart();
  h.release();
  await h.tick();
  assert.deepEqual(h.calls.local, ["large-test"]);
  assert.equal(h.calls.hosted, 0);
});

test("a stable agent selection survives an unrelated change of chat model", async t => {
  const h = harness(t, { agent: { provider: "library", model: "large-test" } });
  const runId = await wait(h);
  h.edit(s => { s.settings = { provider: "openai", model: "other" }; });
  h.restart();
  h.release();
  await h.tick();
  assert.deepEqual(h.calls.local, ["large-test"]);
  assert.equal(h.calls.hosted, 0);
  assert.equal(h.row().lastRun.runId, runId);
});

test("memory recovery and leaving Game Mode replan the backend without duplicating the slot", async t => {
  const h = harness(t);
  const runId = await wait(h);
  h.release();
  await h.tick();
  assert.equal(h.row().lastRun.result, "waiting-memory");
  h.advance();
  h.quiet();
  await h.tick();
  assert.equal(h.row().lastRun.runId, runId);
  assert.equal(h.row().history.length, 1);
  assert.deepEqual(h.calls.plans, [["large-test", "vulkan"]]);
  assert.deepEqual(h.calls.local, ["large-test"]);
  assert.equal(h.calls.hosted, 0);
  assert.equal(h.row().lastRun.localExecution.backend, "vulkan");
  assert.equal(h.row().lastRun.localExecution.gameMode, false);
  assert.deepEqual(await h.tick(), []);
});

test("cancellation while waiting remains final when the provider changes", async t => {
  const h = harness(t);
  await wait(h);
  assert.deepEqual(await h.chatCancel(), { cancelled: true });
  h.edit(s => { s.settings = { provider: "openai", model: "other" }; });
  h.restart();
  assert.deepEqual(await h.tick(), []);
  assert.equal(h.row().lastRun.result, "cancelled");
  assert.equal(h.calls.hosted, 0);
  assert.deepEqual(h.calls.local, []);
});

for (const allowed of [true, false]) {
  test("Game Mode receipt survives restart with smaller model " + (allowed ? "allowed" : "disabled"), async t => {
    const h = harness(t, { resourceFallback: allowed });
    h.release();
    await h.due();
    await h.tick();
    const model = allowed ? "agoragentic-starter" : "large-test";
    const expected = { requested: "large-test", model, backend: "cpu", gameMode: true, fallback: allowed ? "starter" : "cpu" };
    h.restart();
    const msg = h.state().conversations[0].messages.at(-1);
    assert.match(msg.resourceFallback.reason, /Game Mode/);
    assert.deepEqual(msg.localExecution, expected);
    assert.deepEqual(h.row().history[0].localExecution, expected);
    const listed = (await h.rpc("list")).schedules[0];
    assert.deepEqual(listed.lastRun.localExecution, expected);
    const { receiptLines } = await import("../ui/run-details.js");
    const receipt = receiptLines(listed, false).at(-1);
    assert.ok(receipt.includes(model + " · CPU · Game Mode on"));
    assert.ok(receipt.includes(allowed ? "Starter fallback from large-test" : "CPU fallback"));
    assert.equal(h.calls.hosted, 0);
    assert.deepEqual(h.calls.local, [model]);
    // Simulate a stop after the reply was committed but before the scheduler settled.
    h.edit(state => {
      const row = state.chatSchedules[0];
      row.history = [];
      row.lastRun = { runId: msg.scheduleRunId, slot: msg.scheduleSlot, result: "running", at: msg.created };
    });
    h.restart();
    assert.deepEqual(h.row().lastRun.localExecution, expected);
    assert.equal(h.row().lastRun.model, model);
    assert.equal(h.row().history.length, 1);
    assert.deepEqual(await h.tick(), []);
    assert.deepEqual(h.calls.local, [model]);
  });
}

test("foreground receipts use the connected backend rather than the requested accelerator", async t => {
  const h = harness(t, { backend: "cpu" });
  h.release();
  h.quiet();
  const reply = await h.chat("Check the forecast");
  assert.deepEqual(h.calls.plans, [["large-test", "vulkan"]]);
  assert.equal(reply.messages.at(-1).localExecution.backend, "cpu");
  assert.equal(h.calls.hosted, 0);
});

test("a missing library digest at both attempts cannot stand in for a verified model", async t => {
  const h = harness(t);
  h.edit(s => { delete s.modelLibrary.models; });
  await wait(h);
  h.restart();
  h.release();
  await h.tick();
  assert.deepEqual(h.calls.local, []);
  assert.equal(h.calls.hosted, 0);
  assert.equal(h.row().enabled, false);
});

test("the starter can resume on the same release without a library selection", async t => {
  const h = harness(t);
  h.edit(s => { s.settings = { provider: "starter", model: "" }; delete s.modelLibrary; });
  const runId = await wait(h);
  h.release();
  h.restart();
  await h.tick();
  assert.equal(h.row().lastRun.runId, runId);
  assert.deepEqual(h.calls.local, ["agoragentic-starter"]);
  assert.equal(h.calls.hosted, 0);
});

test("each run identifies its own model and backend without inferring a local route", async () => {
  const { receiptLines, runModelLabel } = await import("../ui/run-details.js");
  const localExecution = { requested: "large-test", model: "agoragentic-starter", backend: "cpu", gameMode: true, fallback: "starter" };
  const lastRun = { result: "responded", runId: "latest", model: localExecution.model, localExecution };
  const older = { result: "responded", runId: "older", model: "legacy" };
  const job = { model: lastRun.model, lastRun, history: [{ ...lastRun }, older] };
  const lines = receiptLines(job, false);
  assert.equal(lines.filter(line => line.includes("Game Mode")).length, 1);
  assert.match(lines.at(-2), /agoragentic-starter · CPU · Game Mode on · Starter fallback from large-test/);
  assert.equal(lines.at(-1).split(" · ").at(-1), "legacy");
  assert.equal(runModelLabel(older), "legacy");
  assert.equal(runModelLabel({}), "");
  assert.equal(runModelLabel({ ...older, localExecution }), "legacy");
  for (const bad of [{ backend: "__proto__" }, { model: "" }, { gameMode: "false" }, { requested: null }]) {
    assert.equal(runModelLabel({ ...lastRun, localExecution: { ...localExecution, ...bad } }), lastRun.model);
  }
  for (const backend of ["metal", "vulkan"]) {
    const item = { model: "large-test", localExecution: { requested: "large-test", model: "large-test", backend, gameMode: false, fallback: null } };
    assert.equal(runModelLabel(item), "large-test · " + (backend === "metal" ? "Metal" : "Vulkan") + " · Game Mode off");
  }
  assert.equal(receiptLines(job, true).some(line => line.includes("Game Mode")), false);
});

test("the last attempted model is distinct from the time of the last success", async () => {
  const { receiptLines } = await import("../ui/run-details.js");
  const earlier = { runId: "one", result: "responded", model: "first", finishedAt: "2026-12-01T10:30:00Z" };
  const failed = { runId: "two", result: "failed", model: "second", finishedAt: "2026-12-02T10:30:00Z" };
  const job = { lastSuccessAt: earlier.finishedAt, model: failed.model, lastRun: failed, history: [failed, earlier] };
  const lines = receiptLines(job, false);
  assert.match(lines[0], /Last success/);
  assert.ok(!lines[0].includes("second"));
  assert.match(lines[1], /Last attempted model · second$/);
  assert.ok(lines.at(-1).endsWith("first"));
  const wait = { runId: "three", result: "waiting-memory" };
  assert.ok(!receiptLines({ ...job, lastRun: wait }, false)[1].includes("second"));
  assert.ok(!receiptLines(job, true)[1].includes("Last attempted model"));
});

test("benchmark evidence distinguishes a real wait from a saved local answer after restart", async t => {
  const { captureTask } = require("../scripts/compare-foreground-impact.cjs");
  const h = harness(t, { resourceFallback: false });
  const id = await wait(h);
  const dwell = require("../src/resource-plan.cjs").DEFAULTS.recoveryDwellMs;
  const measurement = {
    trialId:"fixture-local", runId:id, synthetic:true,
    queueMs:60000 + dwell, recoveryMs:dwell, inputKind:"text", pinned:true, cloudReroutes:0,
  };
  assert.throws(() => captureTask(measurement, h.row().lastRun), /incomplete_task/);
  h.release();
  // The first healthy reading starts the recovery dwell. Only a later
  // reading can release this background task, even after a long wait.
  h.advance();
  await h.tick();
  assert.equal(h.row().lastRun.result, "waiting-memory");
  assert.equal(h.row().lastRun.runId, id);
  assert.equal(h.row().history.length, 0);
  assert.deepEqual(h.calls.local, []);
  h.advance(dwell - 1);
  await h.tick();
  assert.equal(h.row().lastRun.result, "waiting-memory");
  assert.throws(() => captureTask(measurement, h.row().lastRun), /incomplete_task/);
  h.advance(1);
  await h.tick();
  assert.equal(h.row().history.length, 1);
  h.restart();
  const run = h.row().history[0];
  assert.equal(run.result, "unverified");
  const entry = captureTask(measurement, run);
  assert.equal(entry.receipt.runId, id);
  assert.equal(entry.receipt.result, "unverified");
  assert.deepEqual(entry.receipt.localExecution, {
    requested:"large-test", model:"large-test", backend:"cpu", gameMode:true, fallback:"cpu",
  });
  assert.equal(entry.synthetic, true);
  assert.equal(h.calls.hosted, 0);
  assert.deepEqual(h.calls.local, ["large-test"]);
});
