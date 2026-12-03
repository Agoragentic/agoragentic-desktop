"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createResourcePlanCoordinator, ResourceWaitError, requirement } = require("../src/resource-plan.cjs");
const { createResourceTelemetry } = require("../src/resource-telemetry.cjs");

const gpu = (clock, free = 7000, name = "NVIDIA") => ({
  capturedAt: clock, ramCapturedAt: clock, gpuCapturedAt: clock,
  ramMiB: 16000, availableRamMiB: 8000,
  vulkanDevices: [{ index: 0, name: "Intel", memoryMiB: 4096, freeMiB: 100 }, { index: 1, name, memoryMiB: 12000, freeMiB: free }],
});

test("plans are immutable and normalize remote/CPU/unified targets", () => {
  const c = createResourcePlanCoordinator({ readSnapshot: async () => gpu(1000), now: () => 1000 });
  const plan = c.makePlan({ backend: "cpu", modelKey: "starter", ramMiB: 1000, reserveMiB: 500 });
  assert.equal(Object.isFrozen(plan), true);
  assert.deepEqual(requirement(plan), { target: "ram", ram: 1500, gpu: 0 });
  assert.equal(c.makePlan({ backend: "none", modelKey: "remote" }).backend, "remote");
  assert.throws(() => c.makePlan({ backend: "vulkan", modelKey: "x", gpuMiB: 1 }), /device identity/);
});

test("CPU plans require fresh RAM but do not require GPU evidence", async () => {
  let clock = 1000;
  const c = createResourcePlanCoordinator({ now: () => clock, readSnapshot: async () => ({ capturedAt: clock > 1000 ? 0 : clock, ramCapturedAt: clock > 1000 ? 0 : clock, ramMiB: 16000, availableRamMiB: 8000 }) });
  const lease = await c.acquire(c.makePlan({ backend: "cpu", modelKey: "cpu", ramMiB: 3000, reserveMiB: 1000 }));
  assert.equal((await lease.recheck()).ok, true);
  lease.release(); clock += 16000;
  await assert.rejects(() => c.acquire(c.makePlan({ backend: "cpu", modelKey: "old", ramMiB: 12000, reserveMiB: 0 }), { kind: "foreground" }), /fresh RAM/);
});

test("Darwin available-memory telemetry admits a starter and still rejects genuine low headroom", async () => {
  const total = 16 * 1048576 * 1024;
  let available = 7 * 1048576 * 1024;
  const telemetry = createResourceTelemetry({ platform: "darwin", totalmem: () => total, freemem: () => 200 * 1048576, availableMemory: () => available, now: () => 1000 });
  const c = createResourcePlanCoordinator({ now: () => 1000, readSnapshot: () => telemetry.readSnapshot() });
  const starter = c.makePlan({ backend: "cpu", modelKey: "starter", ramMiB: 1200, reserveMiB: 1024 });
  const lease = await c.acquire(starter, { kind: "foreground" });
  lease.release();
  available = 200 * 1048576;
  await assert.rejects(() => c.acquire(starter, { kind: "foreground" }), /RAM headroom|resource pressure/);
});

test("GPU plans reject stale or wrong-device evidence and accept only the selected device", async () => {
  let clock = 1000, sample = gpu(clock, 7000);
  const c = createResourcePlanCoordinator({ now: () => clock, readSnapshot: async () => sample });
  const plan = c.makePlan({ backend: "vulkan", device: "Vulkan1", modelKey: "gpu", ramMiB: 1000, gpuMiB: 5000, reserveMiB: 500 });
  const lease = await c.acquire(plan, { kind: "foreground" });
  lease.release();
  const wrongDevice = c.makePlan({ ...plan, device: "Vulkan0", modelKey: "wrong-device" });
  await assert.rejects(() => c.acquire(wrongDevice, { kind: "foreground" }), /resource pressure|GPU headroom/);
  sample = { ...gpu(clock, 7000), gpuCapturedAt: -20000 };
  await assert.rejects(() => c.acquire(plan, { kind: "foreground" }), /GPU evidence/);
  sample = gpu(clock, 1000);
  await assert.rejects(() => c.acquire(plan, { kind: "foreground" }), /GPU headroom|resource pressure/);
});

test("pressure recovery requires fresh above-threshold dwell before admission", async () => {
  let clock = 1000, free = 1000;
  const c = createResourcePlanCoordinator({ now: () => clock, policy: { recoveryDwellMs: 100, waitIntervalMs: 10 }, readSnapshot: async () => ({ capturedAt: clock, ramCapturedAt: clock, ramMiB: 16000, availableRamMiB: free }) });
  const plan = c.makePlan({ backend: "cpu", modelKey: "recover", ramMiB: 500 });
  let settled = false;
  const pending = c.acquire(plan, { kind: "background" }).then(lease => { settled = true; return lease; });
  await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(settled, false);
  free = 8000; clock = 1001;
  await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(settled, false);
  clock = 1102;
  const lease = await pending; lease.release();
});

