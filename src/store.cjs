"use strict";
const fs = require("node:fs"), path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");
const { sanitizeWorkspaceForBackup } = require("./backup-privacy.cjs");
const WORKSPACE_SCHEMA = "CREATE TABLE IF NOT EXISTS fields (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, position INTEGER NOT NULL, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS messages (chat TEXT NOT NULL, position INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(chat,position)); CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);";
const { stateDraft } = require("./state-draft.cjs");

const sqliteSidecars = ["-wal", "-shm", "-journal"];

function secureExistingFile(file, optional = false) {
  if (process.platform === "win32") return; // Windows uses the profile's inherited ACL.
  try {
    // Closing another descriptor for the same inode can release SQLite's POSIX locks.
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw Error("Workspace database and sidecars must be regular files.");
    if (stat.mode & 0o077) {
      if (stat.nlink > 1) throw Error("Cannot secure a workspace database file that has multiple hard links.");
      fs.chmodSync(file, stat.mode & 0o700);
    }
  } catch (error) {
    if (!optional || error.code !== "ENOENT") throw error;
  }
}

function prepareWorkspaceDatabase(file) {
  let descriptor;
  try { descriptor = fs.openSync(file, "wx", 0o600); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    secureExistingFile(file);
  }
  if (descriptor !== undefined) fs.closeSync(descriptor);
  for (const suffix of sqliteSidecars) secureExistingFile(file + suffix, true);
}

