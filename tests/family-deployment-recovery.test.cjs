"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createFamilySupervisor } = require("../src/family-supervisor.cjs");

const rootId = "11111111-1111-4111-8111-111111111111";
const writerEpoch = "22222222-2222-4222-8222-222222222222";
const workerPool = "a".repeat(32);
const ownerId = "synthetic-owner";
const requestId = "desktop-010203040506070809";
const requestRef = "sha256:" + createHash("sha256").update(JSON.stringify(requestId)).digest("hex");
const mandateHash = "sha256:" + "d".repeat(64);
const receipt = { action: "deploy", seq: 1, actor: "owner", reconciliation_result: "accepted", ownerId,
  rootId, target: rootId, authority_source: mandateHash };

function fixture(t, pg = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "family-intent-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "deployment-pending.json");
  const externalToken = "synthetic".repeat(5);
  const scope = pg ? { authority: "postgresql", transport: "mtls", workerPlacement: "attached",
    workerPool, writerEpoch, observedAt: "2026-12-22T00:00:00.000Z" } : {};
  const input = { mandate: { requestId, goal: "Private demo", sources: { secret: "private source" },
    ...(pg ? { workerPlacement: "attached" } : {}) }, digest: "sha256:" + "b".repeat(64) };
  const detail = { rootId, ownerId, requestRef, mandateHash, receipts: [receipt], revision: 1, ...scope };
  const f = { dir, file, externalToken, input, detail, scope, posts: 0, reads: 0, revokes: 0 };
  const ok = body => new Response(JSON.stringify(body));
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method === "POST") {
      if (url.endsWith("/actions")) { f.revokes++; return ok(detail); }
      f.posts++;
      f.atSend = fs.existsSync(file) && fs.readFileSync(file, "utf8");
      if (f.reply) return f.reply();
      throw Error("lost acknowledgement");
    }
    if (url.endsWith("/" + rootId)) { f.reads++; return ok(detail); }
    return ok({ families: f.families || [], supervisor: { accepting: true, maxWorkers: 1, activeWorkers: 0, unavailable: 0, families: f.families?.length || 0, ...scope } });
  });
  f.open = async () => {
    const api = createFamilySupervisor({ ownerDirectory: dir, externalToken, confirmResolution: record => f.confirm(record) });
    await api.rpc("list");
    return api;
  };
  f.pending = async api => (await api.rpc("supervisorStatus")).pendingDeployment;
  f.resolve = async api => {
    const saved = await f.pending(api);
    return api.rpc("reconcileDeployment", { attempt: saved.attempt, requestRef, rootId, ownerId });
  };
  return f;
}

test("persists a minimal request before POST and reconciles after restart with a fresh matching read", async t => {
  const f = fixture(t);
  const first = await f.open();
  await assert.rejects(first.rpc("deploy", f.input), /Unconfirmed family deployment/);
  assert.equal(typeof f.atSend, "string");
  const record = JSON.parse(f.atSend);
  assert.equal(record.requestRef, requestRef);
  assert.deepEqual(Object.keys(record).sort(), ["attempt", "mode", "requestRef", "version", "workerPool", "writerEpoch"]);
  for (const secret of [f.externalToken, requestId, f.input.digest, "Private demo", "private source"]) assert.equal(f.atSend.includes(secret), false);
  if (process.platform !== "win32") assert.equal(fs.statSync(f.file).mode & 0o077, 0);
  const second = await f.open();
  assert.equal((await f.pending(second)).requestRef, requestRef);
  await assert.rejects(second.rpc("deploy", f.input), /Resolve/);
  await assert.rejects(second.rpc("deploymentReceived", { rootId, attempt: record.attempt }), /record/);
  await second.rpc("control", { action: "revoke", target: rootId, rootId });
  assert.equal(f.revokes, 1);
  assert.equal((await f.resolve(second)).cleared, true);
  assert.equal(await f.pending(await f.open()), null);
  assert.equal(f.reads, 1);
  assert.equal(f.posts, 1);
});

test("delivery requires the matching live acknowledgement and cannot erase a later attempt", async t => {
  const f = fixture(t);
  const api = await f.open();
  f.reply = () => new Response(JSON.stringify({ rootId }));
  const first = await api.rpc("deploy", f.input);
  const ack = { rootId, attempt: first.deploymentAttempt };
  assert.equal((await f.pending(await f.open())).attempt, ack.attempt);
  await assert.rejects(api.rpc("deploymentReceived", { ...ack, rootId: writerEpoch }), /record/);
  assert.equal((await api.rpc("deploymentReceived", ack)).cleared, true);
  const second = await api.rpc("deploy", f.input);
  await assert.rejects(api.rpc("deploymentReceived", ack), /record/);
  assert.equal((await f.pending(api)).attempt, second.deploymentAttempt);
  assert.notEqual(first.deploymentAttempt, second.deploymentAttempt);
});

test("writer, owner, pool, reference and original deployment evidence must all match", async t => {
  const f = fixture(t, true);
  const api = await f.open();
  f.reply = () => new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
  await assert.rejects(api.rpc("deploy", f.input), /Unconfirmed/);
  const saved = await f.pending(api);
  assert.equal(saved.writerEpoch, writerEpoch);
  assert.equal(saved.workerPool, workerPool);
  for (const patch of [{ writerEpoch: rootId }, { workerPool: "b".repeat(32) }, { ownerId: "other" },
    { ownerId: "other", receipts: [{ ...receipt, ownerId: "other" }] },
    { requestRef: mandateHash }, { rootId: writerEpoch }, { receipts: [] }, { receipts: [{ ...receipt, ownerId: "other" }] },
    { receipts: [{ ...receipt, reconciliation_result: "denied" }] }, { mandateHash: requestRef }]) {
    const original = { ...f.detail };
    Object.assign(f.detail, patch);
    await assert.rejects(f.resolve(api));
    Object.assign(f.detail, original);
    assert.equal((await f.pending(api)).attempt, saved.attempt);
  }
  await f.resolve(api);
  assert.equal(f.posts, 1);
});

