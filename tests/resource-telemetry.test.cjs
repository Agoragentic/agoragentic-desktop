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
    availableMemory: () => 8 * 1048576 * 1024,
    gpuRefreshMs: 60000,
    hardwareReader: async () => { probes++; return { gpuDevice: { name: "Vulkan0", memoryMiB: 12000, freeMiB: 7000 } }; },
  });
  assert.deepEqual(await telemetry.readSnapshot(), { capturedAt: 1000, ramCapturedAt: 1000, ramMiB: 16384, availableRamMiB: 8192 });
  await telemetry.refreshHardware(true);
  assert.deepEqual(await telemetry.readSnapshot(), { capturedAt: 1000, ramCapturedAt: 1000, gpuCapturedAt: 1000, ramMiB: 16384, availableRamMiB: 8192, gpuDevice: { name: "Vulkan0", memoryMiB: 12000, freeMiB: 7000 } });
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
    availableMemory: () => 4 * 1048576 * 1024,
    probeTimeoutMs: 5,
    hardwareReader: () => new Promise(() => {}),
  });
  await telemetry.refreshHardware(true);
  assert.deepEqual(await telemetry.readSnapshot(), { capturedAt: 1000, ramCapturedAt: 1000, ramMiB: 8192, availableRamMiB: 4096 });
});

test("Darwin uses OS available memory while preserving freemem fallback", async () => {
  const telemetry = createResourceTelemetry({ platform: "darwin", totalmem: () => 16 * 1048576 * 1024, freemem: () => 200 * 1048576, availableMemory: () => 7 * 1048576 * 1024 });
  assert.equal((await telemetry.readSnapshot()).availableRamMiB, 7168);
  const fallback = createResourceTelemetry({ platform: "darwin", totalmem: () => 16 * 1048576 * 1024, freemem: () => 200 * 1048576, availableMemory: () => { throw Error("unsupported"); } });
  assert.equal((await fallback.readSnapshot()).availableRamMiB, 200);
});

test("Darwin rejects malformed available memory but preserves a real zero", async () => {
  const total = 16 * 1048576 * 1024;
  for (const value of ["0", NaN, Infinity, -1, total + 1]) {
    const telemetry = createResourceTelemetry({ platform: "darwin", totalmem: () => total, freemem: () => 300 * 1048576, availableMemory: () => value });
    assert.equal((await telemetry.readSnapshot()).availableRamMiB, 300);
  }
  const zero = createResourceTelemetry({ platform: "darwin", totalmem: () => total, freemem: () => 300 * 1048576, availableMemory: () => 0 });
  assert.equal((await zero.readSnapshot()).availableRamMiB, 0);
});

test("non-Darwin telemetry never calls the Darwin available-memory provider", async () => {
  let calls = 0;
  const availableMemory = () => { calls++; return 0; };
  for (const platform of ["win32", "linux"]) {
    const telemetry = createResourceTelemetry({ platform, totalmem: () => 16 * 1048576 * 1024, freemem: () => 4 * 1048576 * 1024, availableMemory });
    assert.equal((await telemetry.readSnapshot()).availableRamMiB, 4096);
  }
  assert.equal(calls, 0);
});

test("missing GPU numbers stay unknown and a late aborted result is discarded", async () => {
  let release;
  const telemetry = createResourceTelemetry({
    probeTimeoutMs: 5,
    totalmem: () => 8 * 1048576 * 1024,
    freemem: () => 4 * 1048576 * 1024,
    availableMemory: () => 4 * 1048576 * 1024,
    hardwareReader: () => new Promise((resolve) => { release = resolve; }),
  });
  const pending = telemetry.refreshHardware(true);
  await new Promise((resolve) => setTimeout(resolve, 15));
  telemetry.stop();
  release({ gpuDevice: { name: "late", memoryMiB: null, freeMiB: null } });
  await pending;
  const snapshot = await telemetry.readSnapshot();
  assert.equal(snapshot.ramMiB, 8192);
  assert.equal(snapshot.gpuDevice, undefined, "late aborted GPU data must not enter the next sample");
});

test("a timed-out native reader remains fenced until it settles", async () => {
  let reads = 0, release;
  const telemetry = createResourceTelemetry({
    probeTimeoutMs: 5,
    hardwareReader: () => { reads++; return new Promise((resolve) => { release = resolve; }); },
  });
  const first = telemetry.refreshHardware(true);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setTimeout(resolve, 15));
  const second = telemetry.refreshHardware(true);
  assert.equal(reads, 1, "a timed-out reader must not overlap a second native probe");
  telemetry.stop();
  release({ gpuDevice: { name: "settled", memoryMiB: 4, freeMiB: 2 } });
  await Promise.all([first, second]);
  assert.equal(reads, 1);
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
  assert.equal((await telemetry.readSnapshot()).gpuDevice, undefined, "stop discards an aborted late result");
  assert.equal(probes, 1, "stop prevents a later native probe");
});
