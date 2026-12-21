"use strict";

function canRetry(error) {
  return error?.name !== "AbortError" && error?.name !== "ResourceWaitError" &&
    !["ABORT_ERR", "RESOURCE_WAIT", "DESKTOP_RESOURCE_RESTART"].includes(error?.code);
}

// Work-model settings can specify a provider for the primary job. Picking a
// backup for hosted jobs must never opt a local task into an external service.
function createWorkRunner({ getState, runnerFor, shutdownSignal, providers, record }) {
  return async function runnerForKind(kind, signal) {
    const work = getState().workModels || {};
    const choice = work[kind] || null;
    const admission = ["background", "subagents", "selfStarted", "schedules"].includes(kind)
      ? "background" : "foreground";
    const lifetime = AbortSignal.any([signal, shutdownSignal].filter(Boolean));
    lifetime.throwIfAborted();
    const primary = await runnerFor(lifetime, choice, admission);
    lifetime.throwIfAborted();
    const hosted = choice && (choice.provider === "subscription" || Object.hasOwn(providers, choice.provider));
    const backup = work.backup;
    const eligible = backup && (hosted || ["starter", "library"].includes(backup.provider));
    let selected = primary;
    return {
      ...primary,
      get model() { return selected.model; },
      get lastResourceFallback() { return selected.lastResourceFallback; },
      async complete(messages, currentSignal) {
        const active = currentSignal ? AbortSignal.any([lifetime, currentSignal]) : lifetime;
        active.throwIfAborted();
        selected = primary;
        try {
          const answer = await primary.complete(messages, active);
          active.throwIfAborted();
          return answer;
        } catch (error) {
          if (active.aborted || !eligible || !canRetry(error)) throw error;
          const alternate = await runnerFor(active, backup, admission);
          active.throwIfAborted();
          record({ type: "fallback", kind, from: primary.model || "", to: alternate.model || "",
            reason: String(error?.message || error).slice(0, 200) });
          active.throwIfAborted();
          selected = alternate;
          const answer = await alternate.complete(messages, active);
          active.throwIfAborted();
          return answer;
        }
      },
    };
  };
}

module.exports = { createWorkRunner };
