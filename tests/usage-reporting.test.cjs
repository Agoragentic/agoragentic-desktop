"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUsageReporting } = require("../src/usage-reporting.cjs");

function harness(options = {}) {
  let state = { workspace: { keep: true }, ...(options.state || {}) };
  let clock = options.now || Date.parse("2026-12-02T12:00:00Z");
  const sent = [];
  const calls = [];
  const api = createUsageReporting({
    getState: () => state,
    updateState: fn => { const next = structuredClone(state); const result = fn(next); state = result || next; return state; },
    send: async (payload, signal) => { calls.push({ payload, signal }); if (options.send) return options.send(payload, signal); sent.push(payload); },
    now: () => clock,
    isActive: options.isActive || (() => true),
    isProduction: options.isProduction || (() => true),
    randomId: options.randomId || (() => `00000000-0000-4000-8000-${String(sent.length + calls.length + 1).padStart(12, "0")}`),
    version: "0.19.8", platform: "win32", arch: "x64",
    retryBaseMs: 100,
    timeoutMs: 1000,
  });
  return { api, sent, calls, get state() { return state; }, advance(ms) { clock += ms; }, setState(next) { state = next; } };
}

test("off by default has no id, network, or state loss", async () => {
  const h = harness();
  assert.deepEqual(await h.api.report(), { status: "suppressed", reason: "not-consented" });
  assert.equal(h.state.usageReporting, undefined);
  h.api.setConsent(true);
  assert.match(h.state.usageReporting.installationId, /^[0-9a-f-]{36}$/);
});

test("payload is a strict allowlist and daily send survives restart", async () => {
  const h = harness(); h.api.setConsent(true); assert.equal((await h.api.report()).status, "sent");
  assert.deepEqual(Object.keys(h.sent[0]).sort(), ["arch", "consentVersion", "day", "event", "installationId", "platform", "version"]);
  h.setState(structuredClone(h.state));
  assert.equal((await h.api.report()).status, "throttled");
  assert.equal(h.sent.length, 1);
});

test("dirty reporting state preserves unrelated fields without widening payload", async () => {
  const h = harness({ state: { workspace: { keep: true }, usageReporting: { consent: true, consentVersion: "2026-12-02", installationId: "00000000-0000-4000-8000-000000000001", legacy: "retain", custom: { ignored: true } } } });
  await h.api.report();
  assert.equal(h.state.workspace.keep, true);
  assert.equal(h.state.usageReporting.legacy, "retain");
  assert.deepEqual(Object.keys(h.sent[0]).sort(), ["arch", "consentVersion", "day", "event", "installationId", "platform", "version"]);
});

test("inactive and non-production observations are suppressed", async () => {
  const h = harness({ isActive: () => false }); h.api.setConsent(true); assert.equal((await h.api.report()).status, "suppressed");
  const d = harness({ isProduction: () => false }); d.api.setConsent(true); assert.equal((await d.api.report()).status, "suppressed");
});

test("failure persists bounded exponential backoff and retries later", async () => {
  let fail = true; const h = harness({ send: async () => { if (fail) throw Error("private error"); } });
  h.api.setConsent(true); assert.equal((await h.api.report()).status, "failed"); assert.equal(h.state.usageReporting.retryAt, Date.parse("2026-12-02T12:00:00Z") + 100);
  assert.equal((await h.api.report()).status, "backoff"); h.advance(100); fail = false; assert.equal((await h.api.report()).status, "sent");
});

test("opt-out aborts in-flight send, destroys id and blocks late completion", async () => {
  let release; const h = harness({ send: (_payload, signal) => new Promise((resolve, reject) => { release = resolve; signal.addEventListener("abort", () => reject(Error("aborted")), { once: true }); }) });
  h.api.setConsent(true); const pending = h.api.report(); h.api.setConsent(false); release?.();
  assert.equal((await pending).status, "cancelled"); assert.deepEqual(h.state.usageReporting, { consent: false });
});

test("re-enable gets a fresh consent-scoped id and never replays prior day", async () => {
  const h = harness(); h.api.setConsent(true); await h.api.report(); const first = h.state.usageReporting.installationId;
  h.api.setConsent(false); h.api.setConsent(true); const second = h.state.usageReporting.installationId;
  assert.notEqual(first, second); assert.equal(h.sent.length, 1); await h.api.report(); assert.equal(h.sent.length, 2);
  assert.notEqual(h.sent[0].installationId, h.sent[1].installationId);
});

test("snapshot previews without generating an id and reports suppression reason", () => {
  const h = harness(); const before = h.state.usageReporting;
  assert.equal(before, undefined); assert.equal(h.api.snapshot().enabled, false);
  assert.equal(h.api.snapshot().preview.installationId, "<consent-required>");
  assert.equal(h.state.usageReporting, undefined);
});

