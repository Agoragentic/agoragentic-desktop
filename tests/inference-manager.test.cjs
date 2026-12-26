"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLocalExecution } = require("../src/local-execution.cjs");
const { createInferenceManager, chooseEngine } = require("../src/inference-manager.cjs");
const { ResourceWaitError } = require("../src/resource-plan.cjs");

const fast = { desktop: { coldMs: 2000, medianTotalMs: 800 }, magnitude: { coldMs: 500, medianTotalMs: 100 } };
const selected = { provider: "library", model: "work" };
function fixture() {
  const state = { settings: { ...selected, other: 123 }, modelLibrary: { selected: "work",
    models: { work: { name: "Work", sha256: "a".repeat(64) } } } };
  const calls = [], leases = new Set(), shutdown = new AbortController();
  const f = { state, calls, leases, shutdown, time: 0, game: false, level: "normal" };
  const runtime = {
    status: async () => ({ installed: true, supported: true }),
    current: () => f.open,
    connect: async plan => {
      assert.equal(f.built, undefined);
      calls.push("start-magnitude");
      await f.beforeConnect?.();
      return f.open = { model: "actual/" + plan.modelId, endpoint: "http://127.0.0.1:50111/inference/v1", noReasoning: true };
    },
    stop: async () => { calls.push("stop"); f.open = undefined; },
  };
  const engine = {
    current: () => f.built,
    unload: async () => { calls.push("unload"); f.built = undefined; },
    connect: async plan => {
      assert.equal(f.open, undefined);
      calls.push("desktop");
      return f.built = { endpoint: "http://127.0.0.1:50000/v1", model: plan.modelId, backend: plan.backend, gameMode: !!plan.gameMode };
    },
  };
  const m = f.manager = createInferenceManager({
    engine, runtime, version: "1", busy: () => exec.snapshot().active,
    shutdown: shutdown.signal, getState: () => state, updateState: fn => fn(state),
    level: () => f.level, gameMode: () => f.game, clock: () => f.time,
    begin: (...args) => exec.begin(...args),
    request: async (url, options) => {
      const body = JSON.parse(options.body);
      const prompt = body.messages[0].content;
      assert.equal(options.redirect, "error");
      assert.equal(body.messages.length, 1);
      calls.push("request");
      if (url.includes("/inference/")) assert.equal(body.reasoning_effort, "none");
      else assert.equal(body.chat_template_kwargs.enable_thinking, false);
      f.time += url.includes("/inference/") ? 100 : 600;
      await f.onRequest?.(options);
      const content = f.bad ? "wrong" : prompt.includes("READY") ? "READY" : prompt.includes("21") ? "37" : prompt.includes("city") ? "Boston" : "blue";
      return Response.json({ choices: [{ message: { content } }] });
    },
  });
  const exec = f.exec = createLocalExecution({
    engine, inference: m, gameMode: m.gaming, readSnapshot: async () => ({}), shutdownSignal: shutdown.signal,
    library: { plan: async ({ id, preferCpu }) => ({ modelPath: "work.gguf", modelId: id, sizeMiB: 1000,
      backend: preferCpu ? "cpu" : "vulkan", device: preferCpu ? null : "Vulkan0", sha256: state.modelLibrary.models.work.sha256 }) },
    coordinator: { acquire: async (plan, opts) => {
      if (plan.magnitude && f.rejectPlan) throw new ResourceWaitError("insufficient RAM");
      if (plan.magnitude) {
        assert.ok(plan.ramMiB >= 2400);
        if (f.open) assert.equal(opts.residentEvidence.hostOwned, true);
      }
      const lease = { release() { assert.ok(leases.delete(lease)); } };
      leases.add(lease);
      return lease;
    } },
  });
  f.run = async (options, choice = selected) => {
    const session = await exec.begin(choice, options);
    session.release(); session.release();
    assert.equal(leases.size, 0);
    return session;
  };
  f.calibrate = () => m.rpc("compareInference");
  return f;
}

test("cold startup, expected reuse and conservative modes control switching", () => {
  const comparison = { ...fast, magnitude: { coldMs: 6000, medianTotalMs: 100 } };
  assert.equal(chooseEngine({ comparison }).engine, "desktop");
  assert.equal(chooseEngine({ comparison, mode: "performance" }).engine, "magnitude");
  assert.equal(chooseEngine({ comparison, warm: true }).engine, "magnitude");
  assert.equal(chooseEngine({ comparison: fast, background: true }).engine, "desktop");
  for (const overrides of [{ game:true }, { pressure:true }, { vision:true }, { mode:"gaming" }, { mode:"unknown" },
    { comparison: null }, { comparison: { ...fast, magnitude: { coldMs: -1, medianTotalMs: 1 } } }]) {
    assert.equal(chooseEngine({ comparison: fast, warm:true, mode:"performance", ...overrides }).engine, "desktop");
  }
});

