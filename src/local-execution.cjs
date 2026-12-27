"use strict";
const { ResourceWaitError } = require("./resource-plan.cjs");

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

function hasImages(messages) {
  return (Array.isArray(messages) ? messages : []).some((message) =>
    Array.isArray(message?.content) && message.content.some((part) => part?.type === "image"),
  );
}

function imagesToOpenAI(messages) {
  return (Array.isArray(messages) ? messages : []).map((message) => {
    if (!Array.isArray(message?.content)) return { ...message };
    const content = message.content.map((part) => {
      if (part?.type !== "image") return { ...part };
      if (!IMAGE_TYPES.has(part.mimeType) || typeof part.data !== "string" || !part.data) throw Error("Unsupported image content.");
      return { type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } };
    });
    return { ...message, content };
  });
}

function combinedSignal(signal, shutdownSignal) {
  if (signal && shutdownSignal) return AbortSignal.any([signal, shutdownSignal]);
  return signal || shutdownSignal;
}

function cancelled() {
  return Object.assign(new Error("Local execution was cancelled."), { name: "AbortError" });
}

function isResourceError(error) {
  return error?.code === "RESOURCE_WAIT" || error?.name === "ResourceWaitError";
}

function createLocalExecution({ engine, library, inference, coordinator, readSnapshot, shutdownSignal, onActive, onState, gameMode = () => false, now = () => Date.now(), platform = process.platform } = {}) {
  if (!engine || typeof engine.connect !== "function") throw new TypeError("engine is required");
  if (!coordinator || typeof coordinator.acquire !== "function") throw new TypeError("coordinator is required");
  if (!readSnapshot || typeof readSnapshot !== "function") throw new TypeError("readSnapshot is required");
  let active = null;
  const waiters = [];
  let stopped = false;

  const state = (value) => { try { onState?.(value); } catch { /* observers cannot affect execution */ } };
  const activeChange = (value) => { try { onActive?.(value); } catch { /* observers cannot affect execution */ } };
  const waitRetry = (signal) => new Promise((resolve, reject) => {
    const timer = setTimeout(done, 1000);
    function done() { cleanup(); resolve(); }
    function abort() { cleanup(); reject(cancelled()); }
    function cleanup() { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted || stopped) abort();
  });

  function pump() {
    if (active || !waiters.length) return;
    const index = waiters.findIndex((item) => item.kind === "foreground");
    const item = waiters.splice(index < 0 ? 0 : index, 1)[0];
    item.signal?.removeEventListener("abort", item.abort);
    if (item.signal?.aborted || stopped) { item.reject(cancelled()); pump(); return; }
    active = item;
    item.resolve((connected = false) => {
      if (active !== item) return;
      active = null;
      if (connected) activeChange(-1);
      state({ status: "released", kind: item.kind, at: now() });
      pump();
    });
  }
  function acquireEngine(kind, signal) {
    return new Promise((resolve, reject) => {
      const item = { kind, signal, resolve, reject };
      const abort = () => {
        const index = waiters.indexOf(item);
        if (index >= 0) { waiters.splice(index, 1); reject(cancelled()); }
      };
      item.abort = abort;
      signal?.addEventListener("abort", abort, { once: true });
      waiters.push(item); pump();
    });
  }

  async function planFor(settings, vision) {
    const provider = settings?.provider || "starter";
    if (provider === "starter") {
      return { modelPath: null, modelId: "agoragentic-starter", backend: "cpu", device: null, ramMiB: 1200, gpuMiB: 0, reserveMiB: 1024, vision: false, modelKey: "starter" };
    }
    if (provider !== "library" || !library?.plan) throw Error("Local execution requires the starter or model library provider.");
    const planned = await library.plan({ id: settings.model, preferCpu: settings.preferCpu === true, vision: vision === true, resourcePlanning: true });
    const sizeMiB = Number(planned.sizeMiB);
    if (!Number.isFinite(sizeMiB) || sizeMiB <= 0) throw Error("Model planning returned an invalid size.");
    const gpu = planned.backend === "vulkan" || planned.backend === "metal";
    return {
      ...planned,
      modelKey: String(planned.modelId || settings.model),
      ramMiB: gpu ? 1300 : sizeMiB + 1400,
      gpuMiB: gpu ? sizeMiB + 1600 : 0,
      reserveMiB: 1024,
      vision: vision === true || planned.vision === true,
      platform,
    };
  }

  function residentEvidence(plan) {
    const live = engine.current?.();
    if (!live || live.model !== plan.modelId || live.backend !== plan.backend || (live.device || null) !== (plan.device || null) || Boolean(live.vision) !== Boolean(plan.vision)) return undefined;
    if (!!live.gameMode !== !!plan.gameMode) return undefined;
    return { hostOwned: true, plan };
  }

  async function begin(settings = {}, options = {}) {
    const kind = options.kind === "background" ? "background" : "foreground";
    const signal = combinedSignal(options.signal, shutdownSignal);
    if (stopped || signal?.aborted) throw cancelled();
    if (options.vision === true && (settings.provider || "starter") === "starter") throw Error("Vision requires a vision-capable library model.");
    let candidate = settings;
    let conserving, engineFallback;
    let resourceFallback = null;
    const useResourceFallback = (error) => {
      if (options.vision !== true && settings.resourceFallback === false) return false;
      if (candidate.provider !== "library" || settings.resourceFallback === false) return false;
      const reason = String(error?.message || "resource pressure").slice(0, 200);
      if (candidate.preferCpu !== true) {
        candidate = { ...candidate, preferCpu: true };
        resourceFallback = { model: "cpu", reason };
        state({ status: "fallback", kind, resourceFallback, at: now() });
        return true;
      }
      if (options.vision === true) return false;
      candidate = { provider: "starter" };
      resourceFallback = { model: "starter", reason };
      state({ status: "fallback", kind, resourceFallback, at: now() });
      return true;
    };
    for (;;) {
      if (conserving !== gameMode()) {
        conserving = gameMode();
        candidate = conserving && settings.provider === "library" ? { ...settings, preferCpu: true } : settings;
        resourceFallback = candidate !== settings && !settings.preferCpu
          ? { model: "cpu", reason: "Game Mode reserved the GPU for other apps. This turn ran locally on the CPU." }
          : null;
      }
      state({ status: "planning", kind, at: now() });
      let plan;
      try { plan = await planFor(candidate, options.vision === true); }
      catch (error) {
        if (kind === "foreground" && isResourceError(error) && useResourceFallback(error)) continue;
        throw error;
      }
      if (signal?.aborted || stopped) throw cancelled();
      if (conserving) {
        // Keep vision and explicit model choices intact. Avoid loading large
        // text weights into RAM when a smaller local fallback is permitted.
        if (plan.sizeMiB > 3072 && settings.resourceFallback !== false && !plan.vision && candidate.provider === "library") {
          candidate = { provider: "starter" };
          resourceFallback = { model: "starter", reason: "Game Mode used the smaller local model to leave memory for other apps." };
          continue;
        }
        plan = { ...plan, gameMode: true };
      }
      let lease, releaseEngine;
      let waitObserved = false;
      const onWait = (details) => { waitObserved = true; options.onWait?.(details); };
      try {
        if (active || waiters.length) {
          const reason = "local inference engine is busy";
          onWait({ kind, reason });
          if (options.deferIfWaiting) throw new ResourceWaitError(reason);
        }
        releaseEngine = await acquireEngine(kind, signal);
        state({ status: "waiting", kind, at: now() });
        // Select only inside the existing Work slot, after foreground priority
        // and model verification. Talk and external servers keep their own lanes.
        if (inference) plan = await inference.prepare(plan, {
          kind, signal, preferCpu: candidate.preferCpu, benchmark: options.benchmark, engineFallback,
        });
        const resident = plan.magnitude ? inference.resident(plan) : residentEvidence(plan);
        lease = await coordinator.acquire(coordinator.plan ? coordinator.plan(plan) : plan, {
          kind, signal, residentEvidence: resident, tryOnce: true,
          onWait,
        });
        const check = await coordinator.recheck?.(lease);
        if (check && check.ok === false) throw new ResourceWaitError(check.reason || "Resource evidence changed before local model load.");
        if (signal?.aborted || stopped) throw cancelled();
        // A turn may have queued behind a running reply while GPU demand changed.
        if (conserving !== gameMode()) {
          lease.release();
          releaseEngine();
          continue;
        }
        if (options.benchmark) options.onBenchmarkStart?.();
        let config;
        if (plan.magnitude) {
          try {
            config = await inference.connect(plan, signal);
            if (conserving !== gameMode() || !inference.allowed()) throw Error("Resource conditions changed.");
          } catch (failure) {
            await inference.unload();
            if (signal?.aborted || stopped) throw cancelled();
            if (options.benchmark) throw failure;
            // No prompt has been sent. Re-plan once on the same local model.
            engineFallback = "Magnitude could not start safely. Using the built-in engine.";
            lease.release(); releaseEngine();
            continue;
          }
        } else config = await engine.connect(plan);
        if (signal?.aborted || stopped) throw cancelled();
        lease.commit?.();
        // Persist leaving the resumable wait before any inference can start.
        await options.onReady?.({ config, plan, resourceFallback });
        if (signal?.aborted || stopped) throw cancelled();
        if (!options.benchmark) inference?.record(plan);
        activeChange(1);
        state({ status: "ready", kind, model: config?.model || plan.modelId, at: now() });
        let released = false;
        return { config, plan, resourceFallback, release: () => { if (released) return; released = true; lease.release?.(); releaseEngine(true); } };
      } catch (error) {
        releaseEngine?.();
        lease?.release?.();
        if (plan.magnitude && !options.benchmark && isResourceError(error)) {
          engineFallback = "The Magnitude memory reservation did not fit.";
          continue;
        }
        if (kind === "foreground" && isResourceError(error) && useResourceFallback(error)) continue;
        if (kind === "background" && isResourceError(error)) {
          const reason = String(error.message).slice(0, 200);
          if (!waitObserved) onWait({ kind, reason });
          state({ status: "waiting", kind, reason, at: now() });
          if (options.deferIfWaiting) throw error;
          await waitRetry(signal);
          continue;
        }
        throw error;
      }
    }
  }

  function stop() {
    stopped = true;
    for (const item of waiters.splice(0)) { item.signal?.removeEventListener("abort", item.abort); item.reject(cancelled()); }
  }
  return { begin, stop, hasImages, imagesToOpenAI, snapshot: () => ({ stopped, active: Boolean(active), queued: waiters.length }) };
}

module.exports = { createLocalExecution, hasImages, imagesToOpenAI, isResourceError };
