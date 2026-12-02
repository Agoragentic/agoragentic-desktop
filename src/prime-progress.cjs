"use strict";

const STATES = new Set(["requested", "completed", "failed", "unknown"]);

const monotonicNow = () => globalThis.performance?.now?.() ?? Date.now();
function createPrimeProgress({ maxReceipts = 64, idleTimeoutMs = 300000, now = monotonicNow } = {}) {
  if (!Number.isInteger(maxReceipts) || maxReceipts < 1 || maxReceipts > 256) throw Error("Invalid Prime progress receipt limit.");
  if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs < 1 || idleTimeoutMs > 3600000) throw Error("Invalid Prime progress idle timeout.");
  if (typeof now !== "function") throw Error("Prime progress clock must be callable.");
  const receipts = new Map();
  let status = "active", lastProgressAt = now();
  const valid = (value, label) => {
    if (typeof value !== "string" || !value.trim() || value.length > 256) throw Error(`${label} must be a non-empty string of at most 256 characters.`);
    return value;
  };
  const touch = () => { lastProgressAt = now(); if (!Number.isFinite(lastProgressAt)) throw Error("Prime progress clock returned an invalid time."); return lastProgressAt; };
  function begin({ id, name, identity }) {
    if (status !== "active") throw Error("Prime progress watchdog expired.");
    id = valid(id, "Prime receipt id"); name = valid(name, "Prime tool name"); identity = valid(identity, "Prime receipt identity");
    const previous = receipts.get(id);
    if (previous) { if (previous.name !== name || previous.identity !== identity) throw Error("A Prime receipt id was reused for a different request."); return { ...previous }; }
    if (receipts.size >= maxReceipts) throw Error("Prime progress receipt limit reached.");
    const row = { id, name, identity, state: "requested", startedAt: touch() }; receipts.set(id, row); return { ...row };
  }
  function finish(id, state, detail = {}) {
    id = valid(id, "Prime receipt id"); if (!STATES.has(state) || state === "requested") throw Error("Invalid Prime receipt state.");
    const row = receipts.get(id); if (!row) throw Error("Prime receipt is not known.");
    if (row.state !== "requested") { if (row.state !== state) throw Error("Prime receipt state cannot be changed."); return { ...row }; }
    if (detail.resultDigest !== undefined && !/^[a-f0-9]{64}$/.test(detail.resultDigest)) throw Error("Invalid Prime result digest.");
    row.state = state; row.finishedAt = touch();
    if (detail.reason !== undefined) row.reason = String(detail.reason).slice(0, 240);
    if (detail.resultDigest !== undefined) row.resultDigest = detail.resultDigest;
    return { ...row };
  }
  function abort(reason = "Prime run stopped") {
    if (status === "active") status = "aborted";
    for (const row of receipts.values()) if (row.state === "requested") {
      row.state = "unknown"; row.finishedAt = touch(); row.reason = String(reason).slice(0, 240);
    }
  }
  return {
    begin,
    complete: (id, detail) => finish(id, "completed", detail),
    fail: (id, detail) => finish(id, "failed", detail),
    unknown: (id, detail) => finish(id, "unknown", detail),
    abort,
    settle() { if (status === "active") status = "completed"; },
    get: id => { const row = receipts.get(id); return row ? { ...row } : null; },
    checkIdle(at = now()) {
      if (!Number.isFinite(at)) throw Error("Prime progress clock returned an invalid time.");
      if (status === "active" && at - lastProgressAt > idleTimeoutMs) { status = "timed_out"; return true; }
      return false;
    },
    snapshot: () => ({ status, lastProgressAt, receipts: [...receipts.values()].map(row => ({ ...row })) }),
  };
}

module.exports = { createPrimeProgress };
