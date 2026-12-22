"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { createFamilyRevokeStorage } = require("../src/family-revoke-storage.cjs");

const root = "11111111-1111-4111-8111-111111111111";
const target = "22222222-2222-4222-8222-222222222222";
const child = "33333333-3333-4333-8333-333333333333";
const writer = "44444444-4444-4444-8444-444444444444";
const identity = JSON.stringify(["postgresql", "mtls", "a".repeat(32), writer, "owner"]);
const intent = { rootId: root, target, identity, knownIds: [target, child] };

function fake(initial = []) {
  const state = { agentFamilyUnresolved: initial };
  let writes = 0;
  return { store: { getState: selector => structuredClone(selector(state)), updateState(mutator) { writes++; mutator(state); } }, writes: () => writes };
}

test("uses the same pipe key as the renderer and restores through a real store restart", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "family-store-"));
  try {
    const firstStore = openStore(directory, { persistent: true });
    const first = createFamilyRevokeStorage({ store: firstStore });
    const row = first.remember(intent);
    assert.equal(row.key, `${identity}|${root}|${target}`);
    firstStore.close();
    const secondStore = openStore(directory, { persistent: true });
    const restored = createFamilyRevokeStorage({ store: secondStore }).snapshot();
    assert.deepEqual(restored.rows, [row]);
    secondStore.close();
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("refuses malformed state, duplicate IDs, missing target and silent capacity eviction", () => {
  const fixture = fake();
  const storage = createFamilyRevokeStorage({ store: fixture.store });
  assert.throws(() => storage.remember({ ...intent, knownIds: [child] }), /invalid/);
  assert.throws(() => storage.remember({ ...intent, knownIds: [target, target] }), /invalid/);
  assert.throws(() => storage.remember({ ...intent, identity: JSON.stringify(["postgresql", "mtls", "not-a-pool", writer, "owner"]) }), /identity/);
  const malformed = fake([{ ...intent, key: "wrong" }]);
  const malformedState = createFamilyRevokeStorage({ store: malformed.store }).snapshot();
  assert.equal(malformedState.rows.length, 0);
  assert.match(malformedState.warning, /could not be read/);
  const overfull = fake(Array.from({ length: 64 }, (_, index) => { const targetId = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`; return { ...intent, target: targetId, knownIds: [targetId], key: "wrong" }; }));
  assert.match(createFamilyRevokeStorage({ store: overfull.store }).snapshot().warning, /could not be read/);
  const full = fake();
  const fullStorage = createFamilyRevokeStorage({ store: full.store });
  for (let index = 0; index < 64; index++) {
    const targetId = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
    fullStorage.remember({ ...intent, target: targetId, knownIds: [targetId] });
  }
  fullStorage.remember(intent);
  fullStorage.remember({ ...intent, target: child, knownIds: [child] });
  assert.equal(fullStorage.snapshot().warning, null);
  assert.equal(createFamilyRevokeStorage({ store: full.store }).snapshot().rows.length, 66);
  assert.equal(fullStorage.snapshot().rows.length, 66);
  for (const row of fullStorage.snapshot().rows.slice(0, 2)) fullStorage.observe(detail([stopped(row.target)]));
  assert.equal(fullStorage.snapshot().warning, null);
  assert.equal(createFamilyRevokeStorage({ store: full.store }).snapshot().rows.length, 64);
});

test("profile write failure keeps an explicit memory-only warning and does not throw away the revoke", () => {
  const store = { getState: () => [], updateState() { throw Error("disk unavailable"); } };
  const storage = createFamilyRevokeStorage({ store });
  const snapshot = storage.remember(intent);
  assert.equal(snapshot.rootId, root);
  const state = storage.snapshot();
  assert.equal(state.rows.length, 1);
  assert.match(state.warning, /memory-only/);
});

const stopped = (id, parent = null) => ({ id, parent, state: "revoked", deploymentState: "stopped", workerId: null, remaining: 0 });
const detail = agents => ({ rootId: root, authority: "postgresql", transport: "mtls", workerPool: "a".repeat(32), writerEpoch: writer, ownerId: "owner", agents });

test("requires the original branch and checks newly discovered descendants before clearing", () => {
  const { store } = fake();
  const storage = createFamilyRevokeStorage({ store });
  storage.remember(intent);
  storage.remember({ ...intent, knownIds: [target] });
  const parent = stopped(target, root), member = stopped(child, target), extra = stopped(writer, child);
  for (const agents of [[parent], [parent, member, member], [parent, stopped(child, root)],
    [parent, member, { ...extra, state: "active" }], [parent, member, { ...extra, workerId: "busy" }],
    [parent, member, { ...extra, remaining: 1 }], [parent, member, { ...extra, deploymentState: "running" }]]) {
    storage.observe(detail(agents));
    assert.deepEqual(storage.snapshot().rows[0].knownIds, [target, child]);
  }
  storage.observe(detail([parent, member, extra]));
  assert.deepEqual(storage.snapshot().rows, []);
});

test("keeps old writer warnings separate and sends only explicitly confirmed revokes", async () => {
  const { store } = fake();
  const storage = createFamilyRevokeStorage({ store });
  const payload = { action: "revoke", rootId: root, target, familyIntent: intent };
  let calls = 0;
  const service = { async rpc(action, input) {
    calls++;
    assert.equal(action, "control");
    assert.equal("familyIntent" in input, false);
    assert.equal(storage.snapshot().rows.length, calls);
    if (calls === 1) throw Error("lost reply");
    return { ...detail([stopped(target), stopped(child, target)]), writerEpoch: root };
  } };
  await assert.rejects(storage.dispatch(service, "control", payload), /lost reply/);
  await assert.rejects(storage.dispatch(service, "control", { ...payload, target: child }), /does not match/);
  await assert.rejects(storage.dispatch(service, "control", { ...payload, action: "resume" }), /unresolved/);
  await storage.dispatch(service, "control", { ...payload, familyIntent: { ...intent, identity: identity.replace(writer, root) } });
  assert.equal(calls, 2);
  assert.deepEqual(storage.snapshot().rows.map(item => item.identity), [identity]);
});

test("corrupt state and profile errors cannot prevent emergency shutdown or leak raw errors", async () => {
  let calls = 0;
  for (const store of [fake([null]).store, { getState: () => [], updateState() { throw Error("private-path"); } }]) {
    const storage = createFamilyRevokeStorage({ store });
    for (const invalid of [{ rootId: [root] }, { target: [target] }, { knownIds: [target,,child] }])
      assert.throws(() => storage.remember({ ...intent, ...invalid }), /invalid/);
    await assert.rejects(storage.dispatch({ async rpc() { calls++; throw Error("private-path"); } }, "control",
      { action: "revoke", rootId: root, target, familyIntent: intent }), error => /memory-only/.test(error.message) && !error.message.includes("private-path"));
    assert.deepEqual(storage.snapshot().rows[0].knownIds, intent.knownIds);
  }
  assert.equal(calls, 2);
});

test("takes concurrent warnings from the committed profile inside the write transaction", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "family-concurrent-"));
  const first = openStore(directory), second = openStore(directory);
  try {
    createFamilyRevokeStorage({ store: first }).remember(intent);
    const other = createFamilyRevokeStorage({ store: second });
    other.remember({ ...intent, target: child, knownIds: [child] });
    assert.deepEqual(other.snapshot().rows.map(row => row.target), [target, child]);
  } finally {
    first.close();
    second.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("bounds persisted overflow, keeps prior targets and still delivers an emergency stop", async () => {
  const { store } = fake();
  const storage = createFamilyRevokeStorage({ store });
  const ids = Array.from({ length: 128 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
  for (const id of ids) storage.remember({ ...intent, target: id, knownIds: [id] });
  let calls = 0;
  const service = { async rpc() { calls++; throw Error("lost reply"); } };
  await assert.rejects(storage.dispatch(service, "control", { action: "revoke", rootId: root, target, familyIntent: intent }), /tracking is full/);
  const result = storage.snapshot();
  assert.equal(result.trackingLimited, true);
  assert.deepEqual(result.rows.map(item => item.target), ids);
  assert.equal(createFamilyRevokeStorage({ store }).snapshot().rows.length, 128);
  await assert.rejects(storage.dispatch(service, "control", { action: "resume", rootId: child, target }), /unresolved/);
  assert.equal(calls, 1);
});

test("keeps all 128 warnings after exit in the middle of a revoke", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "family-exit-"));
  let store;
  try {
    const previous = Array.from({ length: 127 }, (_, i) => {
      const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
      return { identity, key: `${identity}|${id}|${id}`, rootId: id, target: id, knownIds: [id] };
    });
    store = openStore(directory, { persistent: true });
    store.updateState(state => { state.agentFamilyUnresolved = previous; });
    store.close();
    store = null;
    // Exit as soon as the control is dispatched, without a reply or a clean close.
    const result = require("node:child_process").spawnSync(process.execPath, ["-e", `
      const store = require(process.argv[1]).openStore(process.argv[3], { persistent: true });
      const storage = require(process.argv[2]).createFamilyRevokeStorage({ store });
      const payload = JSON.parse(process.argv[4]);
      storage.dispatch({ rpc() { process.exit(17); } }, "control", payload);
    `, require.resolve("../src/store.cjs"), require.resolve("../src/family-revoke-storage.cjs"),
    directory, JSON.stringify({ action: "revoke", rootId: root, target, familyIntent: intent })],
    { windowsHide: true, timeout: 15000 });
    assert.equal(result.status, 17, result.stderr?.toString());
    store = openStore(directory, { persistent: true });
    const restored = createFamilyRevokeStorage({ store });
    assert.match(restored.snapshot().warning, /128/);
    assert.deepEqual(restored.snapshot().rows, [...previous, { ...intent, key: `${identity}|${root}|${target}` }]);
    restored.remember({ ...intent, knownIds: [target] });
    restored.observe(detail([stopped(target)]));
    assert.equal(restored.snapshot().trackingLimited, false);
    assert.equal(restored.snapshot().rows.length, 128);
    restored.observe(detail([stopped(target), stopped(child, target)]));
    assert.deepEqual(createFamilyRevokeStorage({ store }).snapshot().rows, previous);
    assert.equal(restored.snapshot().warning, null);
  } finally {
    store?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("bounds volatile overflow while profile writes are unavailable", () => {
  const store = { getState: () => [], updateState() { throw Error("disk unavailable"); } };
  const storage = createFamilyRevokeStorage({ store });
  for (let i = 1; i <= 128; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    storage.remember({ ...intent, target: id, knownIds: [id] });
  }
  const before = storage.snapshot();
  assert.equal(before.rows.length, 128);
  assert.match(before.warning, /memory-only/);
  storage.remember(intent);
  assert.equal(storage.snapshot().trackingLimited, true);
  assert.deepEqual(storage.snapshot().rows, before.rows);
});
