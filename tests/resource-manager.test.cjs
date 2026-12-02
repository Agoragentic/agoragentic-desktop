"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { classifySnapshot, createResourceManager } = require("../src/resource-manager.cjs");

const sample = (capturedAt, availableRamMiB = 8000, gpuFreeMiB = 7000) => ({
  capturedAt, ramMiB: 16000, availableRamMiB,
  gpuDevices: [], gpuDevice: { name: "test-gpu", memoryMiB: 12000, freeMiB: gpuFreeMiB },
});

test("classification uses fresh main-process RAM/GPU headroom and rejects stale data", () => {
  assert.equal(classifySnapshot(sample(1000, 8000, 7000), { now: () => 1000 }).level, "normal");
  assert.equal(classifySnapshot(sample(1000, 2500, 7000), { now: () => 1000 }).level, "constrained");
  assert.equal(classifySnapshot(sample(1000, 1000, 7000), { now: () => 1000 }).level, "critical");
  assert.equal(classifySnapshot(sample(1000), { now: () => 20000 }).level, "unknown");
  assert.equal(classifySnapshot({ ...sample(1000), capturedAt: undefined }, { now: () => 1000 }).level, "unknown");
  assert.equal(classifySnapshot({ ...sample(1000), availableRamMiB: null, gpuDevice: { memoryMiB: 12000, freeMiB: null } }, { now: () => 1000 }).level, "unknown");
  assert.equal(classifySnapshot({ ...sample(1000), availableRamMiB: 17000, gpuDevice: { memoryMiB: 12000, freeMiB: 13000 } }, { now: () => 1000 }).level, "unknown");
  assert.equal(classifySnapshot({ ...sample(1000), gpuDevice: { memoryMiB: 12000, freeMiB: 13000 } }, { now: () => 1000 }).level, "normal");
});

test("CPU-targeted admission ignores an unrelated GPU ratio while unknown target remains conservative", async () => {
  const manager = createResourceManager({ now: () => 1000, readSnapshot: async () => sample(1000, 8000, 100) });
  await manager.refresh();
  assert.equal(manager.admission("background", "ram").allowed, true);
  assert.equal(manager.admission("background", "all").allowed, false);
});

test("unknown target does not treat RAM-only evidence as GPU-safe", async () => {
  const manager = createResourceManager({ now: () => 1000, readSnapshot: async () => ({ capturedAt: 1000, ramMiB: 16000, availableRamMiB: 8000, vulkanDevices: [] }) });
  await manager.refresh();
  assert.equal(manager.levelFor("all"), "unknown");
  assert.equal(manager.admission("background", "all").allowed, false);
});

test("target-specific recovery keeps GPU pressure hysteresis independent from RAM", async () => {
  let clock = 1000, freeGpu = 100;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock, 8000, freeGpu) });
  await manager.refresh();
  assert.equal(manager.levelFor("ram"), "normal");
  assert.equal(manager.levelFor("gpu"), "critical");
  freeGpu = 4000;
  clock += 1;
  await manager.refresh();
  assert.equal(manager.levelFor("ram"), "normal");
  assert.equal(manager.levelFor("gpu"), "constrained");
  clock += 30001;
  freeGpu = 5000;
  await manager.refresh();
  assert.equal(manager.levelFor("gpu"), "normal");
});

test("target recovery dwell starts after ratios cross the recovery threshold", async () => {
  let clock = 1000, freeGpu = 100;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock, 8000, freeGpu) });
  await manager.refresh();
  assert.equal(manager.levelFor("gpu"), "critical");
  freeGpu = 3000; clock += 30001; await manager.refresh();
  assert.equal(manager.levelFor("gpu"), "constrained");
  freeGpu = 4000; clock += 1; await manager.refresh();
  assert.equal(manager.levelFor("gpu"), "constrained");
  clock += 30001; await manager.refresh();
  assert.equal(manager.levelFor("gpu"), "normal");
});

test("background admissions pause under pressure while foreground work is never interrupted", async () => {
  let clock = 1000;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock, 1000, 7000) });
  await manager.refresh();
  assert.equal(manager.admission("background").allowed, false);
  assert.equal(manager.begin("bg", "background").started, false);
  assert.equal(manager.begin("user-turn", "foreground").started, true);
  manager.end("user-turn");
  clock += 1000;
  assert.equal(manager.begin("bg-2", "background").started, false);
});

test("background admission waits for recovery and then owns a lease", async () => {
  let clock = 1000, constrained = true;
  const manager = createResourceManager({ now: () => clock, policy: { recoveryDwellMs: 0 }, readSnapshot: async () => sample(clock, constrained ? 1000 : 8000, 7000) });
  await manager.refresh();
  const waiting = manager.waitForAdmission("background", { intervalMs: 25 });
  await new Promise((resolve) => setTimeout(resolve, 35));
  constrained = false;
  clock += 1;
  const gate = await waiting;
  assert.equal(gate.allowed, true);
  assert.equal(manager.begin("bg-after-recovery", "background").started, true);
  manager.end("bg-after-recovery");
});