test("blocks duplicate, premature and concurrent reconciliation while the request is in flight", async t => {
  const f = fixture(t);
  const api = await f.open();
  let release;
  f.reply = () => new Promise(resolve => { release = resolve; });
  const sending = api.rpc("deploy", f.input);
  assert.equal((await f.pending(api)).busy, true);
  await assert.rejects(api.rpc("deploy", f.input), /Resolve/);
  await assert.rejects(f.resolve(api), /record/);
  release(new Response(JSON.stringify({ rootId })));
  await sending;
  assert.equal(f.posts, 1);
  assert.equal(f.reads, 0);
});

test("generic refusal without a root requires separate owner confirmation and preserves the original record", async t => {
  const f = fixture(t, true);
  const api = await f.open();
  f.reply = () => new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
  await assert.rejects(api.rpc("deploy", f.input), /Unconfirmed/);
  const pending = await f.pending(api);
  const original = fs.readFileSync(f.file, "utf8");
  const input = { attempt: pending.attempt, requestRef, confirmed: true };
  const review = () => api.rpc("reviewDeployment", input);
  let prompts = 0;
  f.confirm = saved => {
    prompts++;
    assert.equal(saved.requestRef, requestRef);
    return false;
  };
  assert.equal((await review()).cancelled, true);
  assert.equal(prompts, 1);
  assert.equal(fs.readFileSync(f.file, "utf8"), original);
  await assert.rejects(api.rpc("reviewDeployment", { ...input, attempt: rootId }), /record/);
  assert.equal(prompts, 1);
  f.confirm = () => { f.families = [{ rootId }]; return true; };
  await assert.rejects(review(), /record/);
  assert.equal(fs.readFileSync(f.file, "utf8"), original);
  f.families = [];
  f.confirm = () => true;
  assert.deepEqual(await review(), { archived: true });
  assert.equal(await f.pending(await f.open()), null);
  assert.equal(fs.readFileSync(path.join(f.dir, "deployment-owner-reviewed-" + pending.attempt + ".json"), "utf8"), original);
  assert.equal(f.posts, 1);
});

test("native owner review defaults to blocked and can only be answered in a focused Desktop window", async t => {
  const f = fixture(t);
  const api = createFamilySupervisor({ ownerDirectory: f.dir, externalToken: f.externalToken });
  await api.rpc("list");
  await assert.rejects(api.rpc("deploy", f.input), /Unconfirmed/);
  const pending = await f.pending(api);
  const review = () => api.rpc("reviewDeployment", { ...pending, response: 1 });
  let prompts = 0, focus = null, response = 0;
  const electron = {
    BrowserWindow: { getFocusedWindow: () => focus },
    dialog: { async showMessageBox(target, options) {
      prompts++;
      assert.equal(target === focus, true);
      assert.equal(options.cancelId, 0);
      assert.equal(options.defaultId, 0);
      assert.ok(options.detail.includes(requestRef));
      assert.equal(options.detail.includes(f.externalToken), false);
      return { response };
    } },
  };
  const Module = require("node:module"), original = Module._load;
  t.mock.method(Module, "_load", function (name, ...args) {
    return name === "electron" ? electron : original.call(this, name, ...args);
  });
  assert.equal((await review()).cancelled, true);
  focus = { webContents: { getURL: () => "https://example.invalid" } };
  assert.equal((await review()).cancelled, true);
  assert.equal(prompts, 0);
  focus = { webContents: { getURL: () => "workspace://desktop/index.html" } };
  assert.equal((await review()).cancelled, true);
  assert.equal(prompts, 1);
  assert.equal((await f.pending(api)).attempt, pending.attempt);
  response = 1;
  assert.equal((await review()).archived, true);
  assert.equal(prompts, 2);
  assert.equal(f.posts, 1);
});

test("a torn or unsafe marker prevents deployment without disabling inspection or emergency stop", async t => {
  const f = fixture(t);
  const api = await f.open();
  for (const value of ["", "{", "x".repeat(1025), JSON.stringify({ version: 2, requestRef })]) {
    fs.writeFileSync(f.file, value, { mode: 0o600 });
    assert.match((await f.pending(api)).error, /Preserve/);
    await assert.rejects(api.rpc("deploy", f.input));
    assert.equal(fs.readFileSync(f.file, "utf8"), value);
    await api.rpc("snapshot", { rootId });
    await api.rpc("control", { action: "revoke", target: rootId, rootId });
  }
  assert.equal(f.reads, 4);
  assert.equal(f.revokes, 4);
  assert.equal(f.posts, 0);
});

test("a failed intent write prevents sending, and an explicit refusal releases the slot", async t => {
  const f = fixture(t);
  const api = await f.open();
  const write = t.mock.method(fs, "writeFileSync", () => { throw Error("private path"); });
  await assert.rejects(api.rpc("deploy", f.input), /Cannot verify/);
  assert.equal(f.posts, 0);
  write.mock.restore();
  f.reply = () => new Response(JSON.stringify({ error: "preview_required" }), { status: 400 });
  await assert.rejects(api.rpc("deploy", f.input), /preview_required/);
  assert.equal(await f.pending(api), null);
  assert.equal(f.posts, 1);
});
