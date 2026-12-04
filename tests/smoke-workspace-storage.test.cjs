"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { hasSmokeWorkspace, readSmokeWorkspace, updateSmokeWorkspace, containsWorkspacePlaintext } = require("../scripts/smoke-workspace-storage.cjs");

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-smoke-workspace-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, legacy: path.join(directory, "workspace.json"), sqlite: path.join(directory, "workspace.sqlite") };
}

const legacyState = () => ({
  version: 1, settings: { provider: "starter" },
  conversations: [{ id: "fixture", messages: [{ role: "user", content: "LEGACY-SYNTHETIC-CANARY" }] }],
});

test("an older installer fixture only reads and writes its legacy JSON", t => {
  const { directory, legacy, sqlite } = fixture(t);
  fs.writeFileSync(legacy, JSON.stringify(legacyState()));
  assert.equal(hasSmokeWorkspace(directory), true);
  assert.deepEqual(readSmokeWorkspace(directory), legacyState());
  assert.equal(containsWorkspacePlaintext(directory, "LEGACY-SYNTHETIC-CANARY"), true);
  assert.equal(updateSmokeWorkspace(directory, state => {
    state.settings.model = "old-setup";
    return state.settings.model;
  }), "old-setup");
  assert.equal(readSmokeWorkspace(directory).settings.model, "old-setup");
  assert.throws(() => updateSmokeWorkspace(directory, state => {
    state.settings.model = "should-not-persist";
    throw Error("fixture mutation failed");
  }), /fixture mutation failed/);
  assert.equal(readSmokeWorkspace(directory).settings.model, "old-setup");
  assert.equal(fs.existsSync(sqlite), false);
});

test("SQLite inspection reads committed WAL data; fixture edits only update SQLite", t => {
  const { directory, legacy, sqlite } = fixture(t);
  const seed = JSON.stringify(legacyState());
  fs.writeFileSync(legacy, seed);
  const store = openStore(directory, { persistent: true });
  try {
    store.updateState(state => { state.conversations[0].messages.push({ role: "assistant", content: "SQLITE-SYNTHETIC-CANARY" }); });
    assert.ok(fs.existsSync(sqlite + "-wal"));
    assert.equal(readSmokeWorkspace(directory).conversations[0].messages.at(-1).content, "SQLITE-SYNTHETIC-CANARY");
    assert.equal(containsWorkspacePlaintext(directory, "SQLITE-SYNTHETIC-CANARY"), true);
    assert.equal(containsWorkspacePlaintext(directory, "LEGACY-SYNTHETIC-CANARY"), true);
    assert.equal(containsWorkspacePlaintext(directory, "ABSENT-SYNTHETIC-CANARY"), false);
  } finally { store.close(); }
  assert.equal(updateSmokeWorkspace(directory, state => {
    state.conversations[0].messages[1].content = "Updated after Desktop closed";
    return state.conversations[0].messages.length;
  }), 2);
  assert.equal(readSmokeWorkspace(directory).conversations[0].messages.at(-1).content, "Updated after Desktop closed");
  assert.equal(fs.readFileSync(legacy, "utf8"), seed);
});

test("a corrupt authoritative SQLite file never falls back to older JSON", t => {
  const { directory, legacy, sqlite } = fixture(t);
  const seed = JSON.stringify(legacyState());
  fs.writeFileSync(legacy, seed);
  const corrupt = Buffer.from("invalid SQLite smoke fixture");
  fs.writeFileSync(sqlite, corrupt);
  assert.throws(() => readSmokeWorkspace(directory), /database|SQLite/i);
  let mutated = false;
  assert.throws(() => updateSmokeWorkspace(directory, () => { mutated = true; }), /database|SQLite/i);
  assert.equal(mutated, false);
  assert.equal(fs.readFileSync(legacy, "utf8"), seed);
  assert.deepEqual(fs.readFileSync(sqlite), corrupt);
});

test("missing fixture state is detected without creating a profile", t => {
  const { directory } = fixture(t);
  assert.equal(hasSmokeWorkspace(directory), false);
  assert.throws(() => readSmokeWorkspace(directory), /No persisted smoke workspace/);
  assert.throws(() => updateSmokeWorkspace(directory, () => {}), /No persisted smoke workspace/);
  assert.throws(() => containsWorkspacePlaintext(directory, "ABSENT-SYNTHETIC-CANARY"), /No persisted smoke workspace/);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test("a fresh SQLite workspace can be inspected without a compatibility JSON file", t => {
  const { directory, legacy } = fixture(t);
  const store = openStore(directory);
  store.updateState(state => { state.conversations.push({ id: "wallet-smoke", messages: [{ content: "Synthetic receipt persisted" }] }); });
  store.close();

  assert.equal(hasSmokeWorkspace(directory), true);
  assert.equal(readSmokeWorkspace(directory).conversations[0].messages[0].content, "Synthetic receipt persisted");
  assert.equal(fs.existsSync(legacy), false);
});