test("calibration runs isolated prompts, persists model-bound timings, shares warm work, and keeps explicit choices", async () => {
  const f = fixture();
  assert.equal((await f.run()).config.backend, "vulkan");
  const status = await f.calibrate();
  assert.equal(status.comparison.magnitude.medianTotalMs, 100);
  assert.equal(f.calls.filter(x => x === "request").length, 8);
  assert.equal(f.state.settings.other, 123);
  assert.equal(f.leases.size, 0);
  assert.equal((await f.run({ kind: "background" })).config.backend, "magnitude");
  assert.equal((await f.run({ vision: true })).config.backend, "vulkan");
  assert.equal((await f.run({}, { ...selected, preferCpu: true })).config.backend, "cpu");
  assert.equal((await f.run({}, { provider: "starter" })).config.backend, "cpu");
  f.state.modelLibrary.models.work.sha256 = "b".repeat(64);
  assert.equal((await f.run()).config.backend, "vulkan");
  assert.equal((await f.manager.rpc("inferenceStatus")).comparison, null);
});

test("active agents keep their turn when Game Mode starts, then idle Magnitude gives way to CPU", async () => {
  const f = fixture();
  await f.calibrate();
  const running = await f.exec.begin(selected);
  assert.equal(running.config.backend, "magnitude");
  f.game = true;
  await f.manager.sweep(0);
  assert.ok(f.open);
  await assert.rejects(f.exec.begin(selected, { kind:"background", deferIfWaiting:true }), /busy/);
  running.release();
  await f.manager.sweep(0);
  assert.equal(f.open, undefined);
  const next = await f.run({ kind:"background" });
  assert.equal(next.config.backend, "cpu");
  assert.ok(next.config.gameMode);
  await assert.rejects(f.calibrate(), /Game Mode/);
});

test("startup failure, late Game Mode, stale telemetry and failed admission fall back before user dispatch exactly once", async () => {
  for (const condition of ["throw", "gaming", "unknown", "constrained", "admission"]) {
    const f = fixture();
    await f.calibrate();
    if (condition === "admission") f.rejectPlan = true;
    else if (condition === "throw") f.beforeConnect = () => { throw Error("could not start"); };
    else if (condition === "gaming") f.beforeConnect = () => { f.game = true; };
    else f.level = condition;
    let ready = 0;
    const next = await f.run({ onReady: () => { ready++; } });
    assert.equal(next.config.backend, condition === "gaming" ? "cpu" : "vulkan");
    assert.equal(next.config.model, "work");
    assert.equal(ready, 1);
    assert.equal(f.calls.filter(x => x === "request").length, 8);
  }
});

test("a wrong answer, canceled test or canceled startup cannot enable a new route or deliver a second request", async () => {
  const f = fixture();
  f.bad = true;
  await assert.rejects(f.calibrate(), /did not match/);
  assert.equal(f.state.settings.magnitudeEnabled, undefined);
  f.bad = false;
  f.onRequest = () => { void f.manager.rpc("cancelInferenceTest"); };
  await assert.rejects(f.calibrate(), { name:"AbortError" });
  assert.equal(f.leases.size, 0);
  f.onRequest = null;
  await f.calibrate();
  const ac = new AbortController();
  f.beforeConnect = () => ac.abort();
  await assert.rejects(f.run({ signal:ac.signal }), { name:"AbortError" });
  assert.equal(f.leases.size, 0);
  assert.equal(f.exec.snapshot().active, false);
});

test("settings and real idle timeout release only the private runtime", async () => {
  const f = fixture();
  await f.calibrate();
  await f.manager.rpc("inferenceMode", { mode:"balanced" });
  f.time += 121000;
  await f.manager.sweep(15);
  assert.equal(f.open, undefined);
  await f.manager.rpc("disableMagnitude");
  assert.equal((await f.run()).config.backend, "vulkan");
  await f.manager.rpc("inferenceMode", { mode:"gaming" });
  assert.equal((await f.run()).config.backend, "cpu");
  await assert.rejects(f.manager.rpc("inferenceMode", { mode:"unlimited" }));
  assert.equal(f.state.settings.other, 123);
});
