"use strict";

// Host-owned admission for one immutable model plan. This module deliberately
// does not inspect renderer state, choose a fallback, unload a process, or
// touch another application's resources. The engine remains the final load
// and active-request fence.

const DEFAULTS = Object.freeze({
  maxRamAgeMs: 15_000,
  maxGpuAgeMs: 15_000,
  readTimeoutMs: 1_500,
  waitIntervalMs: 1_000,
  constrainedRatio: 0.20,
  criticalRatio: 0.10,
  recoverRatio: 0.30,
  recoveryDwellMs: 30_000,
});

class ResourceWaitError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "ResourceWaitError";
    this.code = "RESOURCE_WAIT";
    this.sample = details.sample;
  }
}

function number(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function positiveOrZero(value, label) {
  const n = number(value, null);
  if (n === null || n < 0) throw new TypeError(`${label} must be a finite non-negative number`);
  return n;
}

function freezePlan(input, plannedAt) {
  if (!input || typeof input !== "object") throw new TypeError("resource plan is required");
  const backend = String(input.backend || "cpu").toLowerCase();
  if (!["cpu", "vulkan", "metal", "remote", "none"].includes(backend)) throw new TypeError("unsupported resource-plan backend");
  const normalizedBackend = backend === "none" ? "remote" : backend;
  const modelKey = String(input.modelKey || "").trim();
  if (!modelKey) throw new TypeError("resource plan modelKey is required");
  const device = input.device === undefined || input.device === null ? null : String(input.device);
  if (normalizedBackend === "vulkan" && !device) throw new TypeError("GPU resource plans require a device identity");
  const plan = {
    backend: normalizedBackend,
    device,
    ramMiB: positiveOrZero(input.ramMiB ?? 0, "ramMiB"),
    gpuMiB: positiveOrZero(input.gpuMiB ?? 0, "gpuMiB"),
    reserveMiB: positiveOrZero(input.reserveMiB ?? 0, "reserveMiB"),
    unifiedMemory: input.unifiedMemory === true,
    modelKey,
    plannedAt: number(input.plannedAt, plannedAt),
  };
  return Object.freeze(plan);
}

function samePlan(a, b) {
  return !!a && !!b && a.backend === b.backend && a.device === b.device &&
    a.ramMiB === b.ramMiB && a.gpuMiB === b.gpuMiB && a.reserveMiB === b.reserveMiB &&
    a.unifiedMemory === b.unifiedMemory && a.modelKey === b.modelKey;
}

function deviceFor(sample, plan) {
  const devices = Array.isArray(sample?.vulkanDevices) ? sample.vulkanDevices : [];
  const match = devices.find((device) => {
    const id = device?.index === undefined ? null : `Vulkan${device.index}`;
    return id === plan.device || String(device?.name || "") === plan.device;
  });
  if (match) return match;
  const gpu = sample?.gpuDevice;
  if (gpu && (`Vulkan${gpu.index}` === plan.device || String(gpu.name || "") === plan.device)) return gpu;
  return null;
}

function timestamp(sample, key) {
  const value = number(sample?.[key], null);
  return value === null ? number(sample?.capturedAt, null) : value;
}

function ageOK(sample, key, now, maxAge) {
  const at = timestamp(sample, key);
  return at !== null && now >= at && now - at <= maxAge;
}

function requirement(plan) {
  if (plan.backend === "remote") return { ram: 0, gpu: 0, target: "none" };
  if (plan.unifiedMemory || plan.backend === "metal") return { ram: Math.max(plan.ramMiB, plan.gpuMiB) + plan.reserveMiB, gpu: 0, target: "unified" };
  return { ram: plan.ramMiB + plan.reserveMiB, gpu: plan.backend === "vulkan" ? plan.gpuMiB + plan.reserveMiB : 0, target: plan.backend === "vulkan" ? "gpu" : "ram" };
}

function pressureRatios(plan, sample) {
  const out = [];
  const ramTotal = number(sample?.ramMiB, null), ramFree = number(sample?.availableRamMiB, null);
  if (ramTotal > 0 && ramFree !== null && ramFree >= 0 && ramFree <= ramTotal) out.push({ kind: "ram", ratio: ramFree / ramTotal });
  if (plan.backend === "vulkan") {
    const gpu = deviceFor(sample, plan), total = number(gpu?.memoryMiB, null), free = number(gpu?.freeMiB, null);
    if (total > 0 && free !== null && free >= 0 && free <= total) out.push({ kind: "gpu", ratio: free / total });
  }
  return out;
}

function createResourcePlanCoordinator({ readSnapshot, now = () => Date.now(), policy: overrides = {}, onWait, onReady } = {}) {
  if (typeof readSnapshot !== "function") throw new TypeError("readSnapshot is required");
  const policy = { ...DEFAULTS, ...overrides };
  const reservations = new Map();
  const targetStates = new Map();
  let stopped = false;
  let nextId = 0;
  let reader = null;
  let foregroundWaiters = 0;

  function makePlan(input) { return freezePlan(input, now()); }

  function trustedResident(plan, evidence) {
    return evidence?.hostOwned === true && samePlan(plan, evidence.plan || evidence);
  }

  function sampleFit(plan, sample, ownId = null, residentEvidence = null, kind = "foreground") {
    if (plan.backend === "remote") return { ok: true, reason: "remote inference has no local memory requirement", sample };
    const current = now();
    if (!ageOK(sample, "ramCapturedAt", current, policy.maxRamAgeMs)) return { ok: false, reason: "fresh RAM evidence is unavailable", sample };
    const req = requirement(plan);
    const pressureKey = `${plan.backend}:${plan.device || "unified"}`;
    const ratios = pressureRatios(plan, sample);
    if (!ratios.length) return { ok: false, reason: "fresh selected-resource pressure evidence is unavailable", sample };
    if (kind !== "foreground") {
      const rawLevel = Math.min(...ratios.map((x) => x.ratio)) <= policy.criticalRatio ? "critical" : Math.min(...ratios.map((x) => x.ratio)) <= policy.constrainedRatio ? "constrained" : "normal";
      const prior = targetStates.get(pressureKey);
      let level = rawLevel;
      if ((prior?.level === "critical" || prior?.level === "constrained") && rawLevel === "normal") {
        const aboveRecovery = ratios.every((x) => x.ratio >= policy.recoverRatio);
        const since = aboveRecovery ? (prior.recoverySince || current) : null;
        if (!aboveRecovery || current - since < policy.recoveryDwellMs) level = "constrained";
        targetStates.set(pressureKey, { level, recoverySince: since });
      } else targetStates.set(pressureKey, { level: rawLevel, recoverySince: null });
      if (level !== "normal") return { ok: false, reason: "resource pressure has not completed its recovery dwell", sample };
    }
    const reserved = { ram: 0, gpu: 0 };
    for (const [id, entry] of reservations) {
      if (id === ownId || entry.resident) continue;
      reserved.ram += entry.ram;
      if (entry.device === plan.device) reserved.gpu += entry.gpu;
    }
    const ramFree = number(sample?.availableRamMiB, null);
    const resident = trustedResident(plan, residentEvidence);
    const requiredRam = (resident ? plan.reserveMiB : req.ram) + reserved.ram;
    if (ramFree === null || ramFree < requiredRam) return { ok: false, reason: resident ? "RAM headroom is below the resident inference reserve" : "RAM headroom is below the immutable model plan", sample };
    if (req.gpu > 0) {
      if (!ageOK(sample, "gpuCapturedAt", current, policy.maxGpuAgeMs)) return { ok: false, reason: "fresh GPU evidence is unavailable", sample };
      const gpu = deviceFor(sample, plan);
      const free = number(gpu?.freeMiB, null), total = number(gpu?.memoryMiB, null);
      const requiredGpu = (resident ? plan.reserveMiB : req.gpu) + reserved.gpu;
      if (free === null || total === null || free < 0 || total <= 0 || free > total || free < requiredGpu)
        return { ok: false, reason: resident ? "selected GPU headroom is below the resident inference reserve" : "selected GPU headroom is below the immutable model plan", sample };
    }
    if (req.target === "unified" && !ageOK(sample, "gpuCapturedAt", current, policy.maxGpuAgeMs))
      return { ok: false, reason: "fresh unified-memory GPU evidence is unavailable", sample };
    if (resident && plan.backend === "vulkan" && !ageOK(sample, "gpuCapturedAt", current, policy.maxGpuAgeMs))
      return { ok: false, reason: "fresh GPU evidence is unavailable for the resident model", sample };
    return resident
      ? { ok: true, reason: "fresh selected-resource evidence fits the resident inference reserve", sample, resident: true }
      : { ok: true, reason: "fresh selected-resource evidence fits the immutable plan", sample };
  }

  async function readBounded(signal) {
    if (reader) return reader.public;
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let timer;
    const underlying = Promise.resolve().then(() => readSnapshot({ signal: combined }));
    const entry = { controller, public: null };
    entry.public = Promise.race([underlying, new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error("resource plan snapshot timed out")); }, policy.readTimeoutMs);
    })]);
    reader = entry;
    underlying.finally(() => { if (reader === entry) reader = null; }).catch(() => {});
    try {
      return await entry.public;
    } finally {
      clearTimeout(timer);
    }
  }

  function wait(signal) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(done, Math.max(25, Math.min(5_000, Number(policy.waitIntervalMs) || 1_000)));
      function cleanup() { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
      function done() { cleanup(); resolve(); }
      function abort() { cleanup(); reject(Object.assign(new Error("Resource plan admission was cancelled."), { name: "AbortError" })); }
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted || stopped) abort();
    });
  }

  async function acquire(inputPlan, { kind = "background", signal, residentEvidence, tryOnce = false, onWait: requestOnWait } = {}) {
    const plan = freezePlan(inputPlan, number(inputPlan?.plannedAt, now()));
    const foreground = kind === "foreground";
    if (foreground) foregroundWaiters++;
    try {
      for (;;) {
        if (stopped || signal?.aborted) throw Object.assign(new Error("Resource plan admission was cancelled."), { name: "AbortError" });
        if (plan.backend === "remote") {
          const id = `resource-plan:${++nextId}`;
          return { id, plan, reason: "remote inference has no local memory requirement", commit() {}, async recheck() { return { ok: true, reason: "remote inference has no local memory requirement" }; }, release() {} };
        }
        if (!foreground && foregroundWaiters > 0) { await wait(signal); continue; }
        let sample;
        try { sample = await readBounded(signal); } catch (error) {
          if (tryOnce) throw new ResourceWaitError("Fresh resource evidence is unavailable.", { sample: null });
          if (foreground) throw error;
          sample = null;
        }
        const fit = sampleFit(plan, sample, null, residentEvidence, kind);
        if (fit.ok) {
          const id = `resource-plan:${++nextId}`;
          const req = requirement(plan);
          const entry = { plan, kind, resident: !!fit.resident, ram: fit.resident ? 0 : req.ram, gpu: fit.resident ? 0 : req.gpu, device: plan.device, committed: false };
          reservations.set(id, entry);
          try { onReady?.({ id, plan, reason: fit.reason }); } catch { /* observer failures are isolated */ }
          return {
            id,
            plan,
            reason: fit.reason,
            commit() { const current = reservations.get(id); if (current) current.committed = true; },
            async recheck() {
              const current = reservations.get(id);
              if (!current) return { ok: false, reason: "resource plan lease is no longer active" };
              let next;
              try { next = await readBounded(signal); } catch { return { ok: false, reason: "fresh resource evidence could not be read" }; }
              return sampleFit(plan, next, id, residentEvidence, kind);
            },
            release() { reservations.delete(id); },
          };
        }
        try { requestOnWait?.({ plan, kind, reason: fit.reason, sample }); } catch { /* observer failures are isolated */ }
        try { onWait?.({ plan, kind, reason: fit.reason, sample }); } catch { /* observer failures are isolated */ }
        if (tryOnce) throw new ResourceWaitError(fit.reason, { sample });
        if (foreground) throw new Error(fit.reason);
        await wait(signal);
      }
    } finally {
      if (foreground) foregroundWaiters--;
    }
  }

  function snapshot() {
    return { stopped, foregroundWaiters, reservations: [...reservations.entries()].map(([id, x]) => ({ id, modelKey: x.plan.modelKey, backend: x.plan.backend, device: x.plan.device, kind: x.kind, committed: x.committed })) };
  }
  function stop() { stopped = true; reader?.controller.abort(); reader = null; for (const id of [...reservations.keys()]) reservations.delete(id); }
  return {
    makePlan,
    plan: makePlan,
    acquire,
    release: (lease) => lease?.release?.(),
    recheck: (lease) => lease?.recheck ? lease.recheck() : Promise.resolve({ ok: false, reason: "resource plan lease is unavailable" }),
    snapshot,
    stop,
    evaluate: sampleFit,
  };
}

module.exports = { DEFAULTS, ResourceWaitError, freezePlan, samePlan, requirement, createResourcePlanCoordinator };
