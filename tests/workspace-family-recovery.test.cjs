"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { openStore } = require("../src/store.cjs");
const { recoverHistory, resolveProfile } = require("../src/workspace-recovery.cjs");
const { createFamilySupervisor } = require("../src/family-supervisor.cjs");

const families = root => path.join(root, "agent-families");
const marker = root => path.join(families(root), "deployment-pending.json");
const request = { mandate: { requestId: "desktop-synthetic", goal: "private goal" }, digest: "sha256:" + "1".repeat(64) };

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-family-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = openStore(root);
  const snapshot = path.join(root, "before.sqlite");
  try {
    store.updateState(s => { s.conversations = []; });
    await store.backup(snapshot);
  } finally { store.close(); }
  fs.writeFileSync(path.join(root, "workspace.sqlite"), "synthetic damage");
  const posts = [];
  let receipt;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { hostname, pathname } = new URL(url);
    assert.equal(hostname, "127.0.0.1");
    if (options.method === "POST") {
      posts.push(pathname);
      throw Error("synthetic lost acknowledgement");
    }
    return new Response(JSON.stringify(pathname === "/v1/families" ? { families: [] } : receipt));
  });
  const start = async () => {
    const api = createFamilySupervisor({ externalToken: "synthetic".repeat(5), ownerDirectory: families(resolveProfile(root)) });
    await api.rpc("list");
    return api;
  };
  return { root, snapshot, start, posts, setReceipt: value => { receipt = value; } };
}

test("damaged workspace recovery retains only a pending warning, even with a pre-deployment snapshot", async t => {
  const f = await fixture(t);
  const original = await f.start();
  await assert.rejects(original.rpc("deploy", request), /Unconfirmed/);
  await original.close();
  const before = fs.readFileSync(marker(f.root), "utf8");
  const pending = JSON.parse(before);
  fs.writeFileSync(path.join(families(f.root), "private.db"), "must stay here");
  for (let i = 0; i < 2; i++) {
    const old = resolveProfile(f.root);
    const { directory } = recoverHistory(old, f.snapshot);
    assert.equal(resolveProfile(f.root), directory);
    assert.deepEqual(fs.readdirSync(families(directory)), ["deployment-pending.json"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(marker(directory))), pending);
    if (process.platform !== "win32") assert.equal(fs.statSync(marker(directory)).mode & 0o077, 0);
    const api = await f.start();
    assert.equal((await api.rpc("supervisorStatus")).pendingDeployment.attempt, pending.attempt);
    await assert.rejects(api.rpc("deploy", request), /Resolve/);
    await api.close();
  }
  const api = await f.start();
  const rootId = "11111111-1111-4111-8111-111111111111", ownerId = "owner";
  const mandateHash = "sha256:" + "a".repeat(64);
  const data = { rootId, ownerId, mandateHash, requestRef: pending.requestRef, receipts: [] };
  const input = { ...pending, ownerId, rootId };
  f.setReceipt(data);
  await assert.rejects(api.rpc("reconcileDeployment", input), /evidence/);
  data.receipts.push({ seq: 1, action: "deploy", actor: "owner", reconciliation_result: "accepted",
    authority_source: mandateHash, ownerId, rootId, target: rootId });
  assert.equal((await api.rpc("reconcileDeployment", input)).cleared, true);
  assert.equal(fs.existsSync(marker(resolveProfile(f.root))), false);
  assert.equal(fs.readFileSync(marker(f.root), "utf8"), before);
  assert.deepEqual(f.posts, ["/v1/families"]);
  await api.close();
});

test("invalid incident remains blocked without transferring untrusted data or disabling inspection", async t => {
  const f = await fixture(t);
  fs.mkdirSync(families(f.root), { mode: 0o700 });
  fs.writeFileSync(marker(f.root), '{"secret":"private"}', { mode: 0o600 });
  const { directory } = recoverHistory(f.root, f.snapshot);
  assert.ok(!fs.readFileSync(marker(directory), "utf8").includes("private"));
  const api = await f.start();
  assert.match((await api.rpc("supervisorStatus")).pendingDeployment.error, /Cannot verify/);
  await assert.rejects(api.rpc("deploy", request), /Resolve/);
  assert.deepEqual((await api.rpc("list")).families, []);
  assert.deepEqual(f.posts, []);
  await api.close();
});

test("a failed warning write never selects the new workspace or modifies the original marker", async t => {
  const f = await fixture(t);
  const api = await f.start();
  await assert.rejects(api.rpc("deploy", request), /Unconfirmed/);
  await api.close();
  const before = fs.readFileSync(marker(f.root), "utf8");
  const write = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", (file, bytes, options) => {
    if (path.basename(file) === "deployment-pending.json") throw Error("synthetic disk full");
    return write(file, bytes, options);
  });
  assert.throws(() => recoverHistory(f.root, f.snapshot), /synthetic disk full/);
  assert.equal(resolveProfile(f.root), f.root);
  assert.equal(fs.readFileSync(marker(f.root), "utf8"), before);
});

test("history snapshots cannot supply their own deployment warning", async t => {
  const f = await fixture(t);
  const source = fs.mkdtempSync(path.join(f.root, "other-"));
  fs.mkdirSync(families(source), { mode: 0o700 });
  fs.writeFileSync(marker(source), "unrelated", { mode: 0o600 });
  const archive = path.join(source, "snapshot.sqlite");
  fs.copyFileSync(f.snapshot, archive);
  const { directory } = recoverHistory(f.root, archive);
  assert.equal(fs.existsSync(families(directory)), false);
  assert.equal((await (await f.start()).rpc("supervisorStatus")).pendingDeployment, null);
});
