"use strict";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const POOL_RE = /^[0-9a-f]{32}$/;
// The owner registry can contain 128 roots. Keep the same total tracking
// limit across saved records and the fallback for failed profile writes.
const MAX_ROWS = 128;
const MAX_IDS = 512;

function cleanIdentity(value) {
  let parsed = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value); } catch { throw Error("Family revoke identity is invalid."); }
  }
  if (!Array.isArray(parsed) || parsed.length !== 5 || Array.from(parsed).some(item => item !== null && typeof item !== "string")) throw Error("Family revoke identity is invalid.");
  const [authority, transport, workerPool, writerEpoch, ownerId] = parsed;
  if (!["sqlite", "postgresql"].includes(authority) || (transport !== null && !["mtls", "http"].includes(transport)) ||
      (workerPool !== null && !POOL_RE.test(workerPool)) || (writerEpoch !== null && !UUID_RE.test(writerEpoch)) ||
      (ownerId !== null && !/^[A-Za-z0-9._-]{1,128}$/.test(ownerId))) throw Error("Family revoke identity is invalid.");
  return JSON.stringify(parsed);
}

function cleanIds(value, target) {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_IDS || Array.from(value).some(id => typeof id !== "string" || !UUID_RE.test(id))) throw Error("Family revoke descendant IDs are invalid.");
  const unique = [...new Set(value)];
  if (unique.length !== value.length || !unique.includes(target)) throw Error("Family revoke descendant IDs are invalid.");
  return unique;
}

function base(input) {
  if (!input || typeof input.rootId !== "string" || typeof input.target !== "string" || !UUID_RE.test(input.rootId) || !UUID_RE.test(input.target)) throw Error("Family revoke identity is invalid.");
  const identity = cleanIdentity(input.identity), knownIds = cleanIds(input.knownIds, input.target);
  return { key: `${identity}|${input.rootId}|${input.target}`, rootId: input.rootId, target: input.target, identity, knownIds };
}

function rows(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ROWS) throw Error("Saved family revoke state is invalid.");
  const seen = new Set();
  return Array.from(value, item => {
    if (!item || typeof item !== "object" || Object.keys(item).some(key => !["key", "rootId", "target", "identity", "knownIds"].includes(key))) throw Error("Saved family revoke state is invalid.");
    const normalized = base(item);
    if (item.key !== normalized.key) throw Error("Saved family revoke key is invalid.");
    if (seen.has(normalized.key)) throw Error("Saved family revoke keys are duplicated.");
    seen.add(normalized.key);
    return normalized;
  });
}

function identityOf(value) {
  if (Array.isArray(value) || typeof value === "string") return cleanIdentity(value);
  return cleanIdentity([value?.authority || "sqlite", value?.transport || null, value?.workerPool || null, value?.writerEpoch || null, value?.ownerId || null]);
}
function branchIds(data, target) {
  if (!Array.isArray(data?.agents)) return null;
  const ids = Array.from(data.agents, agent => agent?.id);
  if (ids.some(id => typeof id !== "string" || !UUID_RE.test(id)) || new Set(ids).size !== ids.length) return null;
  const byId = new Map(data.agents.map(agent => [agent.id, agent]));
  if (!byId.has(target)) return null;
  return data.agents.filter(agent => {
    let current = agent.id, seen = new Set();
    while (current && !seen.has(current)) {
      if (current === target) return true;
      seen.add(current);
      current = byId.get(current)?.parent || null;
    }
    return false;
  }).map(agent => agent.id);
}

function exactRevocation(data, pending) {
  if (!data || data.rootId !== pending.rootId) return false;
  try { if (identityOf(data) !== pending.identity) return false; } catch { return false; }
  const actual = branchIds(data, pending.target);
  if (!actual || !pending.knownIds.every(id => actual.includes(id))) return false;
  return data.agents.filter(agent => actual.includes(agent.id)).every(agent => {
    return agent.state === "revoked" && agent.deploymentState === "stopped" && agent.workerId === null && agent.remaining === 0;
  });
}

function merge(map, item) {
  const prior = map.get(item.key);
  if (!prior && map.size >= MAX_ROWS) return false;
  const knownIds = [...new Set([...(prior?.knownIds || []), ...item.knownIds])];
  if (knownIds.length > MAX_IDS) return false;
  map.set(item.key, { ...item, knownIds });
  return true;
}

function createFamilyRevokeStorage({ store }) {
  const memory = new Map();
  let warning = null;
  let trackingLimited = false;
  const full = "Family revoke tracking is full. Further targets may be missing. Verify all owner receipts and restart Desktop before normal controls.";
  const capacity = "All 128 revoke records are in use. Record additional emergency stops separately and check owner receipts for missing targets.";
  function combined(saved) {
    const map = new Map(saved.map(item => [item.key, item]));
    for (const item of memory.values()) if (!merge(map, item)) trackingLimited = true;
    return map;
  }
  function snapshot() {
    try {
      const saved = rows(store.getState(state => state.agentFamilyUnresolved));
      const pending = combined(saved);
      return { rows: [...pending.values()], warning: trackingLimited ? full : warning || (pending.size === MAX_ROWS ? capacity : null), trackingLimited };
    } catch {
      return { rows: [...memory.values()], trackingLimited, warning: trackingLimited ? full : "Saved family revoke state could not be read. New warnings are memory-only until the profile is repaired." };
    }
  }

  // Re-read the latest profile inside the transaction. A retry may add
  // descendants, but must never discard any already recorded under this key.
  function persist(detail) {
    try {
      store.updateState(state => {
        const pending = combined(rows(state.agentFamilyUnresolved));
        if (detail) {
          for (const [key, item] of pending) if (exactRevocation(detail, item)) pending.delete(key);
        }
        if (trackingLimited) throw Error("Tracking capacity exhausted.");
        state.agentFamilyUnresolved = [...pending.values()];
      });
      memory.clear();
      warning = null;
    } catch {
      warning = "Family revoke state could not be saved to the profile. New warnings are memory-only. Verify the owner receipts before closing Desktop.";
    }
  }
  function remember(input) {
    const item = base(input);
    // Leave all existing records intact at capacity. The main process and
    // renderer keep an explicit session warning for untracked shutdowns.
    if (!merge(memory, item)) trackingLimited = true;
    else if (!trackingLimited) persist();
    return item;
  }
  function observe(detail) {
    if (!trackingLimited && snapshot().rows.some(item => exactRevocation(detail, item))) persist(detail);
    const current = snapshot();
    return current.warning ? { ...detail, familyRevokeWarning: current.warning, trackingLimited: current.trackingLimited } : detail;
  }
  async function dispatch(service, action, payload) {
    if (action === "familyRevokeState") return snapshot();
    if (action === "snapshot") return observe(await service.rpc(action, payload));
    if (action !== "control") return service.rpc(action, payload);
    if (payload.action !== "revoke") {
      const current = snapshot();
      if (current.trackingLimited || current.rows.some(item => item.rootId === payload.rootId)) throw Error("Reconcile the unresolved family revoke before other controls.");
      return service.rpc(action, payload);
    }
    const { familyIntent, ...control } = payload;
    if (!familyIntent || familyIntent.rootId !== control.rootId || familyIntent.target !== control.target)
      throw Error("Family revoke intent does not match its control target.");
    remember(familyIntent);
    try { return observe(await service.rpc(action, control)); }
    catch (error) {
      const problem = snapshot().warning;
      if (problem) throw Error("Family revoke outcome is unresolved. " + problem);
      throw error;
    }
  }
  return { snapshot, remember, observe, dispatch };
}

module.exports = { createFamilyRevokeStorage, rows, exactRevocation };
