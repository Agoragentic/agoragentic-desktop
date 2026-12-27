"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createLocalExecution } = require("../src/local-execution.cjs");
const { ResourceWaitError } = require("../src/resource-plan.cjs");

const repo = path.join(__dirname, "..");
const mainSource = fs.readFileSync(path.join(repo, "src", "main.cjs"), "utf8");
const setupStart = mainSource.indexOf("  async function setup(action, input) {");
const setupEnd = mainSource.indexOf("\n  const projectIO = {", setupStart);
assert.ok(setupStart >= 0 && setupEnd > setupStart, "actual setup function must remain extractable");
const setupSource = mainSource.slice(setupStart, setupEnd).trim();

test("setup rejects a nonempty nonsense reply and cannot activate it", async () => {
  const f = harness({query:async()=>({choices:[{message:{content:"DOKOKOK"}}]})});
  await assert.rejects(f.setup("verify",{provider:"library",id:"selected"}), /instruction check/);
  assert.equal(f.context.verified, null);
  assert.equal(f.active, 0);
  await assert.rejects(f.setup("finish",{provider:"library",id:"selected",model:"selected"}), /Verify the selected model/);
});

test("setup accepts the requested word with ordinary casing or punctuation", async () => {
  for(const content of ["Ready", "ready.", "READY!"]){
    const f = harness({query:async()=>({choices:[{message:{content}}]})});
    assert.equal((await f.setup("verify",{provider:"library",id:"selected"})).reply, content);
    assert.equal(f.active, 0);
  }
});

test("setup license opens the pinned publisher license without accepting a supplied URL", async () => {
  const f = harness(), opened = [];
  f.context.shell = {openExternal: async url => opened.push(url)};
  await f.setup("openLicense", {url:"https://example.invalid"});
  assert.deepEqual(opened, ["https://huggingface.co/adriandj3/Liquid-Fusion-VL-2B/blob/7c95c7bbfb2cf7d97ca23f36ffb266e2ee491dbc/LICENSE"]);
  assert.equal(f.queryCalls, 0);
});

function harness({ query = async () => ({ choices: [{ message: { content: "Ready" } }] }), libraryFailure = false } = {}) {
  const state = {
    modelLibrary: { selected: "selected", models: { selected: { id: "selected", sha256: "sha", path: "D:/selected.gguf" } } },
  };
  let active = 0;
  let acquireAttempts = 0;
  let queryCalls = 0;
  const engine = {
    current: () => null,
    connect: async selection => {
      if (active !== 0) throw Error("local inference engine is still using the resource");
      return { model: selection.modelId, endpoint: "http://127.0.0.1:1/v1", backend: "cpu", device: null };
    },
  };
  const coordinator = {
    plan: value => value,
    acquire: async input => {
      acquireAttempts++;
      if (libraryFailure && input.modelKey === "selected") throw new ResourceWaitError("selected model has no resource headroom");
      return { commit() {}, release() {} };
    },
    recheck: async () => ({ ok: true }),
  };
  const localExecution = createLocalExecution({
    engine,
    library: { plan: async ({ id }) => ({ modelId: id, modelKey: id, backend: "cpu", sizeMiB: 100, ramMiB: 100, gpuMiB: 0 }) },
    coordinator,
    readSnapshot: async () => ({}),
    onActive: delta => { active += delta; },
  });
  const store = {
    getState: () => state,
    updateState: fn => fn(state),
  };
  const library = async () => {};
  library.plan = async ({ id }) => ({ modelId: id, modelKey: id, backend: "cpu", sizeMiB: 100, ramMiB: 100, gpuMiB: 0 });
  const resourceLeases = { work: 0, talk: 0 };
  const context = {
    verified: null,
    store,
    library,
    resourceLeases,
    engine,
    connectLibrary: async id => engine.connect({ modelId: id }),
    beginManagedLocal: (settings, options) => {
      if (settings.provider !== "server") return localExecution.begin(settings, options);
      return require("../src/server-execution.cjs").createServerExecution({
        normalizeEndpoint: require("../src/chat.cjs").normalizeEndpoint,
        acquireResourceLease: async () => { active++; return () => { active--; }; },
      }).begin(settings, options);
    },
    withResourceLease: async (_kind, work) => {
      active++;
      try { return await work(); }
      finally { active--; }
    },
    normalizeEndpoint: value => String(value || "").replace(/\/$/, ""),
    normalizeRuntimeEndpoint: require("../src/chat.cjs").normalizeRuntimeEndpoint,
    query: async (...args) => { queryCalls++; return query(...args, { active, acquireAttempts, queryCalls }); },
    fetch: globalThis.fetch,
    autopilot: null,
    Date,
    Error,
    String,
    JSON,
    require: require("node:module").createRequire(path.join(repo, "src", "main.cjs")),
  };
  const setup = vm.runInNewContext(`${setupSource}\nsetup`, context, { filename: "src/main.cjs#setup" });
  return { setup, context, get active() { return active; }, get acquireAttempts() { return acquireAttempts; }, get queryCalls() { return queryCalls; } };
}

