"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { openStore } = require("../src/store.cjs");
const { createModelLibrary, CATALOG } = require("../src/model-library.cjs");
const { registerBundledStarter, initializeBundledStarter } = require("../src/bundled-starter.cjs");
const { inspectHardware } = require("../src/hardware.cjs");

const sha = data => createHash("sha256").update(data).digest("hex");
function fixture(t, { legacy, low = false, missing = false, defer = false } = {}) {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "offline-starter-"));
  // macOS exposes its temp directory through /var -> /private/var.
  // Use its physical path, as required by the model library.
  const root = fs.realpathSync(temp.path);
  t.after(() => temp.remove());
  const dir = path.join(root, "liquid");
  fs.mkdirSync(dir);
  const spec = CATALOG.find(x => x.preferredStarter);
  const item = { ...spec, bytes: 5, sha256: sha("model"), totalBytes: 10,
    projector: { ...spec.projector, bytes: 5, sha256: sha("image") } };
  const catalog = [item];
  fs.writeFileSync(path.join(dir, spec.file), "model");
  const projection = path.join(dir, spec.projector.file);
  if (!missing) fs.writeFileSync(projection, "image");
  if (legacy) fs.writeFileSync(path.join(root, "workspace.json"), JSON.stringify(legacy));
  const store = openStore(root);
  t.after(() => store.close());
  const options = { catalog, freeBytes: (low ? 2 : 8) * 1024 ** 3 };
  const registered = !defer && registerBundledStarter(store, root, options);
  const library = createModelLibrary({ ...store, catalog, defaultDirectory: root,
    engine: {}, hardware: async () => ({ backend: "cpu", availableRamMiB: 8192 }),
    fetchImpl: async () => { throw Error("Network access is forbidden"); } });
  return { root, options, registered, store, library, id: spec.id, projection };
}

test("a fresh workspace can use the included model and projector offline with no invented test receipt", async t => {
  const { store, library, registered, id, projection } = fixture(t);
  assert.equal(registered, true);
  const state = store.getState();
  assert.equal(state.settings.provider, "library");
  assert.equal(state.settings.model, id);
  assert.equal(state.modelLibrary.selected, id);
  assert.equal(state.modelLibrary.models[id].testReceipt, undefined);
  assert.equal(state.workRouting?.enabled, undefined);
  const recommended = await library("recommend");
  assert.equal(recommended.bundled, true);
  assert.equal(recommended.installed, true);
  const reuse = await library("download", { id });
  assert.equal(reuse.verified && reuse.reused && reuse.bundled, true);
  assert.equal((await library.plan({ id, vision: true })).projectorPath, projection);
  assert.equal((await library.plan({ id })).projectorPath, undefined);
});

test("first-launch Mac selection accounts for reclaimable memory, retaining the low-memory fallback", async t => {
  for (const [inactive, expected] of [[524288, "library"], [0, "starter"]]) {
    const { store, root, options, id } = fixture(t, { defer: true, low: true });
    const inspect = () => inspectHardware({
      platform: "darwin", arch: "arm64", totalmem: () => 16 * 1024 ** 3, freemem: () => options.freeBytes,
      execFileImpl(command, args, _options, done) {
        const vm = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 131072.\nPages inactive: " + inactive + ".";
        done(null, command.endsWith("vm_stat") ? vm : args.at(-1).includes("brand_string") ? "Apple M2" : "0", "");
      },
    });
    await initializeBundledStarter(store, root, { ...options, platform: "darwin", inspect });
    assert.equal(store.getState().settings.provider, expected);
    assert.equal(store.getState().settings.model, expected === "library" ? id : "");
  }
});

test("upgrades and Windows avoid a startup hardware probe and probe failure respects low RAM", async t => {
  for (const [platform, legacy, expectedCalls] of [
    ["darwin", { version: 1, conversations: [], settings: { provider: "starter", model: "" } }, 0],
    ["win32", null, 0], ["darwin", null, 1],
  ]) {
    const { store, root, options } = fixture(t, { defer: true, low: true, legacy });
    let calls = 0;
    await initializeBundledStarter(store, root, { ...options, platform, inspect: async () => { calls++; throw Error("unavailable"); } });
    assert.equal(calls, expectedCalls);
    assert.equal(store.getState().settings.provider, "starter");
  }
});

test("a partial bundle or insufficient free RAM starts with Qwen", t => {
  for (const input of [{ missing: true }, { low: true }]) {
    const { registered, store } = fixture(t, input);
    assert.equal(registered, !input.missing);
    assert.equal(store.getState().settings.provider, "starter");
  }
});

test("an upgrade never changes legacy or saved model choices, even when setup is incomplete", t => {
  for (const [provider, model] of [["starter", ""], ["server", "user-server"], ["library", "user-model"]]) {
    const legacy = { version: 1, conversations: [], settings: { provider, model, uiScale: 1.4 },
      modelLibrary: { selected: model, models: {} } };
    const { store } = fixture(t, { legacy });
    assert.deepEqual(store.getState().settings, legacy.settings);
    assert.equal(store.getState().modelLibrary.selected, model);
  }
  const { root, options } = fixture(t, { low: true });
  const reopened = openStore(root);
  try {
    assert.equal(reopened.freshWorkspace, false);
    registerBundledStarter(reopened, root, options);
    assert.equal(reopened.getState().settings.provider, "starter");
  } finally { reopened.close(); }
});

test("a separately installed Liquid pair keeps its original path and test history", t => {
  const id = CATALOG.find(x => x.preferredStarter).id;
  const existing = { id, path: "custom.gguf", testReceipt: { testedAt: "earlier" } };
  const { store, registered } = fixture(t, { legacy: { version: 1, conversations: [],
    settings: { provider: "library", model: id }, modelLibrary: { selected: id, models: { [id]: existing } } } });
  assert.equal(registered, false);
  assert.deepEqual(store.getState().modelLibrary.models[id], existing);
});

test("changed same-size weights or projector fail verification before model use", async t => {
  for (const key of ["path", "projectorPath"]) {
    const { store, library, id } = fixture(t);
    fs.writeFileSync(store.getState().modelLibrary.models[id][key], "other");
    await assert.rejects(library("download", { id }), /SHA-256/);
    await assert.rejects(library.plan({ id, vision: true }), /SHA-256/);
    assert.equal((await library("status")).active, false);
  }
});