test("background admission wait is cancellable without creating a lease", async () => {
  const manager = createResourceManager({ now: () => 1000, readSnapshot: async () => sample(1000, 1000, 7000) });
  await manager.refresh();
  const controller = new AbortController();
  const waiting = manager.waitForAdmission("background", { signal: controller.signal, intervalMs: 1000 });
  controller.abort();
  await assert.rejects(waiting, (error) => error.name === "AbortError");
  assert.equal(manager.snapshot().work.background, 0);
});

test("stopping the manager cancels an admission wait without caller cleanup", async () => {
  const manager = createResourceManager({ now: () => 1000, readSnapshot: async () => sample(1000, 1000, 7000) });
  await manager.refresh();
  const waiting = manager.waitForAdmission("background", { intervalMs: 1000 });
  manager.stop();
  await assert.rejects(waiting, (error) => error.name === "AbortError");
});

test("stale or failed refreshes fail closed for new background work", async () => {
  let clock = 1000, fail = false;
  const manager = createResourceManager({ now: () => clock, policy: { maxSampleAgeMs: 100 }, readSnapshot: async () => {
    if (fail) throw new Error("sensor unavailable");
    return sample(clock);
  } });
  await manager.refresh();
  clock += 101;
  assert.equal(manager.admission("background").allowed, false);
  fail = true;
  await manager.refresh();
  assert.equal(manager.snapshot().level, "unknown");
  assert.equal(manager.admission("background").allowed, false);
});

test("a sample without a capture time cannot authorize background work", async () => {
  const manager = createResourceManager({ readSnapshot: async () => ({ ramMiB: 16000, availableRamMiB: 12000 }) });
  await manager.refresh();
  assert.equal(manager.snapshot().level, "unknown");
  assert.equal(manager.admission("background").allowed, false);
});

test("a throwing state observer cannot reject a valid refresh or alter admission", async () => {
  let clock = 1000;
  const manager = createResourceManager({
    now: () => clock,
    readSnapshot: async () => sample(clock),
    onState: () => { throw new Error("renderer observer failed"); },
  });
  await assert.doesNotReject(() => manager.refresh());
  assert.equal(manager.snapshot().level, "normal");
  assert.equal(manager.admission("background").allowed, true);
});

test("a hung telemetry read is bounded, aborted, and cannot overlap a later native probe", async () => {
  let reads = 0, active = 0, signal, resolveRead;
  const manager = createResourceManager({ policy: { readTimeoutMs: 10 }, readSnapshot: (input) => {
    reads++; active++; signal = input.signal;
    return new Promise((resolve) => { resolveRead = () => { active--; resolve(sample(1000)); }; });
  } });
  const started = Date.now();
  await manager.refresh();
  assert.ok(Date.now() - started < 200);
  assert.equal(signal.aborted, true);
  assert.equal(active, 1, "a native reader that ignores abort remains tracked");
  await manager.refresh();
  assert.equal(reads, 1, "a second refresh must not overlap the unsettled reader");
  resolveRead();
  await new Promise((resolve) => setImmediate(resolve));
  await manager.refresh();
  assert.equal(reads, 2);
  assert.equal(active, 1);
  manager.stop();
  assert.equal(manager.snapshot().level, "unknown");
});

test("stop aborts a cooperative telemetry read", async () => {
  let signal;
  const manager = createResourceManager({ readSnapshot: ({ signal: s }) => {
    signal = s;
    return new Promise((resolve, reject) => s.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  } });
  const pending = manager.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  manager.stop();
  await pending;
  assert.equal(signal.aborted, true);
});

test("hysteresis requires a recovery dwell and stale samples cannot lower the guard", async () => {
  let clock = 1000;
  let pressured = true;
  const manager = createResourceManager({
    now: () => clock,
    readSnapshot: async () => sample(clock, pressured ? 1000 : 8000, 7000),
    policy: { recoveryDwellMs: 5000 },
  });
  await manager.refresh();
  assert.equal(manager.snapshot().level, "critical");
  pressured = false; clock += 1000; await manager.refresh();
  assert.equal(manager.snapshot().level, "constrained");
  clock += 5000; await manager.refresh();
  assert.equal(manager.snapshot().level, "normal");
  clock += 1;
  const old = manager.snapshot().capturedAt;
  pressured = true;
  clock += 1; await manager.refresh();
  assert.ok(manager.snapshot().capturedAt > old);
});

test("all-target recovery requires a continuous dwell above the recovery ratio", async () => {
  let clock = 1000, free = 1000;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock, free, 7000), policy: { recoveryDwellMs: 100 } });
  await manager.refresh();
  free = 4000; clock = 1100; await manager.refresh(); // 25% is below recovery.
  clock = 1400; await manager.refresh();
  free = 8000; clock = 1401; await manager.refresh();
  assert.equal(manager.admission("background", "all").allowed, false);
  clock = 1450; await manager.refresh();
  assert.equal(manager.admission("background", "all").allowed, false);
  free = 4000; clock = 1451; await manager.refresh(); // Oscillation resets dwell.
  free = 8000; clock = 1460; await manager.refresh();
  clock = 1501; await manager.refresh();
  assert.equal(manager.admission("background", "all").allowed, false);
  clock = 1560; await manager.refresh();
  assert.equal(manager.admission("background", "all").allowed, true);
});