test("overlapping reports are busy and do not abort the older request", async () => {
  let release; const h = harness({ send: () => new Promise(resolve => { release = resolve; }) });
  h.api.setConsent(true); const first = h.api.report(); assert.deepEqual(await h.api.report(), { status: "busy" });
  release(); assert.equal((await first).status, "sent"); assert.equal(h.sent.length, 0);
});

test("signal-ignoring timeout settles and persists backoff", async () => {
  const h = harness({ send: () => new Promise(() => {}) }); h.api.setConsent(true);
  const result = await h.api.report(); assert.equal(result.status, "failed-timeout"); assert.ok(h.state.usageReporting.retryAt > 0);
});

test("opt-out during signal-ignoring request is safe and late completion cannot commit", async () => {
  let release; const h = harness({ send: () => new Promise(resolve => { release = resolve; }) });
  h.api.setConsent(true); const pending = h.api.report(); h.api.setConsent(false); release();
  assert.equal((await pending).status, "cancelled"); assert.deepEqual(h.state.usageReporting, { consent: false });
});

test("malformed persisted identity and consent version cannot send", async () => {
  const h = harness({ state: { usageReporting: { consent: true, consentVersion: "old", installationId: "not-an-id" } } });
  assert.equal((await h.api.report()).status, "suppressed"); assert.equal(h.sent.length, 0);
  h.api.setConsent(true); assert.equal((await h.api.report()).status, "sent");
});

test("a recreated instance honors persisted daily throttle", async () => {
  const first = harness(); first.api.setConsent(true); await first.api.report();
  const persisted = structuredClone(first.state);
  const second = harness({ state: persisted });
  assert.equal((await second.api.report()).status, "throttled");
  assert.equal(second.sent.length, 0);
});

test("production fetch uses the fixed endpoint and privacy-safe options", async () => {
  let state = { usageReporting: { consent: true, consentVersion: "2026-12-02", installationId: "00000000-0000-4000-8000-000000000009" } };
  let request;
  const api = createUsageReporting({
    getState: () => state,
    updateState: fn => { const next = structuredClone(state); state = fn(next) || next; },
    fetchImpl: async (url, options) => { request = { url, options }; return { ok: true }; },
    isProduction: () => true, version: "0.19.8", platform: "darwin", arch: "arm64",
    now: () => Date.parse("2026-12-02T12:00:00Z"),
  });
  assert.equal((await api.report()).status, "sent");
  assert.equal(request.url, "https://agoragentic.com/api/v1/desktop-analytics/activity");
  assert.equal(request.options.credentials, "omit"); assert.equal(request.options.redirect, "error"); assert.equal(request.options.referrerPolicy, "no-referrer");
  assert.deepEqual(Object.keys(JSON.parse(request.options.body)).sort(), ["arch", "consentVersion", "day", "event", "installationId", "platform", "version"]);
});

test("primitive persisted state is replaced safely and dispose blocks reporting", async () => {
  const h = harness({ state: { workspace: { keep: true }, usageReporting: "corrupt" } });
  h.api.setConsent(true); assert.equal(typeof h.state.usageReporting, "object"); assert.equal(h.state.workspace.keep, true);
  h.api.dispose(); assert.equal((await h.api.report()).status, "disposed"); assert.equal(typeof h.api.start(), "function");
});

test("stale consent version rotates identity and clears the daily marker", () => {
  const h = harness({ state: { usageReporting: { consent: true, consentVersion: "old", installationId: "00000000-0000-4000-8000-000000000010", lastSentDay: "2026-12-02" } } });
  const before = h.state.usageReporting.installationId; h.api.setConsent(true);
  assert.notEqual(h.state.usageReporting.installationId, before); assert.equal(h.state.usageReporting.lastSentDay, undefined);
});

test("late completion after opting out and back in cannot mark the new identity as sent", async () => {
  let release;
  const h = harness({ send: () => new Promise(resolve => { release = resolve; }) });
  h.api.setConsent(true);
  const oldId = h.state.usageReporting.installationId;
  const pending = h.api.report();
  h.api.setConsent(false);
  h.api.setConsent(true);
  const newId = h.state.usageReporting.installationId;
  assert.notEqual(newId, oldId);
  release();
  assert.equal((await pending).status, "cancelled");
  assert.equal(h.state.usageReporting.installationId, newId);
  assert.equal(h.state.usageReporting.lastSentDay, undefined);
  assert.equal(h.state.usageReporting.retryAt, undefined);
});
