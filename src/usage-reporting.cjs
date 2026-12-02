"use strict";

const crypto = require("node:crypto");

const CONSENT_VERSION = "2026-12-02";
const DEFAULT_ENDPOINT = "https://agoragentic.com/api/v1/desktop-analytics/activity";
const SCHEMA = "agoragentic.desktop-usage.v1";
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLATFORMS = new Set(["win32", "darwin"]);
const ARCHES = new Set(["x64", "arm64"]);

const dayOf = value => new Date(value).toISOString().slice(0, 10);
const validId = value => typeof value === "string" && UUID.test(value);

function createUsageReporting({
  getState,
  updateState,
  send,
  fetchImpl = globalThis.fetch,
  endpoint = DEFAULT_ENDPOINT,
  now = () => Date.now(),
  isActive = () => true,
  isProduction = () => false,
  randomId = () => crypto.randomUUID(),
  version,
  platform = process.platform,
  arch = process.arch,
  retryBaseMs = 60 * 1000,
  timeoutMs = 10 * 1000,
} = {}) {
  if (typeof getState !== "function" || typeof updateState !== "function") throw Error("Usage reporting needs state accessors.");
  if (!/^\d+\.\d+\.\d+$/.test(String(version || ""))) throw Error("Invalid usage version.");
  if (!PLATFORMS.has(platform) || !ARCHES.has(arch)) throw Error("Unsupported usage platform.");
  if (!Number.isInteger(retryBaseMs) || retryBaseMs < 1 || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw Error("Invalid usage timing.");

  let controller = null;
  let generation = 0;
  let activeRequest = null;
  let timer = null;
  let disposed = false;

  const state = () => {
    const value = getState().usageReporting;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  };
  const set = mutator => updateState(next => {
    if (!next.usageReporting || typeof next.usageReporting !== "object" || Array.isArray(next.usageReporting)) next.usageReporting = {};
    return mutator(next.usageReporting, next);
  });
  const enabled = () => {
    const current = state();
    return current.consent === true && current.consentVersion === CONSENT_VERSION && validId(current.installationId);
  };
  const suppressionReason = () => {
    if (!isProduction()) return "non-production";
    if (!enabled()) return "not-consented";
    if (!isActive()) return "inactive";
    return null;
  };
  const preview = () => ({
    consentVersion: CONSENT_VERSION,
    installationId: enabled() ? state().installationId : "<consent-required>",
    day: dayOf(Number(now())), version: String(version), platform, arch, event: "active_day",
  });
  const snapshot = () => {
    const current = state();
    const reason = suppressionReason();
    return {
      enabled: enabled(), decisionMade: typeof current.consent === "boolean",
      lastSentDay: typeof current.lastSentDay === "string" ? current.lastSentDay : null,
      preview: preview(), suppressed: Boolean(reason), suppressionReason: reason,
    };
  };
  async function transmit(payload, signal) {
    if (typeof send === "function") return send(payload, signal);
    if (typeof fetchImpl !== "function") throw Error("Usage reporting transport is unavailable.");
    const response = await fetchImpl(endpoint, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
      credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal,
    });
    if (!response?.ok) throw Error("Usage reporting request failed.");
  }
  function payloadFor(day, installationId) {
    if (!validId(installationId) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error("Invalid usage identity.");
    return Object.freeze({ consentVersion: CONSENT_VERSION, installationId, day, version: String(version), platform, arch, event: "active_day" });
  }
  async function report() {
    if (disposed) return { status: "disposed" };
    if (activeRequest) return { status: "busy" };
    const reason = suppressionReason();
    if (reason) return { status: "suppressed", reason };
    const at = Number(now());
    if (!Number.isFinite(at)) throw Error("Invalid usage clock.");
    const day = dayOf(at), current = state();
    if (current.lastSentDay === day) return { status: "throttled", day };
    if (current.pendingDay === day && Number(current.retryAt || 0) > at) return { status: "backoff", day, retryAt: current.retryAt };
    const token = ++generation;
    const localController = new AbortController();
    controller = localController;
    const installationId = current.installationId;
    set(currentState => { currentState.pendingDay = day; currentState.retryAt = 0; currentState.attempt = Number(currentState.attempt || 0) + 1; });
    let timedOut = false;
    let timeoutHandle;
    const run = (async () => {
      try {
        await Promise.race([
          transmit(payloadFor(day, installationId), localController.signal),
          new Promise((_, reject) => { timeoutHandle = setTimeout(() => { timedOut = true; localController.abort(); reject(Error("Usage reporting timed out.")); }, timeoutMs); }),
        ]);
        if (token !== generation || !enabled()) return { status: "cancelled", day };
        set(currentState => { currentState.lastSentDay = day; delete currentState.pendingDay; delete currentState.retryAt; delete currentState.attempt; });
        return { status: "sent", day };
      } catch {
        if (token !== generation || !enabled()) return { status: "cancelled", day };
        const attempt = Number(state().attempt || 1);
        set(currentState => { currentState.retryAt = at + Math.min(DAY_MS, retryBaseMs * (2 ** Math.min(attempt - 1, 10))); });
        return { status: timedOut ? "failed-timeout" : "failed", day };
      } finally {
        clearTimeout(timeoutHandle);
        if (token === generation) controller = null;
      }
    })();
    let wrapped;
    wrapped = run.finally(() => { if (activeRequest === wrapped) activeRequest = null; });
    activeRequest = wrapped;
    return activeRequest;
  }
  function setConsent(value) {
    if (typeof value !== "boolean") throw Error("Usage consent must be boolean.");
    if (!value) {
      generation++; controller?.abort(); controller = null;
      set(currentState => { currentState.consent = false; delete currentState.consentVersion; delete currentState.installationId; delete currentState.lastSentDay; delete currentState.pendingDay; delete currentState.retryAt; delete currentState.attempt; });
      return snapshot();
    }
    set(currentState => {
      const rotate = currentState.consentVersion !== CONSENT_VERSION || !validId(currentState.installationId);
      currentState.consent = true; currentState.consentVersion = CONSENT_VERSION;
      if (rotate) { delete currentState.lastSentDay; delete currentState.pendingDay; delete currentState.retryAt; delete currentState.attempt; currentState.installationId = String(randomId()); }
      if (!validId(currentState.installationId)) throw Error("Usage identity generator returned an invalid ID.");
    });
    return snapshot();
  }
  function start(intervalMs = 60000) {
    if (disposed) return () => {};
    if (!Number.isInteger(intervalMs) || intervalMs < 1) throw Error("Invalid usage reporting interval.");
    stop(); timer = setInterval(() => { void report().catch(() => {}); }, intervalMs); timer.unref?.(); return () => stop();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  function dispose() { disposed = true; stop(); generation++; controller?.abort(); controller = null; }
  return Object.freeze({ report, setConsent, snapshot, start, stop, dispose, payloadFor, endpoint: String(endpoint), schema: SCHEMA });
}

module.exports = { createUsageReporting, CONSENT_VERSION, DEFAULT_ENDPOINT, SCHEMA };
