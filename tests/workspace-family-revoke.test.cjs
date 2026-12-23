"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { openStore } = require("../src/store.cjs");
const { recoverHistory, resolveProfile } = require("../src/workspace-recovery.cjs");
const { createFamilyRevokeStorage } = require("../src/family-revoke-storage.cjs");

const file = profile => path.join(profile, "family-revoke-pending.json");
const rootId = randomUUID(), child = randomUUID(), writerEpoch = randomUUID();
const ownerId = "test-owner", workerPool = "c".repeat(32);
const identity = JSON.stringify(["postgresql", "mtls", workerPool, writerEpoch, ownerId]);
const intent = { rootId, target: rootId, identity, knownIds: [rootId, child] };
const stop = { action: "revoke", rootId, target: rootId, familyIntent: intent };
const resume = { action: "resume", rootId, target: rootId };
const detail = { authority: "postgresql", transport: "mtls", ownerId, workerPool, writerEpoch, rootId,
  agents: [rootId, child].map(id => ({ id, parent: id === rootId ? null : rootId, state: "revoked",
    deploymentState: "stopped", workerId: null, remaining: 0 })) };

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stop-"));
  const stores = [];
  t.after(() => {
    for (const store of stores) store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const snapshot = path.join(root, "before.sqlite");
  const db = openStore(root, { persistent: true });
  db.updateState(state => { state.conversations = []; });
  await db.backup(snapshot);
  db.close();
  const open = () => {
    const store = openStore(resolveProfile(root), { persistent: true });
    stores.push(store);
    return { store, alerts: createFamilyRevokeStorage({ store }) };
  };
  return { root, snapshot, open };
}

test("an interrupted revoke survives damaged history recovery and clears only on exact stopped evidence", async t => {
  const { root, snapshot, open } = await fixture(t);
  const calls = [];
  let evidence;
  const service = { async rpc(action, input) {
    if (action === "snapshot") return evidence;
    calls.push(input.action);
    if (input.action === "revoke") throw Error("synthetic lost response");
    return {};
  } };
  const before = open();
  await assert.rejects(before.alerts.dispatch(service, "control", stop), /lost response/);
  before.store.close();
  const original = fs.readFileSync(file(root), "utf8");
  fs.writeFileSync(path.join(root, "workspace.sqlite"), "synthetic damage");
  for (let i = 0; i < 2; i++) {
    recoverHistory(resolveProfile(root), snapshot);
    const { store, alerts } = open();
    assert.deepEqual(alerts.snapshot().rows[0].knownIds, intent.knownIds);
    await assert.rejects(alerts.dispatch(service, "control", resume), /unresolved/);
    store.close();
  }
  const { store, alerts } = open();
  for (evidence of [{ ...detail, writerEpoch: randomUUID() }, { ...detail, ownerId: "other" },
    { ...detail, agents: detail.agents.slice(0, 1) },
    { ...detail, agents: [detail.agents[0], { ...detail.agents[1], remaining: 1 }] }]) {
    await alerts.dispatch(service, "snapshot", { rootId });
    await assert.rejects(alerts.dispatch(service, "control", resume), /unresolved/);
  }
  evidence = detail;
  await alerts.dispatch(service, "snapshot", { rootId });
  store.close();
  assert.deepEqual(open().alerts.snapshot().rows, []);
  assert.equal(fs.readFileSync(file(root), "utf8"), original);
  assert.deepEqual(calls, ["revoke"]);
});

test("an unreadable stop record stays blocked across recovery without preventing emergency stops", async t => {
  const { root, snapshot, open } = await fixture(t);
  fs.writeFileSync(file(root), "private damaged data", { mode: 0o600 });
  const { directory } = recoverHistory(root, snapshot);
  assert.ok(!fs.readFileSync(file(directory), "utf8").includes("private"));
  const { alerts } = open();
  const calls = [];
  const service = { async rpc(_action, input) { calls.push(input.action); return detail; } };
  assert.equal(alerts.snapshot().trackingLimited, true);
  await assert.rejects(alerts.dispatch(service, "control", resume), /unresolved/);
  await alerts.dispatch(service, "control", stop);
  assert.equal(alerts.snapshot().trackingLimited, true);
  assert.deepEqual(calls, ["revoke"]);
});

test("a pending stop is private before dispatch and survives an unavailable workspace transaction", async t => {
  const { root, open } = await fixture(t);
  const { store, alerts } = open();
  t.mock.method(store, "updateState", () => { throw Error("failed private database"); });
  let observed;
  const service = { async rpc() {
    observed = fs.readFileSync(file(root), "utf8");
    throw Error("synthetic loss");
  } };
  await assert.rejects(alerts.dispatch(service, "control", { ...stop,
    familyIntent: { ...intent, goal: "private goal", token: "private token" } }), /unresolved/);
  assert.ok(observed && !observed.includes("private"));
  if (process.platform !== "win32") assert.equal(fs.statSync(file(root)).mode & 0o077, 0);
  store.close();
  assert.deepEqual(open().alerts.snapshot().rows[0].knownIds, intent.knownIds);
});

test("failed stop transfer does not publish a recovered profile", async t => {
  const { root, snapshot, open } = await fixture(t);
  const { store, alerts } = open();
  alerts.remember(intent);
  store.close();
  const write = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", (pathname, ...args) => {
    if (path.basename(pathname).startsWith("family-revoke-pending.json")) throw Error("synthetic disk full");
    return write(pathname, ...args);
  });
  assert.throws(() => recoverHistory(root, snapshot), /disk full/);
  assert.equal(resolveProfile(root), root);
  assert.equal(open().alerts.snapshot().rows.length, 1);
});

