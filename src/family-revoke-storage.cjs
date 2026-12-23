"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { atomic, workspaceDirectory } = require("./store.cjs");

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

// A history snapshot may predate a stop. Only the active private profile
// may contribute warnings to its recovery child. No actions are replayed.
const filename = "family-revoke-pending.json";
const maxBytes = 3 * 1024 * 1024; // 128 rows of 512 UUIDs plus bounded identity fields

function readJournal(directory) {
  const file = path.join(directory, filename);
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return null;
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > maxBytes ||
      (process.platform !== "win32" && (entry.uid !== process.getuid() || entry.mode & 0o077)))
    throw Error("Invalid family stop record.");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const actual = fs.fstatSync(fd);
    if (actual.dev !== entry.dev || actual.ino !== entry.ino || actual.size !== entry.size)
      throw Error("Family stop record changed.");
    const buffer = Buffer.alloc(entry.size);
    if (fs.readSync(fd, buffer) !== entry.size) throw Error("Incomplete family stop record.");
    const saved = JSON.parse(buffer.toString("utf8"));
    if (saved?.version !== 1 || typeof saved.limited !== "boolean" || !Array.isArray(saved.rows) ||
        Object.keys(saved).length !== 3) throw Error("Invalid family stop record.");
    return { version: 1, limited: saved.limited, rows: rows(saved.rows) };
  } finally { fs.closeSync(fd); }
}

function writeJournal(directory, record) {
  const encoded = JSON.stringify(record);
  if (Buffer.byteLength(encoded) > maxBytes) throw Error("Family stop record is too large.");
  atomic(path.join(directory, filename), encoded);
  if (process.platform !== "win32") {
    const fd = fs.openSync(directory, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
}

function carryRevokeWarnings(sourceProfile, childProfile) {
  let record;
  try { record = readJournal(sourceProfile); }
  catch { record = { version: 1, limited: true, rows: [] }; }
  if (record && (record.limited || record.rows.length)) writeJournal(childProfile, record);
}

function createFamilyRevokeStorage({ store }) {
  const directory = workspaceDirectory(store);
  const memory = new Map();
  let warning = null;
  let trackingLimited = false, damaged = false;
  const full = "Family revoke tracking is full. Further targets may be missing. Verify all owner receipts and restart Desktop before normal controls.";
  const capacity = "All 128 revoke records are in use. Record additional emergency stops separately and check owner receipts for missing targets.";
  const broken = "Family revoke evidence is incomplete. Ordinary controls are blocked. Preserve the profile and reconcile all stops with the original owner service.";
  const partial = "Family revoke recovery could not be saved in both locations. Record the targets and check the original owner receipts before closing Desktop.";

  function combined(saved) {
    const map = new Map(saved.map(item => [item.key, item]));
    if (directory) {
      try {
        const journal = readJournal(directory);
        if (journal?.limited) damaged = trackingLimited = true;
        for (const item of journal?.rows || []) if (!merge(map, item)) trackingLimited = true;
      } catch { damaged = trackingLimited = true; }
    }
    for (const item of memory.values()) if (!merge(map, item)) trackingLimited = true;
    return map;
  }
  function snapshot() {
    let saved;
    try { saved = rows(store.getState(state => state.agentFamilyUnresolved)); }
    catch {
      if (directory) damaged = trackingLimited = true;
      return { rows: [...combined([]).values()], trackingLimited,
        warning: damaged ? broken : trackingLimited ? full : "Saved family revoke state could not be read. New warnings are memory-only until the profile is repaired." };
    }
    const pending = combined(saved);
    return { rows: [...pending.values()], warning: damaged ? broken : trackingLimited ? full :
      warning || (pending.size === MAX_ROWS ? capacity : null), trackingLimited };
  }

  // Keep both copies conservative. If only one write completes, reopening
  // takes the union. An extra warning is safer than forgetting a target.
  function saveCopy(pending) {
    if (!directory || damaged) return;
    try { writeJournal(directory, { version: 1, limited: trackingLimited, rows: [...pending.values()] }); }
    catch { warning = partial; }
  }
  function persist(detail) {
    warning = null;
    try {
      store.updateState(state => {
        const pending = combined(rows(state.agentFamilyUnresolved));
        if (trackingLimited) {
          saveCopy(pending);
          throw Error("Tracking capacity exhausted.");
        }
        if (detail) {
          for (const [key, item] of pending) if (exactRevocation(detail, item)) pending.delete(key);
        }
        state.agentFamilyUnresolved = [...pending.values()];
        saveCopy(pending);
      });
      memory.clear();
    } catch {
      // A failed SQLite transaction must not stop an emergency request.
      // Preserve the last known branches even if a clear was interrupted.
      if (directory && !trackingLimited) saveCopy(combined(snapshot().rows));
      warning = directory ? partial : "Family revoke state could not be saved to the profile. New warnings are memory-only. Verify the owner receipts before closing Desktop.";
    }
  }
  // Seed the separate copy for pre-upgrade incidents while SQLite is readable.
  if (directory && snapshot().rows.length && !trackingLimited) persist();
  function remember(input) {
    const item = base(input);
    if (!merge(memory, item)) trackingLimited = true;
    if (!trackingLimited || (directory && !damaged)) persist();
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

module.exports = { createFamilyRevokeStorage, rows, exactRevocation, carryRevokeWarnings };
