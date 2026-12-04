"use strict";
const fs = require("node:fs");
const path = require("node:path");

function exists(filename) {
  try { fs.lstatSync(filename); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

function workspaceStorage(directory) {
  const sqlite = path.join(directory, "workspace.sqlite");
  if (exists(sqlite)) return { kind: "sqlite", file: sqlite };
  const json = path.join(directory, "workspace.json");
  return exists(json) ? { kind: "json", file: json } : null;
}

function hasSmokeWorkspace(directory) {
  return workspaceStorage(directory) !== null;
}

function requireWorkspace(directory) {
  const storage = workspaceStorage(directory);
  if (!storage) throw Error("No persisted smoke workspace at " + directory);
  return storage;
}

function readSmokeWorkspace(directory) {
  const storage = requireWorkspace(directory);
  if (storage.kind === "sqlite") return require("../src/store.cjs").readWorkspaceSnapshot(directory);
  return JSON.parse(fs.readFileSync(storage.file, "utf8"));
}

// Call after closing the app, and only for an isolated smoke fixture that the script owns.
function updateSmokeWorkspace(directory, mutator) {
  const storage = requireWorkspace(directory);
  const { atomic, openStore, readWorkspaceSnapshot } = require("../src/store.cjs");
  if (storage.kind === "sqlite") {
    // Reject an uncommitted or unsupported database before opening for writes.
    readWorkspaceSnapshot(directory);
    const store = openStore(directory);
    try { return store.updateState(mutator); } finally { store.close(); }
  }
  const state = JSON.parse(fs.readFileSync(storage.file, "utf8"));
  const result = mutator(state);
  if (result && typeof result.then === "function") throw Error("Smoke workspace mutation must be synchronous.");
  atomic(storage.file, JSON.stringify(state));
  return result;
}

// Canary checks include retained legacy bytes and the SQLite WAL, where newer records may live.
function containsWorkspacePlaintext(directory, ...canaries) {
  const storage = requireWorkspace(directory);
  const files = storage.kind === "sqlite" ? [storage.file, storage.file + "-wal", path.join(directory, "workspace.json")] : [storage.file];
  return files.some((file, index) => {
    let bytes;
    try { bytes = fs.readFileSync(file); }
    catch (error) { if (index && error.code === "ENOENT") return false; throw error; }
    return canaries.some(canary => bytes.includes(canary));
  });
}

module.exports = { readSmokeWorkspace, updateSmokeWorkspace, hasSmokeWorkspace, containsWorkspacePlaintext };