function validate(s) {
  if (s?.version !== 1 || !Array.isArray(s.conversations) || !s.settings) throw Error("Cannot read this workspace format. Your original files are preserved.");
  if (s.desktopProfile && (s.desktopProfile.schema !== 1 || typeof s.desktopProfile.id !== "string" || !s.desktopProfile.id || typeof s.desktopProfile.backgroundOnClose !== "boolean")) throw Error("Desktop profile version or settings are unsupported.");
  const ids = new Set();
  for (const c of s.conversations) {
    if (typeof c?.id !== "string" || !c.id || ids.has(c.id) || (c.messages !== undefined && !Array.isArray(c.messages))) throw Error("Invalid or duplicated conversation identity.");
    ids.add(c.id);
    if (c.messages && Object.keys(c.messages).filter(key=>/^(0|[1-9]\d*)$/.test(key)).length !== c.messages.length) throw Error("Conversation messages must not contain empty slots; use splice to remove a message.");
  }
}
function atomic(file, bytes) {
  const temporary = file + "." + randomUUID() + ".tmp";
  try { fs.writeFileSync(temporary, bytes, { flag: "wx", flush: true, mode: 0o600 }); fs.renameSync(temporary, file); }
  finally { fs.rmSync(temporary, { force: true }); }
}
function normalize(state) {
  validate(state);
  if (!state.conversations.some(c => c.messages === undefined)) return state;
  return { ...state, conversations: state.conversations.map(c => c.messages === undefined ? { ...c, messages: [] } : c) };
}
function committedRevision(connection) {
  const row = connection.prepare("SELECT revision FROM meta WHERE id=1").get();
  if (!Number.isSafeInteger(row?.revision) || row.revision < 0) throw Error("Workspace commit marker is missing or invalid. Original files are preserved; restore a verified backup before continuing.");
  return row.revision;
}
function load(connection) {
  const out = Object.fromEntries(connection.prepare("SELECT key,value FROM fields").all().map(r => [r.key, JSON.parse(r.value)]));
  out.conversations = connection.prepare("SELECT id,value FROM chats ORDER BY position").all().map(r => ({ ...JSON.parse(r.value), id: r.id, messages: [] }));
  const byId = new Map(out.conversations.map(c => [c.id, c]));
  for (const row of connection.prepare("SELECT chat,value FROM messages ORDER BY chat,position").all()) {
    if (!byId.has(row.chat)) throw Error("Workspace contains orphaned messages.");
    byId.get(row.chat).messages.push(JSON.parse(row.value));
  }
  validate(out); return out;
}
function readWorkspaceFile(file, { verifyIntegrity = false } = {}) {
  const connection = new DatabaseSync(file, { readOnly: true });
  try {
    connection.exec("BEGIN");
    if (connection.prepare("PRAGMA user_version").get().user_version !== 1) throw Error("Unsupported workspace database version.");
    committedRevision(connection);
    if (verifyIntegrity && connection.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw Error("Backup verification failed.");
    const state = load(connection); connection.exec("COMMIT"); return state;
  } finally { connection.close(); }
}
function readWorkspaceSnapshot(directory) {
  return readWorkspaceFile(path.join(directory, "workspace.sqlite"));
}
// Main-process consumers can locate adjacent private recovery files without
// adding a path to serialized workspace state or spread copies of the store.
const directories = new WeakMap();
function workspaceDirectory(store) { return directories.get(store); }

function openStore(directory, { persistent = false } = {}) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const legacy = path.join(directory, "workspace.json"), file = path.join(directory, "workspace.sqlite");
  let db, state, freshWorkspace = false, revision = 0, transaction = false, closed = false;
  function workspaceVersion(connection) {
    const version = connection.prepare("PRAGMA user_version").get().user_version;
    if (version > 1) throw Error("This workspace needs a newer Desktop version.");
    if (version < 0) throw Error("Unsupported workspace database version.");
    return version;
  }
  const connect = () => {
    if (closed) throw Error("The workspace is closed.");
    if (!db) {
      prepareWorkspaceDatabase(file);
      db = new DatabaseSync(file);
      db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    }
    return db;
  };
  const release = () => { if (!persistent && db) { db.close(); db = null; } };
  function persist(connection, previous, next) {
    validate(next);
    const field = connection.prepare("INSERT OR REPLACE INTO fields(key,value) VALUES(?,?)");
    for (const key of Object.keys(previous || {})) if (key !== "conversations" && !Object.hasOwn(next, key)) connection.prepare("DELETE FROM fields WHERE key=?").run(key);
    for (const [key, value] of Object.entries(next)) if (key !== "conversations" && (!previous || value !== previous[key])) {
      if (value === undefined) connection.prepare("DELETE FROM fields WHERE key=?").run(key);
      else field.run(key, JSON.stringify(value));
    }
    if (previous && next.conversations === previous.conversations) return;
    const old = new Map((previous?.conversations || []).map(c => [c.id, c]));
    const saveChat = connection.prepare("INSERT OR REPLACE INTO chats(id,position,value) VALUES(?,?,?)");
    const saveMessage = connection.prepare("INSERT OR REPLACE INTO messages(chat,position,value) VALUES(?,?,?)");
    next.conversations.forEach((chat, index) => {
      const prior = old.get(chat.id); old.delete(chat.id);
      if (prior !== chat) {
        const { messages = [], ...metadata } = chat;
        saveChat.run(chat.id, index, JSON.stringify(metadata));
        if (!prior || prior.messages !== messages) {
          messages.forEach((message, i) => { if (!prior || prior.messages?.[i] !== message) saveMessage.run(chat.id, i, JSON.stringify(message)); });
          connection.prepare("DELETE FROM messages WHERE chat=? AND position>=?").run(chat.id, messages.length);
        }
      } else connection.prepare("UPDATE chats SET position=? WHERE id=? AND position<>?").run(index, chat.id, index);
    });
    for (const id of old.keys()) { connection.prepare("DELETE FROM messages WHERE chat=?").run(id); connection.prepare("DELETE FROM chats WHERE id=?").run(id); }
  }
  try {
    const connection = connect();
    // Serialize first opens, then recheck in case another process finished initialization.
    // Existing profiles only need a consistent read snapshot. Never replace missing history.
    connection.exec(workspaceVersion(connection) === 0 ? "BEGIN IMMEDIATE" : "BEGIN");
    if (workspaceVersion(connection) === 1) {
      revision = committedRevision(connection);
      state = load(connection);
    } else {
      connection.exec(WORKSPACE_SCHEMA);
      const populated = ["fields", "chats", "messages"].some(table => connection.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get());
      if (populated || connection.prepare("SELECT 1 FROM meta LIMIT 1").get()) {
        throw Error("Workspace commit marker is missing or invalid. Original files are preserved; restore a verified backup before continuing.");
      }
      const original = fs.existsSync(legacy) ? fs.readFileSync(legacy) : null;
      freshWorkspace = !original;
      state = original ? JSON.parse(original.toString("utf8")) : { version: 1, conversations: [], settings: { provider: "starter", endpoint: "http://127.0.0.1:1234/v1", model: "" } };
      state = normalize(state);
      let migrationBackup = null;
      if (original) {
        const filtered = sanitizeWorkspaceForBackup(state);
        const backupBytes = filtered === state ? original : Buffer.from(JSON.stringify(filtered));
        migrationBackup = "workspace.pre-sqlite-" + createHash("sha256").update(backupBytes).digest("hex").slice(0, 16) + ".json";
        const target = path.join(directory, migrationBackup);
        if (!fs.existsSync(target)) fs.writeFileSync(target, backupBytes, { flag: "wx", flush: true, mode: 0o600 });
        if (!fs.readFileSync(target).equals(backupBytes)) throw Error("Workspace migration backup could not be verified.");
      }
      state.desktopProfile ??= { schema: 1, id: randomUUID(), backgroundOnClose: false, backup: migrationBackup };
      persist(connection, null, state);
      connection.prepare("INSERT INTO meta(id,revision) VALUES(1,0)").run();
      connection.exec("PRAGMA user_version=1");
    }
    connection.exec("COMMIT");
  } catch (error) { db?.close(); db = null; throw error; }
  finally { release(); }
  const listeners = new Set();
  const store = {
    freshWorkspace,
    getState: selector => structuredClone(typeof selector === "function" ? selector(state) : state),
    readState: selector => structuredClone(selector(state)),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    updateState(mutator) {
      if (transaction) throw Error("Nested workspace transactions are not supported.");
      transaction = true;
      let connection, change;
      try {
        connection = connect(); connection.exec("BEGIN IMMEDIATE");
        if (workspaceVersion(connection) !== 1) throw Error("Unsupported workspace database version.");
        const current = committedRevision(connection);
        if (current !== revision) { state = load(connection); revision = current; }
        change = stateDraft(state); const returned = mutator(change.draft);
        if (returned && typeof returned.then === "function") throw Error("Workspace transactions must be synchronous.");
        const next = normalize(change.finish()), result = change.result(returned);
        if (next !== state) { persist(connection, state, next); connection.prepare("UPDATE meta SET revision=? WHERE id=1").run(revision + 1); }
        connection.exec("COMMIT");
        if (next !== state) {
          state = next; revision++;
          for (const listener of listeners) { try { listener({ revision }); } catch {} }
        }
        return result;
      } catch (error) { try { connection?.exec("ROLLBACK"); } catch {} throw error; }
      finally { change?.revoke(); transaction = false; release(); }
    },
    async backup(destination) {
      const temporary = destination + "." + randomUUID() + ".tmp";
      let ownsTemporary = false;
      try {
        const descriptor = fs.openSync(temporary, "wx", 0o600);
        ownsTemporary = true;
        fs.closeSync(descriptor);
        const copy = new DatabaseSync(temporary);
        let savedRevision;
        try {
          // Copy only committed, live rows. A page copy followed by deletion can
          // retain old credentials in free pages, WAL or temporary snapshots.
          copy.prepare("ATTACH DATABASE ? AS original").run(pathToFileURL(file).href + "?mode=ro");
          copy.exec("PRAGMA busy_timeout=5000; PRAGMA main.journal_mode=DELETE; BEGIN");
          if (copy.prepare("PRAGMA original.user_version").get().user_version !== 1)
            throw Error("Unsupported workspace database version.");
          copy.exec(WORKSPACE_SCHEMA);
          const rows = copy.prepare("SELECT key,value FROM original.fields").all();
          const fields = sanitizeWorkspaceForBackup(Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value)])));
          const insert = copy.prepare("INSERT INTO main.fields(key,value) VALUES(?,?)");
          for (const [key, value] of Object.entries(fields)) insert.run(key, JSON.stringify(value));
          copy.exec("INSERT INTO main.chats SELECT * FROM original.chats;" +
            "INSERT INTO main.messages SELECT * FROM original.messages;" +
            "INSERT INTO main.meta SELECT * FROM original.meta;" +
            "PRAGMA main.user_version=1; COMMIT; DETACH DATABASE original");
          if (copy.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw Error("Backup verification failed.");
          savedRevision = committedRevision(copy);
          load(copy);
        } finally { copy.close(); }
        fs.renameSync(temporary, destination);
        return { path: destination, revision: savedRevision };
      } finally {
        if (ownsTemporary) {
          for (const suffix of ["", ...sqliteSidecars]) fs.rmSync(temporary + suffix, { force: true });
        }
      }
    },
    exportJson(destination) { atomic(destination, JSON.stringify(sanitizeWorkspaceForBackup(state))); },
    close() { if (db) { db.close(); db = null; } closed = true; listeners.clear(); },
  };
  directories.set(store, path.resolve(directory));
  return store;
}
module.exports = { openStore, workspaceDirectory, readWorkspaceFile, readWorkspaceSnapshot, validate, atomic };
