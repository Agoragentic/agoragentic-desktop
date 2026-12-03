"use strict";

const os = require("node:os");
const { inspectHardware } = require("./hardware.cjs");

const DEFAULT_GPU_REFRESH_MS = 60_000;
const DEFAULT_PROBE_TIMEOUT_MS = 8_000;

function finite(value) {
  if (value === null || value === undefined || value === "") return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function createResourceTelemetry({
  platform = process.platform,
  arch = process.arch,
  vulkanBinary,
  totalmem = os.totalmem,
  freemem = os.freemem,
  availableMemory = typeof process.availableMemory === "function" ? () => process.availableMemory() : null,
  hardwareReader = inspectHardware,
  now = () => Date.now(),
  gpuRefreshMs = DEFAULT_GPU_REFRESH_MS,
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
} = {}) {
  let hardware = null;
  let hardwareCapturedAt = 0;
  let probeInFlight = null;
  let stopped = false;

  async function refreshHardware(force = false) {
    if (stopped) return hardware;
    if (!force && hardware && now() - hardwareCapturedAt < gpuRefreshMs) return hardware;
    if (probeInFlight) return probeInFlight.publicResult;
    const controller = new AbortController();
    let timer;
    const entry = { controller, publicResult: null };
    const underlying = Promise.resolve().then(() => hardwareReader({ platform, arch, vulkanBinary, signal: controller.signal }))
      .then((result) => {
        if (!controller.signal.aborted && result && typeof result === "object") {
          hardware = result;
          hardwareCapturedAt = now();
        }
        return hardware;
      })
      .catch(() => hardware)
      .finally(() => {
        clearTimeout(timer);
        if (probeInFlight === entry) probeInFlight = null;
      });
    entry.publicResult = Promise.race([
      underlying,
      new Promise((resolve) => { timer = setTimeout(() => { controller.abort(); resolve(hardware); }, probeTimeoutMs); }),
    ]);
    probeInFlight = entry;
    return entry.publicResult;
  }

  async function readSnapshot() {
    const capturedAt = now();
    const totalBytes = Number(totalmem());
    const totalValid = Number.isFinite(totalBytes) && totalBytes >= 0;
    const freeBytes = Number(freemem());
    let availableBytes = freeBytes;
    if (platform === "darwin" && typeof availableMemory === "function" && totalValid) {
      try {
        const candidate = availableMemory();
        if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0 && candidate <= totalBytes) availableBytes = candidate;
      } catch {}
    }
    const availableValid = Number.isFinite(availableBytes) && availableBytes >= 0 && (!totalValid || availableBytes <= totalBytes);
    const ramMiB = totalValid ? Math.floor(totalBytes / 1048576) : null;
    const availableRamMiB = availableValid ? Math.floor(availableBytes / 1048576) : null;
    const sample = {
      capturedAt,
      ramCapturedAt: capturedAt,
      ramMiB: finite(ramMiB),
      availableRamMiB: finite(availableRamMiB),
    };
    if (hardware && now() - hardwareCapturedAt <= gpuRefreshMs) {
      sample.gpuCapturedAt = hardwareCapturedAt;
      if (Array.isArray(hardware.vulkanDevices)) sample.vulkanDevices = hardware.vulkanDevices.map((device) => ({
        ...(device.index === undefined ? {} : { index: device.index }),
        name: String(device.name || "GPU").slice(0, 160),
        memoryMiB: finite(device.memoryMiB),
        freeMiB: finite(device.freeMiB),
      }));
      const gpu = hardware.gpuDevice || hardware.metalDevice || hardware.vulkanDevice;
      if (gpu) sample.gpuDevice = {
        ...(gpu.index === undefined ? {} : { index: gpu.index }),
        name: String(gpu.name || "GPU").slice(0, 160),
        memoryMiB: finite(gpu.memoryMiB),
        freeMiB: finite(gpu.freeMiB),
      };
    }
    return sample;
  }

  function stop() {
    stopped = true;
    probeInFlight?.controller.abort();
  }

  return { readSnapshot, refreshHardware, stop, snapshot: () => ({ hardware, capturedAt: hardwareCapturedAt, checking: !!probeInFlight }) };
}

module.exports = { createResourceTelemetry, DEFAULT_GPU_REFRESH_MS, DEFAULT_PROBE_TIMEOUT_MS };
