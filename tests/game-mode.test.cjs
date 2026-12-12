"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createGameMode, createPolicy } = require("../src/game-mode.cjs");
const { createLocalExecution } = require("../src/local-execution.cjs");

test("sustained external graphics or CPU pressure enters and quiet dwell restores", () => {
  const update = createPolicy();
  const sample = (gpu, cpu = 0, fullscreen = false) => update({ gpu, cpu, fullscreen });
  assert.equal(sample(98), "");
  assert.equal(sample(0), "");
  assert.equal(sample(85), "");
  assert.equal(sample(80), "High GPU use");
  for (let i = 0; i < 4; i++) assert.ok(sample(72));
  for (let i = 0; i < 3; i++) assert.ok(sample(null));
  assert.equal(sample(null), "");
  assert.equal(sample(null, 90), "");
  assert.equal(sample(null, 92), "High CPU use");
  assert.equal(sample(0, 10, true), "Fullscreen app");
});

test("macOS preserves CPU and manual controls when the native helper is unavailable", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let total = 0, idle = 0, busy = true, launches = 0;
  const game = createGameMode({ platform: "darwin", launch() { launches++; throw Error("absent"); },
    countCpu: () => ({ total: total += 100, idle: idle += busy ? 5 : 90 }) });
  game.setMode("auto");
  t.mock.timers.tick(4000);
  assert.equal(game.snapshot().reason, "High CPU use");
  busy = false;
  t.mock.timers.tick(8000);
  assert.equal(game.snapshot().active, false);
  game.setMode("on");
  assert.equal(game.snapshot().active, true);
  game.setMode("off");
  assert.equal(game.snapshot().active, false);
  game.stop();
  assert.equal(launches, 1);
});

test("Mac filters focused Metal turns but yields to competing windowed and fullscreen apps", t => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  let child, busy = false, focused = true;
  const game = createGameMode({ platform: "darwin", binary: "/app/prime/agoragentic-game-load",
    desktopFocused: () => focused, ownMetalBusy: () => busy, countCpu: () => ({ idle: 1, total: 2 }),
    launch(binary, args) {
      assert.equal(binary, "/app/prime/agoragentic-game-load");
      assert.deepEqual(args, ["--game-load", String(process.pid)]);
      return child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() { this.killed = true; } });
    } });
  game.setMode("auto");
  function sample(gpu, fullscreen = false) {
    child.stdout.emit("data", JSON.stringify({ fullscreen, gpu }) + "\n");
    t.mock.timers.tick(2000);
  }
  sample(99);
  t.mock.timers.tick(2000);
  assert.equal(game.snapshot().active, false, "one reading must not trigger the policy");
  busy = true;
  sample(95); sample(100);
  assert.equal(game.snapshot().active, false);
  sample(null, true);
  assert.equal(game.snapshot().reason, "Fullscreen app");
  focused = false;
  for (let i=0; i<4; i++) sample(10);
  assert.equal(game.snapshot().active, false);
  sample(92); sample(85);
  assert.equal(game.snapshot().reason, "High GPU use");
  game.setMode("off");
  assert.ok(child.killed);
  assert.equal(game.snapshot().active, false);
});

test("meter handles split output, stale data, opt-out, and late events", t => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  let spawned, calls = 0;
  const game = createGameMode({ binary: "meter", platform: "win32", countCpu: () => ({ idle: 1, total: 2 }),
    launch(file, args) {
      calls++;
      assert.deepEqual(args, ["--game-load", String(process.pid)]);
      spawned = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() { this.killed = true; } });
      return spawned;
    } });
  game.setMode("auto");
  spawned.stdout.emit("data", 'invalid\n{"fullscreen":true,"gpu":101}\n{"fullscreen":tr');
  t.mock.timers.tick(2000);
  assert.equal(game.snapshot().active, false);
  spawned.stdout.emit("data", 'ue,"gpu":null}\n');
  t.mock.timers.tick(2000);
  assert.equal(game.snapshot().reason, "Fullscreen app");
  for (let i = 0; i < 7; i++) t.mock.timers.tick(2000);
  assert.ok(spawned.killed);
  assert.equal(game.snapshot().active, false);
  game.setMode("on");
  assert.equal(game.snapshot().active, true);
  game.setMode("off");
  spawned.stdout.emit("data", '{"fullscreen":true,"gpu":99}\n');
  t.mock.timers.tick(60000);
  assert.equal(calls, 1);
  assert.equal(game.snapshot().active, false);
  assert.throws(() => game.setMode("bogus"));
  game.stop();
});

function harness(sizeMiB = 1600, accelerator = "vulkan") {
  let conserving = true;
  const connections = [], leases = [];
  const host = createLocalExecution({
    gameMode: () => conserving,
    readSnapshot: async () => ({}),
    library: { plan: async ({ id, preferCpu, vision }) => ({
      modelId: id, sizeMiB, backend: preferCpu ? "cpu" : accelerator, vision, ...(vision ? { projectorPath: "p" } : {}),
    }) },
    engine: { connect: async plan => { connections.push(plan); return { model: plan.modelId }; } },
    coordinator: { acquire: async plan => {
      const lease = { plan, release() { lease.done = true; } }; leases.push(lease); return lease;
    } },
  });
  return { host, connections, leases, set: value => { conserving = value; } };
}
const library = { provider: "library", model: "liquid" };

test("Mac work falls back from Metal to CPU and returns after pressure clears", async () => {
  const h = harness(1600, "metal");
  for (const active of [false, true, false]) {
    h.set(active);
    const turn = await h.host.begin(library, { kind: "background" });
    assert.equal(turn.plan.backend, active ? "cpu" : "metal");
    assert.equal(!!turn.plan.gameMode, active);
    turn.release();
  }
});

test("new work yields GPU, including vision and background turns, and preferences survive", async () => {
  const h = harness();
  const first = await h.host.begin(library, { kind: "background", vision: true });
  assert.equal(first.plan.backend, "cpu");
  assert.equal(first.plan.projectorPath, "p");
  assert.equal(first.plan.gameMode, true);
  assert.equal(first.config.model, "liquid");
  assert.equal(first.resourceFallback.model, "cpu");
  h.set(false);
  first.release();
  const normal = await h.host.begin(library);
  assert.equal(normal.plan.backend, "vulkan");
  assert.equal(normal.resourceFallback, null);
  normal.release();
  assert.equal(library.preferCpu, undefined);
});

test("large text fallback honors user choice and never replaces a vision model", async () => {
  const h = harness(6000);
  for (const [fallback, vision, model] of [[true,false,"agoragentic-starter"],[false,false,"liquid"],[true,true,"liquid"]]) {
    const turn = await h.host.begin({ ...library, resourceFallback: fallback }, { vision });
    assert.equal(turn.plan.modelId, model);
    assert.equal(turn.plan.backend, "cpu");
    turn.release();
  }
});

test("turn waiting on active reply replans without interrupting it or leaking reservations", async () => {
  const h = harness();
  h.set(false);
  const first = await h.host.begin(library);
  const queued = h.host.begin(library, { kind: "background" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.host.snapshot().queued, 1);
  h.set(true);
  assert.equal(h.connections.length, 1);
  assert.equal(h.leases[0].done, undefined);
  first.release();
  const second = await queued;
  assert.equal(second.plan.backend, "cpu");
  assert.equal(h.connections.length, 2);
  second.release();
  assert.ok(h.leases.every(lease => lease.done));
});
