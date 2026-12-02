"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createResourceTelemetry } = require("../src/resource-telemetry.cjs");

test("telemetry bridge samples cheap RAM immediately and preserves real GPU fields", async () => {
  let clock = 1000, probes = 0;
  const telemetry = createResourceTelemetry({
    now: () => clock,
    totalmem: () => 16 * 1048576 * 1024,
    freemem: () => 8 * 1048576 * 1024,
    gpuRefreshMs: 60000,
    hardwareReader: async () => { probes++; return { gpuDevice: { name: "Vulkan0", memoryMiB: 12000, freeMiB: 7000 } }; },
  });
  assert.deepEqual(await telemetry.readSnapshot(), { capturedAt: 1000, ramMiB: 16384, availableRamMiB: 8192 });
  await telemetry.refreshHardware(true);
  assert.deepEqual(await telemetry.readSnapshot(), { capturedAt: 1000, ramMiB: 16384, availableRamMiB: 8192, gpuDevice: { name: "Vulkan0", memoryMiB: 12000, freeMiB: 7000 } });
  clock += 1000;
  await telemetry.refreshHardware();
  assert.equal(probes, 1, "fresh GPU evidence is reused between bounded probes");
});

test("failed or timed-out GPU probes remain unknown rather than becoming zero VRAM", async () => {
  let clock = 1000;
  const telemetry = createResourceTelemetry({
    now: () => clock,
    totalmem: () => 8 * 1048576 * 1024,
    freemem: () => 4 * 1048576 * 1024,
    probeTimeoutMs: 5,
    hardwareReader: () => new Promise(() => {}),
  });
  await telemetry.refreshHardware(true);
  assert.deepEqual(await telemetry.readSnapshot(), { capturedAt: 1000, ramMiB: 8192, availableRamMiB: 4096 });
});

test("concurrent GPU refreshes coalesce and stop prevents later probes", async () => {
  let probes = 0, release;
  const telemetry = createResourceTelemetry({ hardwareReader: () => { probes++; return new Promise((resolve) => { release = resolve; }); } });
  const one = telemetry.refreshHardware(true), two = telemetry.refreshHardware(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(probes, 1);
  telemetry.stop();
  release({ gpuDevice: { name: "late", memoryMiB: 1, freeMiB: 1 } });
  await Promise.all([one, two]);
  assert.equal((await telemetry.refreshHardware(true))?.gpuDevice?.name, "late");
  assert.equal(probes, 1, "stop prevents a later native probe");
});
