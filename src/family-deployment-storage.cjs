"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { deploymentReference } = require("./agent-families.cjs");

const HASH = /^sha256:[0-9a-f]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const unavailable = "Cannot verify the saved deployment record. Preserve this profile and reconcile the owner ledger before deploying.";
const mismatch = "The deployment record or owner evidence changed. Inspect the original supervisor and receipts.";

function privateEntry(stat) {
  return process.platform === "win32" || (stat.uid === process.getuid() && !(stat.mode & 0o077));
}

function validate(record) {
  if (!record || record.version !== 1 || Object.keys(record).length !== 6 ||
      typeof record.attempt !== "string" || !UUID.test(record.attempt) ||
      typeof record.requestRef !== "string" || !HASH.test(record.requestRef) ||
      !["local", "external"].includes(record.mode) ||
      (record.workerPool !== null && (typeof record.workerPool !== "string" || !/^[a-f0-9]{32}$/.test(record.workerPool))) ||
      (record.writerEpoch !== null && (!record.workerPool || typeof record.writerEpoch !== "string" || !UUID.test(record.writerEpoch))))
    throw Error(unavailable);
  return record;
}

function syncDirectory(directory) {
  if (process.platform === "win32") return;
  const fd = fs.openSync(directory, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function writeMarker(directory, record) {
  fs.writeFileSync(path.join(directory, "deployment-pending.json"), JSON.stringify(record),
    { flag: "wx", mode: 0o600, flush: true });
  syncDirectory(directory);
}

// Recovery selects a new, empty workspace. Preserve only the local block on
// another submission, never supervisor data or anything supplied by the archive.
function carryDeploymentWarning(sourceProfile, childProfile) {
  const pending = createDeploymentRecovery(path.join(sourceProfile, "agent-families")).status();
  if (!pending) return;
  const directory = path.join(childProfile, "agent-families");
  fs.mkdirSync(directory, { mode: 0o700 });
  // A damaged record must stay unverifiable without copying its raw contents.
  const { version, attempt, requestRef, mode, workerPool, writerEpoch } = pending;
  writeMarker(directory, pending.error ? { version: 1, unavailable: true } :
    { version, attempt, requestRef, mode, workerPool, writerEpoch });
  syncDirectory(childProfile);
}

// One pending request per private Desktop profile. The owner service only
// discovers its own keyed SQLite files. No bearer, mandate, or reply is saved.
function createDeploymentRecovery(directory, mode, confirmResolution) {
  const file = path.join(directory, "deployment-pending.json");
  let busy = false;
  let delivered = null;

  function read() {
    const parent = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!parent) return null;
    if (!parent.isDirectory() || !privateEntry(parent)) throw Error(unavailable);
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!entry) return null;
    if (!entry.isFile() || entry.nlink !== 1 || entry.size > 1024 || !privateEntry(entry)) throw Error(unavailable);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const actual = fs.fstatSync(fd);
      if (actual.dev !== entry.dev || actual.ino !== entry.ino || actual.size !== entry.size) throw Error(unavailable);
      const bytes = Buffer.alloc(entry.size);
      if (fs.readSync(fd, bytes) !== bytes.length) throw Error(unavailable);
      return validate(JSON.parse(bytes.toString("utf8")));
    } finally { fs.closeSync(fd); }
  }

  function status() {
    try {
      const pending = read();
      return pending ? { ...pending, busy } : null;
    } catch { return { error: unavailable }; }
  }

  function reserve(requestId, identity) {
    try {
      if (!identity?.authority) throw Error(unavailable);
      const record = validate({ version: 1, attempt: randomUUID(), requestRef: deploymentReference(requestId),
        mode, workerPool: identity.workerPool ?? null, writerEpoch: identity.writerEpoch ?? null });
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (read()) throw Error(unavailable);
      writeMarker(directory, record);
      return record;
    } catch { throw Error(unavailable); }
  }

  function clear(record) {
    try {
      if (JSON.stringify(read()) !== JSON.stringify(record)) throw Error(unavailable);
      fs.unlinkSync(file);
      delivered = null;
      return { cleared: true };
    } catch { throw Error(unavailable); }
  }

  async function deploy(adapter, payload) {
    if (busy || status()) throw Error("Resolve the previous family deployment first.");
    busy = true;
    try {
      const record = reserve(payload.mandate?.requestId, adapter.identity());
      try {
        const result = await adapter.rpc("deploy", payload);
        // The renderer may disappear even after the main process got a reply.
        delivered = { attempt: record.attempt, rootId: result.rootId };
        return { ...result, deploymentAttempt: record.attempt };
      } catch (error) {
        // The service can also return 400 for an exception after admission.
        // Preserve uncertainty unless the service explicitly refused admission.
        if ([401, 403, 405].includes(error.httpStatus) ||
            (error.httpStatus === 400 && ["preview_required", "registry_full", "deployment_unapproved", "not_accepting"].includes(error.message))) {
          clear(record);
          throw error;
        }
        throw Error("Unconfirmed family deployment. Request " + record.requestRef);
      }
    } finally { busy = false; }
  }

  function received(input) {
    let record;
    try { record = read(); } catch { throw Error(unavailable); }
    if (busy || !delivered || !record?.attempt || record.attempt !== delivered.attempt ||
        input.attempt !== delivered.attempt || input.rootId !== delivered.rootId) throw Error(mismatch);
    return clear(record);
  }

  function pending(input) {
    let saved;
    try { saved = read(); } catch { throw Error(unavailable); }
    if (busy || !saved?.attempt || saved.mode !== mode || saved.attempt !== input.attempt ||
        saved.requestRef !== input.requestRef) throw Error(mismatch);
    return saved;
  }

  // An absent root is never proof of failure. Only a separate, native owner
  // decision after ledger review can archive a request without a receipt.
  async function review(adapter, input, stillCurrent) {
    const saved = pending(input);
    busy = true;
    try {
      async function inspect() {
        const { supervisor, families } = await adapter.rpc("list");
        if (!stillCurrent() || supervisor?.accepting !== true || supervisor.unavailable !== 0 ||
            supervisor.families !== families.length || families.some(row => row?.schedulerError || !UUID.test(row?.rootId)) ||
            (supervisor.authority ?? "sqlite") !== (saved.workerPool ? "postgresql" : "sqlite") ||
            (supervisor.workerPool ?? null) !== saved.workerPool || (supervisor.writerEpoch ?? null) !== saved.writerEpoch)
          throw Error(mismatch);
        return families.map(row => row.rootId).sort().join(",");
      }
      const before = await inspect();
      if (await confirmResolution({ ...saved }) !== true) return { cancelled: true };
      if (before !== await inspect()) throw Error(mismatch);
      try {
        if (JSON.stringify(read()) !== JSON.stringify(saved)) throw Error(unavailable);
        const archive = path.join(directory, "deployment-owner-reviewed-" + saved.attempt + ".json");
        if (fs.lstatSync(archive, { throwIfNoEntry: false })) throw Error(unavailable);
        fs.renameSync(file, archive);
        delivered = null;
        return { archived: true };
      } catch { throw Error(unavailable); }
    } finally { busy = false; }
  }

  async function reconcile(adapter, input, stillCurrent) {
    const saved = pending(input);
    if (typeof input.rootId !== "string" || !UUID.test(input.rootId)) throw Error(mismatch);
    busy = true;
    try {
      const data = await adapter.rpc("snapshot", { rootId: input.rootId });
      if (!stillCurrent() || data.rootId !== input.rootId || data.requestRef !== saved.requestRef ||
          data.ownerId !== input.ownerId || typeof data.ownerId !== "string" || !data.ownerId ||
          (data.authority ?? "sqlite") !== (saved.workerPool ? "postgresql" : "sqlite") ||
          (data.workerPool ?? null) !== saved.workerPool || (data.writerEpoch ?? null) !== saved.writerEpoch ||
          typeof data.mandateHash !== "string" || !HASH.test(data.mandateHash) ||
          !Array.isArray(data.receipts) || !data.receipts.some(r => r?.seq === 1 && r.action === "deploy" &&
            r.actor === "owner" && r.reconciliation_result === "accepted" && r.ownerId === data.ownerId &&
            r.rootId === data.rootId && r.target === data.rootId && r.authority_source === data.mandateHash))
        throw Error(mismatch);
      return clear(saved);
    } finally { busy = false; }
  }

  return { status, deploy, received, reconcile, review };
}

module.exports = { createDeploymentRecovery, carryDeploymentWarning };