test("actual setup.verify admits starter before active count and releases after query failure", async () => {
  let activeAtQuery;
  const f = harness({ query: async (_endpoint, _route, _options, _timeout, _fetch, status) => { activeAtQuery = status.active; throw Error("synthetic query failure"); } });
  await assert.rejects(() => f.setup("verify", { provider: "starter" }), /synthetic query failure/);
  assert.equal(activeAtQuery, 1);
  assert.equal(f.active, 0);
  assert.equal(f.acquireAttempts, 1);
});

test("actual setup.verify retains selected library provenance and server verification bypasses bundled engine selection", async () => {
  const library = harness();
  const libraryProof = await library.setup("verify", { provider: "library", id: "selected" });
  assert.deepEqual({ provider: libraryProof.provider, libraryId: libraryProof.libraryId, sha256: libraryProof.sha256, path: libraryProof.path }, { provider: "library", libraryId: "selected", sha256: "sha", path: "D:/selected.gguf" });
  assert.equal(library.active, 0);
  const server = harness();
  const serverProof = await server.setup("verify", { provider: "server", endpoint: "http://127.0.0.1:1/v1", model: "server-model" });
  assert.equal(serverProof.provider, "server");
  assert.equal(server.acquireAttempts, 0);
});

test("a managed Magnitude retest uses the advertised ID only on the wire and activates the library ID", async () => {
  let body, timeout;
  const f = harness({query: async (_, route, options, ms) => {
    assert.equal(route, "/chat/completions");
    body = JSON.parse(options.body);
    timeout = ms;
    return {choices:[{message:{content:"Ready"}}]};
  }});
  const state = f.context.store.getState();
  state.settings = { model:"previous" };
  f.context.engine.connect = async () => ({
    backend:"magnitude", model:"local/advertised", endpoint:"http://127.0.0.1:51001/inference/v1", noReasoning:true,
  });
  const selected = {provider:"library",id:"selected"};
  const proof = await f.setup("verify", selected);
  assert.equal(body.model, "local/advertised");
  assert.equal(proof.model, selected.id);
  assert.equal(proof.libraryId, selected.id);
  assert.equal(body.reasoning_effort, "none");
  assert.equal(body.chat_template_kwargs, undefined);
  assert.equal(timeout, 300000);
  await assert.rejects(f.setup("finish", {...selected, model:body.model}), /Verify the selected model/);
  assert.equal(state.settings.model, "previous");
  await f.setup("finish", {...selected, model:proof.model});
  assert.equal(state.settings.model, selected.id);
  assert.equal(state.workRouting.model.model, selected.id);
  assert.ok(state.modelLibrary.models[state.settings.model]);
  assert.equal(f.active, 0);
});

test("setup rejects a library plan from another model before sending the probe", async () => {
  const f = harness();
  let released = false;
  f.context.beginManagedLocal = async () => ({
    plan:{ modelId:"other" }, config:{ backend:"magnitude", model:"local/advertised" }, release() { released = true; },
  });
  await assert.rejects(f.setup("verify", {provider:"library",id:"selected"}), /model changed/);
  assert.equal(f.queryCalls, 0);
  assert.equal(f.context.verified, null);
  assert.equal(released, true);
});

test("Magnitude setup uses a short visible reply and releases the foreground lease", async () => {
  const f = harness({query: async (_endpoint, route, options, _timeout, _fetch, status) => {
    assert.equal(status.active, 1);
    if (route === "/models") return {data:[{id:"m",reasoning:{supported_efforts:["none","high"]}}]};
    assert.equal(JSON.parse(options.body).reasoning_effort, "none");
    return {choices:[{message:{content:"Ready"}}]};
  }});
  await f.setup("verify", { provider: "server", endpoint: "http://127.0.0.1:10100/inference/v1", model: "m" });
  assert.equal(f.active, 0);
  assert.equal(f.queryCalls, 2);
});

test("actual setup.verify keeps selected library model and disables fallback", async () => {
  const f = harness({ libraryFailure: true });
  await assert.rejects(() => f.setup("verify", { provider: "library", id: "selected" }), /no resource headroom/);
  assert.equal(f.acquireAttempts, 1);
  assert.equal(f.active, 0);
  assert.equal(f.queryCalls, 0);
});

test("actual setup.verify serializes shared work through managed local admission", async () => {
  let releaseQuery;
  const queryStarted = [];
  const f = harness({ query: async () => {
    queryStarted.push(f.queryCalls);
    if (queryStarted.length === 1) await new Promise(resolve => { releaseQuery = resolve; });
    return { choices: [{ message: { content: "Ready" } }] };
  } });
  const first = f.setup("verify", { provider: "starter" });
  await new Promise(resolve => setImmediate(resolve));
  const second = f.setup("verify", { provider: "starter" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.queryCalls, 1);
  releaseQuery();
  await Promise.all([first, second]);
  assert.equal(f.queryCalls, 2);
  assert.equal(f.active, 0);
});