test("target recovery history is retained before the first admission query", async () => {
  let clock = 1000, free = 1000;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock, free, 7000), policy: { recoveryDwellMs: 100 } });
  await manager.refresh(); // No RAM admission query during pressure.
  free = 8000; clock = 1001; await manager.refresh();
  assert.equal(manager.admission("background", "ram").allowed, false);
  clock = 1101; await manager.refresh();
  assert.equal(manager.admission("background", "ram").allowed, true);
});

test("GPU capacity alone cannot authorize a model when RAM evidence is missing", async () => {
  const manager = createResourceManager({ now: () => 1000, readSnapshot: async () => sample(1000, null, 7000) });
  await manager.refresh();
  assert.equal(manager.admission("background", "all").allowed, false);
  assert.equal(manager.admission("background", "ram").allowed, false);
});

test("idle unload never targets a resource with active work and preserves a later idle resource", async () => {
  let clock = 1000, active = 1, unloads = 0;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock) , policy: { idleAfterMs: 100 } });
  manager.registerResource("busy", { lastUsedAt: 0, activeCount: () => active, unload: async () => { unloads++; return true; } });
  manager.registerResource("idle", { lastUsedAt: 0, activeCount: () => 0, unload: async () => { unloads++; return true; } });
  clock = 1000;
  assert.deepEqual(await manager.unloadIdle(), [{ id: "idle", unloaded: true }]);
  assert.equal(unloads, 1);
  active = 0;
  assert.deepEqual(await manager.unloadIdle(), [{ id: "busy", unloaded: true }]);
  assert.equal(unloads, 2);
});

test("concurrent idle sweeps share one serialized unload and do not repeat until touched", async () => {
  let clock = 1000, calls = 0, release;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock), policy: { idleAfterMs: 100 } });
  manager.registerResource("model", { lastUsedAt: 0, activeCount: () => 0, unload: () => new Promise((resolve) => { calls++; release = resolve; }) });
  const first = manager.unloadIdle(), second = manager.unloadIdle();
  assert.equal(first, second);
  assert.equal(calls, 1);
  release(true);
  assert.deepEqual(await first, [{ id: "model", unloaded: true }]);
  assert.deepEqual(await manager.unloadIdle(), []);
  manager.touchResource("model");
  clock += 100;
  const again = manager.unloadIdle();
  release(true);
  assert.deepEqual(await again, [{ id: "model", unloaded: true }]);
});

test("an idle callback that observes newly started work vetoes the unload", async () => {
  let clock = 1000, active = 0, calls = 0;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock), policy: { idleAfterMs: 100 } });
  manager.registerResource("race", { lastUsedAt: 0, activeCount: () => active, unload: async () => {
    calls++; active = 1; return false;
  } });
  assert.deepEqual(await manager.unloadIdle(), [{ id: "race", unloaded: false }]);
  assert.equal(calls, 1);
});

test("a pressure sweep uses a short idle threshold but still respects active work", async () => {
  let clock = 1000, active = 1, unloads = 0;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock) });
  manager.registerResource("pressure", { lastUsedAt: 0, activeCount: () => active, unload: async () => { unloads++; return true; } });
  assert.deepEqual(await manager.unloadIdle(1000), []);
  active = 0;
  assert.deepEqual(await manager.unloadIdle(1000), [{ id: "pressure", unloaded: true }]);
  assert.equal(unloads, 1);
});

test("a foreground lease keeps a model protected across an async tool wait", async () => {
  let clock = 1000, leases = 1, unloads = 0;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock) });
  manager.registerResource("leased", { lastUsedAt: 0, activeCount: () => leases, unload: async () => { unloads++; return true; } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(await manager.unloadIdle(1), []);
  leases = 0;
  assert.deepEqual(await manager.unloadIdle(1), [{ id: "leased", unloaded: true }]);
  assert.equal(unloads, 1);
});

test("fallback requires a measured fit and never overrides a user pin", async () => {
  let clock = 1000;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock, 8000, 7000), policy: { reserveMiB: 1000 } });
  await manager.refresh();
  assert.deepEqual(manager.fallback({ requested: "large", fallback: "small", requiredMiB: 5000 }), { selected: "small", changed: true, reason: "fallback fits the latest measured headroom and reserve" });
  assert.equal(manager.fallback({ requested: "large", fallback: "small", requiredMiB: 9000 }).selected, "large");
  assert.equal(manager.fallback({ requested: "large", fallback: "small", requiredMiB: 1, userPinned: true }).changed, false);
});

test("CPU fallback proves against RAM without requiring unrelated VRAM headroom", async () => {
  let clock = 1000;
  const manager = createResourceManager({ now: () => clock, readSnapshot: async () => sample(clock, 8000, 500) });
  await manager.refresh();
  assert.equal(manager.fallback({ requested: "gpu-large", fallback: "cpu-small", requiredMiB: 5000, fallbackKind: "ram" }).changed, true);
  assert.equal(manager.fallback({ requested: "gpu-large", fallback: "cpu-small", requiredMiB: 5000 }).changed, false);
});