test("recovery ignores stop records supplied beside or inside the chosen snapshot", async t => {
  const { root, open } = await fixture(t);
  const other = fs.mkdtempSync(path.join(root, "other-"));
  const store = openStore(other);
  const archive = path.join(other, "other.sqlite");
  const foreign = createFamilyRevokeStorage({ store });
  foreign.remember(intent);
  await store.backup(archive);
  store.close();
  assert.ok(fs.existsSync(file(other)));
  const { directory } = recoverHistory(root, archive);
  assert.equal(fs.existsSync(file(directory)), false);
  assert.deepEqual(open().alerts.snapshot().rows, []);
});

test("SQLite retains an emergency stop if the second copy cannot be written", async t => {
  const { root, open } = await fixture(t);
  const { store, alerts } = open();
  const write = fs.writeFileSync;
  const block = t.mock.method(fs, "writeFileSync", (pathname, ...args) => {
    if (path.basename(pathname).startsWith("family-revoke-pending.json")) throw Error("private path");
    return write(pathname, ...args);
  });
  let requests = 0;
  const service = { async rpc() { requests++; throw Error("lost response"); } };
  await assert.rejects(alerts.dispatch(service, "control", stop),
    e => /both locations/.test(e.message) && !e.message.includes("private path"));
  assert.equal(requests, 1);
  assert.equal(fs.existsSync(file(root)), false);
  store.close();
  block.mock.restore();
  const restored = open();
  assert.deepEqual(restored.alerts.snapshot().rows[0].knownIds, intent.knownIds);
  assert.ok(fs.existsSync(file(root)), "seed a separate record for older SQLite-only warnings");
  await assert.rejects(restored.alerts.dispatch(service, "control", resume), /unresolved/);
  assert.equal(requests, 1);
});

test("a failed warning clear cannot silently authorize normal controls on restart", async t => {
  const { open } = await fixture(t);
  const { store, alerts } = open();
  alerts.remember(intent);
  const write = fs.writeFileSync;
  const block = t.mock.method(fs, "writeFileSync", (pathname, ...args) => {
    if (path.basename(pathname).startsWith("family-revoke-pending.json")) throw Error("disk full");
    return write(pathname, ...args);
  });
  alerts.observe(detail);
  assert.equal(alerts.snapshot().rows.length, 1);
  store.close();
  block.mock.restore();
  const { alerts: restored } = open();
  await assert.rejects(restored.dispatch({}, "control", resume), /unresolved/);
  restored.observe(detail);
  assert.deepEqual(restored.snapshot().rows, []);
});
