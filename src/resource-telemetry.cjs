"use strict";

const os = require("node:os");
const { inspectHardware } = require("./hardware.cjs");

const DEFAULT_GPU_REFRESH_MS = 60_000;
const DEFAULT_PROBE_TIMEOUT_MS = 8_000;

function finite(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function createResourceTelemetry({
  platform = process.platform,
  arch = process.arch,
  vulkanBinary,
  totalmem = os.totalmem,
  freemem = os.freemem,
  hardwareReader = inspectHardware,
  now = () => Date.now(),
  gpuRefreshMs = DEFAULT_GPU_REFRESH_MS,
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
} = {}) {
  let hardware = null;
  let hardwareCapturedAt = 0;
  let hardwarePromise = null;
  let stopped = false;

  async function refreshHardware(force = false) {
    if (stopped) return hardware;
    if (!force && hardware && now() - hardwareCapturedAt < gpuRefreshMs) return hardware;
    if (hardwarePromise) return hardwarePromise;
    hardwarePromise = (async () => {
      let timer;
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => hardwareReader({ platform, arch, vulkanBinary })),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("GPU probe timed out")), probeTimeoutMs); }),
        ]);
        if (result && typeof result === "object") {
          hardware = result;
          hardwareCapturedAt = now();
        }
      } catch {
        // Preserve the last known GPU sample, but never manufacture zero free VRAM.
      } finally {
        clearTimeout(timer);
        hardwarePromise = null;
      }
      return hardware;
    })();
    return hardwarePromise;
  }

  async function readSnapshot() {
    const ramMiB = Math.floor(Number(totalmem()) / 1048576);
    const availableRamMiB = Math.floor(Number(freemem()) / 1048576);
    const sample = {
      capturedAt: now(),
      ramMiB: finite(ramMiB),
      availableRamMiB: finite(availableRamMiB),
    };
    if (hardware && now() - hardwareCapturedAt <= gpuRefreshMs) {
      if (Array.isArray(hardware.vulkanDevices)) sample.vulkanDevices = hardware.vulkanDevices.map((device) => ({
        name: String(device.name || "GPU").slice(0, 160),
        memoryMiB: finite(device.memoryMiB),
        freeMiB: finite(device.freeMiB),
      }));
      const gpu = hardware.gpuDevice || hardware.metalDevice || hardware.vulkanDevice;
      if (gpu) sample.gpuDevice = {
        name: String(gpu.name || "GPU").slice(0, 160),
        memoryMiB: finite(gpu.memoryMiB),
        freeMiB: finite(gpu.freeMiB),
      };
    }
    return sample;
  }

  function stop() {
    stopped = true;
  }

  return { readSnapshot, refreshHardware, stop, snapshot: () => ({ hardware, capturedAt: hardwareCapturedAt, checking: !!hardwarePromise }) };
}

module.exports = { createResourceTelemetry, DEFAULT_GPU_REFRESH_MS, DEFAULT_PROBE_TIMEOUT_MS };
