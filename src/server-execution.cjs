"use strict";

const { ResourceWaitError } = require("./resource-plan.cjs");

function cancelled() {
  return Object.assign(new Error("Local server execution was cancelled."), { name: "AbortError" });
}

function createServerExecution({ acquireResourceLease, normalizeEndpoint, gameMode = () => false, shutdownSignal = null, now = () => Date.now() } = {}) {
  if (typeof acquireResourceLease !== "function") throw new TypeError("acquireResourceLease is required");
  if (typeof normalizeEndpoint !== "function") throw new TypeError("normalizeEndpoint is required");
  let foreground = 0, background = 0;
  function wait(signal, intervalMs = 250) {
    return new Promise((resolve, reject) => {
      let timer;
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
      const abort = () => { cleanup(); reject(cancelled()); };
      timer = setTimeout(() => { cleanup(); resolve(); }, Math.max(25, Math.min(2000, Number(intervalMs) || 250)));
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
  async function begin(settings = {}, options = {}) {
    if (settings.provider !== "server") throw new TypeError("Local server execution requires the server provider.");
    const endpoint = normalizeEndpoint(settings.endpoint);
    const model = String(settings.model || "").trim();
    if (!model || model.length > 512) throw Error("Choose a tested local server model.");
    const kind = options.kind === "background" ? "background" : "foreground";
    const signal = options.signal && shutdownSignal ? AbortSignal.any([options.signal, shutdownSignal]) : options.signal || shutdownSignal;
    const deferIfWaiting = options.deferIfWaiting === true;
    const config = { endpoint, model };
    function reportWait(reason, code) {
      try {
        const result = options.onWait?.({ kind, reason, ...(code && { code }), gameMode: Boolean(gameMode()) });
        Promise.resolve(result).catch(() => {});
      } catch { /* A status observer must not replace the original admission outcome. */ }
    }
    for (;;) {
      if (signal?.aborted) throw cancelled();
      const backgroundLimit = Boolean(gameMode()) ? 1 : 2;
      const activeBlock = kind === "background" && (foreground > 0 || background >= backgroundLimit);
      if (activeBlock) {
        const reason = foreground > 0 ? "foreground work has priority over background server work." : "another background server request is active.";
        reportWait(reason, foreground > 0 ? "foreground-priority" : "server-busy");
        if (deferIfWaiting) throw new ResourceWaitError(reason);
        await wait(signal);
        continue;
      }
      let release, counted = false;
      try {
        release = await acquireResourceLease("work", kind, signal, "server", { deferIfWaiting });
        if (signal?.aborted) throw cancelled();
        const refreshedBackgroundLimit = Boolean(gameMode()) ? 1 : 2;
        if (kind === "background" && (foreground > 0 || background >= refreshedBackgroundLimit)) {
          release?.(); release = null; continue;
        }
        if (kind === "background") background++; else foreground++;
        counted = true;
        await options.onReady?.({ config, gameMode: Boolean(gameMode()) });
        if (signal?.aborted) throw cancelled();
        let released = false;
        return { config, release: () => {
          if (released) return;
          released = true;
          if (counted) { if (kind === "background") background--; else foreground--; counted = false; }
          release?.();
        } };
      } catch (error) {
        if (counted) { if (kind === "background") background--; else foreground--; counted = false; }
        release?.();
        if (error?.code === "RESOURCE_WAIT") reportWait(error.message);
        throw error;
      }
    }
  }
  return { begin, snapshot: () => ({ foreground, background, at: now() }) };
}

module.exports = { createServerExecution };