test("foreground hard-fit admits through constrained pressure while background waits", async () => {
  const c = createResourcePlanCoordinator({ now: () => 1000, readSnapshot: async () => ({ capturedAt: 1000, ramCapturedAt: 1000, ramMiB: 16000, availableRamMiB: 2000 }) });
  const plan = c.makePlan({ backend: "cpu", modelKey: "foreground", ramMiB: 500, reserveMiB: 1000 });
  const foreground = await c.acquire(plan, { kind: "foreground" }); foreground.release();
  const controller = new AbortController();
  const background = c.acquire(plan, { kind: "background", signal: controller.signal });
  controller.abort();
  await assert.rejects(background, /cancelled/);
});

test("tryOnce reports typed admission pressure without holding a reservation", async () => {
  const c = createResourcePlanCoordinator({ now: () => 1000, readSnapshot: async () => ({ capturedAt: 1000, ramCapturedAt: 1000, ramMiB: 16000, availableRamMiB: 100 }) });
  const plan = c.makePlan({ backend: "cpu", modelKey: "blocked", ramMiB: 500 });
  await assert.rejects(() => c.acquire(plan, { kind: "background", tryOnce: true }), error => {
    assert.equal(error instanceof ResourceWaitError, true);
    assert.equal(error.code, "RESOURCE_WAIT");
    return true;
  });
  assert.equal(c.snapshot().reservations.length, 0);
});

test("parallel reservations prevent model overcommit and release permits reuse", async () => {
  const c = createResourcePlanCoordinator({ now: () => 1000, policy: { waitIntervalMs: 25 }, readSnapshot: async () => gpu(1000, 8000) });
  const a = await c.acquire(c.makePlan({ backend: "vulkan", device: "Vulkan1", modelKey: "a", ramMiB: 4000, gpuMiB: 5000, reserveMiB: 500 }), { kind: "background" });
  const pending = c.acquire(c.makePlan({ backend: "vulkan", device: "Vulkan1", modelKey: "b", ramMiB: 4000, gpuMiB: 5000, reserveMiB: 500 }), { kind: "background" });
  let settled = false; pending.then(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(settled, false);
  a.release();
  const b = await pending; b.release();
});

test("remote plans bypass local memory and keep a no-op recheck", async () => {
  let reads = 0;
  const c = createResourcePlanCoordinator({ readSnapshot: async () => { reads++; throw Error("must not read"); } });
  const lease = await c.acquire(c.makePlan({ backend: "remote", modelKey: "server" }), { kind: "background" });
  assert.equal((await lease.recheck()).ok, true); lease.release(); assert.equal(reads, 0);
});

test("background admission is cancellable and stop clears reservations", async () => {
  const controller = new AbortController();
  const c = createResourcePlanCoordinator({ readSnapshot: async () => ({ capturedAt: 1000, ramCapturedAt: 1000, ramMiB: 1000, availableRamMiB: 100 }), now: () => 1000, policy: { waitIntervalMs: 25 } });
  const pending = c.acquire(c.makePlan({ backend: "cpu", modelKey: "blocked", ramMiB: 500 }), { signal: controller.signal });
  controller.abort(); await assert.rejects(pending, /cancelled/); c.stop(); assert.equal(c.snapshot().reservations.length, 0);
});

test("host-owned resident evidence avoids double charging but renderer-like evidence does not", async () => {
  const c = createResourcePlanCoordinator({ now: () => 1000, readSnapshot: async () => ({ capturedAt: 1000, ramCapturedAt: 1000, ramMiB: 1000, availableRamMiB: 100 }) });
  const plan = c.makePlan({ backend: "cpu", modelKey: "resident", ramMiB: 900 });
  await assert.rejects(() => c.acquire(plan, { kind: "foreground", residentEvidence: { hostOwned: false, plan } }), /RAM headroom|resource pressure/);
  const lease = await c.acquire(plan, { kind: "foreground", residentEvidence: { hostOwned: true, plan } }); lease.release();
});

test("resident admission still requires fresh selected GPU evidence and inference reserve", async () => {
  let clock = 1000;
  let sample = gpu(clock, 7000);
  const c = createResourcePlanCoordinator({ now: () => clock, readSnapshot: async () => sample });
  const gpuPlan = c.makePlan({ backend: "vulkan", device: "Vulkan1", modelKey: "resident-gpu", ramMiB: 9000, gpuMiB: 5000, reserveMiB: 1000 });
  sample = { ...sample, gpuCapturedAt: -20000 };
  await assert.rejects(() => c.acquire(gpuPlan, { kind: "foreground", residentEvidence: { hostOwned: true, plan: gpuPlan } }), /fresh GPU/);
  sample = gpu(clock, 7000);
  const cpuPlan = c.makePlan({ backend: "cpu", modelKey: "resident-cpu", ramMiB: 9000, reserveMiB: 2000 });
  sample = { ...sample, availableRamMiB: 1000 };
  await assert.rejects(() => c.acquire(cpuPlan, { kind: "foreground", residentEvidence: { hostOwned: true, plan: cpuPlan } }), /resident inference reserve/);
});
