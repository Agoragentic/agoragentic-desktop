"use strict";
const os = require("node:os");
const { execFile } = require("node:child_process");
function parseVulkanDevices(output) {
  return String(output)
    .split(/\r?\n/)
    .flatMap((line) => {
      const match = line.match(
        /^\s*Vulkan(\d+):\s*(.+?)\s*\((\d+) MiB,\s*(\d+) MiB free\)/i,
      );
      return match
        ? [
            {
              index: Number(match[1]),
              name: match[2],
              memoryMiB: Number(match[3]),
              freeMiB: Number(match[4]),
            },
          ]
        : [];
    });
}
function parseGpuJson(raw) {
  try {
    return []
      .concat(JSON.parse(raw))
      .filter((x) => x?.Name)
      .map((x) => ({
        name: String(x.Name),
        memoryMiB: Number(x.AdapterRAM || 0) / 1048576,
      }));
  } catch {
    return [];
  }
}
// macOS `vm_stat`: memory the system can hand to a new process right away (free, inactive, speculative and purgeable
// pages). os.freemem() counts only free pages, which macOS keeps low on purpose, so it would understate what fits.
function parseVmStat(output) {
  const text = String(output || "");
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1] || 0);
  if (!page) return null;
  const pages = (label) => Number(new RegExp("^Pages " + label + ":\\s+(\\d+)", "m").exec(text)?.[1] || 0);
  return Math.floor(((pages("free") + pages("inactive") + pages("speculative") + pages("purgeable")) * page) / 1048576);
}
// Apple Silicon shares memory between CPU and GPU. Metal lets one process keep about two thirds of RAM resident on
// the GPU (three quarters on Macs with 36 GB or more), unless `sysctl iogpu.wired_limit_mb` raised the limit.
function appleGpuBudgetMiB(ramMiB, wiredLimitMiB = 0) {
  if (wiredLimitMiB > 0) return Math.min(wiredLimitMiB, ramMiB);
  return Math.floor(ramMiB * (ramMiB >= 36 * 1024 ? 0.75 : 0.67));
}
function appleSiliconDevice({ chip, ramMiB, availableRamMiB, wiredLimitMiB }) {
  const budget = appleGpuBudgetMiB(ramMiB, wiredLimitMiB);
  return { index: 0, name: (chip || "Apple Silicon").trim() + " GPU", memoryMiB: budget, freeMiB: Math.max(0, Math.min(budget, availableRamMiB)), unified: true };
}
function probe(exec, cmd, args, timeout) {
  return new Promise((resolve) =>
    exec(
      cmd,
      args,
      { windowsHide: true, timeout, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) =>
        resolve(error ? "" : String(stdout) + "\n" + String(stderr)),
    ),
  );
}
async function inspectHardware({ vulkanBinary, execFileImpl = execFile, platform = process.platform, arch = process.arch,
  totalmem = os.totalmem, freemem = os.freemem } = {}) {
  const ramMiB = Math.floor(totalmem() / 1048576);
  let availableRamMiB = Math.floor(freemem() / 1048576);
  let devices = [],
    gpus = [];
  if (platform === "darwin") {
    const [vm, chip, wired] = await Promise.all([
      probe(execFileImpl, "/usr/bin/vm_stat", [], 4000),
      probe(execFileImpl, "/usr/sbin/sysctl", ["-n", "machdep.cpu.brand_string"], 4000),
      probe(execFileImpl, "/usr/sbin/sysctl", ["-n", "iogpu.wired_limit_mb"], 4000),
    ]);
    const available = parseVmStat(vm);
    if (available !== null) availableRamMiB = Math.min(ramMiB, available);
    const name = chip.split(/\r?\n/)[0].trim();
    // The bundled Intel build has no Metal backend, and an x64 app under Rosetta can't use it either.
    const metalDevice = arch === "arm64" ? appleSiliconDevice({ chip: name, ramMiB, availableRamMiB, wiredLimitMiB: Number.parseInt(wired, 10) || 0 }) : null;
    gpus = name ? [{ name, memoryMiB: metalDevice ? metalDevice.memoryMiB : 0 }] : [];
    const usable = metalDevice && metalDevice.freeMiB >= 1800 ? metalDevice : null;
    return { platform, ramMiB, availableRamMiB, gpus, vulkanDevices: [], vulkanDevice: null, metalDevice, gpuDevice: usable, backend: usable ? "metal" : "cpu" };
  }
  if (platform === "win32") {
    const [video, list] = await Promise.all([
      probe(
        execFileImpl,
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress",
        ],
        6500,
      ),
      vulkanBinary
        ? probe(execFileImpl, vulkanBinary, ["--list-devices"], 12000)
        : Promise.resolve(""),
    ]);
    devices = parseVulkanDevices(list);
    gpus = parseGpuJson(video);
  }
  const shared = (name) =>
    (/intel/i.test(name) && !/arc/i.test(name)) ||
    /Radeon\(TM\) Graphics|Radeon.*\b[68]\d{2}M\b/i.test(name);
  const vulkanDevice =
    devices
      .filter((x) => !shared(x.name) && x.freeMiB >= 1800)
      .sort((a, b) => b.freeMiB - a.freeMiB)[0] || null;
  return {
    platform,
    ramMiB,
    availableRamMiB,
    gpus,
    vulkanDevices: devices,
    vulkanDevice,
    gpuDevice: vulkanDevice,
    backend: vulkanDevice ? "vulkan" : "cpu",
  };
}
// The GPU a model would load onto (a Vulkan card or the Apple GPU), or null for CPU inference.
function gpuOf(h) {
  if (!h || !["vulkan", "metal"].includes(h.backend)) return null;
  return h.gpuDevice || (h.backend === "vulkan" ? h.vulkanDevice : h.metalDevice) || null;
}
// The engine's --device value: a Vulkan card by index; Metal has a single device and takes none.
function deviceFor(h) {
  const gpu = gpuOf(h);
  return gpu && h.backend === "vulkan" ? "Vulkan" + gpu.index : undefined;
}
// The same hardware with less GPU memory free (memory another resident model keeps).
function withGpuReserve(h, reserveMiB) {
  const gpu = gpuOf(h);
  if (!gpu) return null;
  const device = { ...gpu, freeMiB: gpu.freeMiB - reserveMiB };
  return { ...h, gpuDevice: device, ...(h.backend === "vulkan" ? { vulkanDevice: device } : { metalDevice: device }) };
}
const engineLabel = (h) => h?.backend === "metal" && gpuOf(h) ? "llama.cpp · Metal" : h?.backend === "vulkan" && gpuOf(h) ? "llama.cpp · Vulkan" : "llama.cpp · CPU";
function recommendModel(
  hardware,
  catalog,
  freeDiskMiB = Infinity,
) {
  return recommendationDetails(hardware, catalog, freeDiskMiB).model;
}
function memoryBudgetMiB(hardware) {
  const { availableRamMiB, ramMiB } = hardware || {};
  const free = availableRamMiB ?? ramMiB;
  if (!Number.isFinite(free)) return 0;
  const gpu = gpuOf(hardware);
  return gpu
    ? Math.min(gpu.freeMiB * 0.82, gpu.freeMiB - 1600)
    : free - Math.max(1600, free * 0.33);
}
function recommendationDetails(hardware, catalog, freeDiskMiB = Infinity, { preferStarter = false } = {}) {
  const { availableRamMiB, ramMiB } = hardware;
  const free = availableRamMiB ?? ramMiB;
  const gpu = gpuOf(hardware);
  const budgetMiB = memoryBudgetMiB(hardware);
  if (!Number.isFinite(free) || free < 1300) return { model: null, budgetMiB, reason: "Not enough free system memory for a larger catalog model." };
  // Setup favors a small, capable starting model, not the largest download.
  // Keep the generic fit helper unchanged for library/dual-lane planning.
  const preferred = preferStarter ? catalog.find(s => s.preferredStarter === true) : null;
  const candidates = preferred ? [preferred] : catalog;
  const model = candidates
      .filter(
        (s) =>
          s.sizeMiB <= budgetMiB &&
          (!preferred || (free >= (gpu ? 1300 : s.sizeMiB + 1400) + 1024 &&
            (!gpu || gpu.freeMiB >= s.sizeMiB + 1600 + 1024))) &&
          (s.installed || s.sizeMiB + 256 <= freeDiskMiB),
      )
      .sort((a, b) => b.sizeMiB - a.sizeMiB)[0] || null;
  const resource = gpu ? "estimated free GPU memory" : "estimated free system-memory budget";
  return {
    model,
    budgetMiB,
    reason: preferred
      ? model ? "Preferred local starter; fits available memory with room for other apps. Qwen 0.5B remains the low-memory fallback."
        : "The preferred local starter does not fit the current memory or storage budget. Use the included Qwen 0.5B fallback."
      : model
      ? `Largest catalog model that fits ${resource} and the selected drive's free space.`
      : `No catalog model fits ${resource} and the selected drive's free space.`,
  };
}
module.exports = {
  inspectHardware,
  parseVmStat,
  appleGpuBudgetMiB,
  appleSiliconDevice,
  gpuOf,
  deviceFor,
  withGpuReserve,
  engineLabel,
  memoryBudgetMiB,
  recommendationDetails,
  parseVulkanDevices,
  parseGpuJson,
  recommendModel,
};
