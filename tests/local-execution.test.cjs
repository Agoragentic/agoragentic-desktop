"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLocalExecution, hasImages, imagesToOpenAI } = require("../src/local-execution.cjs");
const { ResourceWaitError } = require("../src/resource-plan.cjs");

function harness({ plan = {}, connect = async (selection) => ({ model: selection.modelId || "model", backend: selection.backend, device: selection.device || null }) } = {}) {
  const leases = [];
  const coordinator = {
    plan: (input) => input,
    acquire: async (input) => { const lease = { plan: input, commit() {}, release() { lease.released = true; } }; leases.push(lease); return lease; },
    recheck: async () => ({ ok: true }),
  };
  const engine = { connect, current: () => null };
  const exec = createLocalExecution({ engine, library: { plan: async ({ id } = {}) => ({ ...plan, modelId: id || plan.modelId }) }, coordinator, readSnapshot: async () => ({}), now: () => 1000 });
  return { exec, engine, leases };
}

test("a failed durable ready transition releases the lock without allowing inference",async()=>{
  const f=harness();
  await assert.rejects(f.exec.begin({provider:"starter"},{onReady:async()=>{throw Error("schedule persistence failed");}}),/schedule persistence failed/);
  assert.equal(f.leases[0].released,true);
  assert.equal(f.exec.snapshot().active,false);
  const retry=await f.exec.begin({provider:"starter"});
  retry.release();
});

test("image helpers preserve text and convert only bounded image parts", () => {
  const messages = [{ role: "user", content: [{ type: "text", text: "look" }, { type: "image", mimeType: "image/png", data: "AQI=" }] }];
  assert.equal(hasImages(messages), true);
  assert.deepEqual(imagesToOpenAI(messages)[0].content[1], { type: "image_url", image_url: { url: "data:image/png;base64,AQI=" } });
  assert.equal(hasImages([{ role: "user", content: "text" }]), false);
});

test("foreground execution acquires, connects with plan, and releases exactly once", async () => {
  const f = harness({ plan: { modelPath: "D:/model.gguf", modelId: "vision", backend: "vulkan", device: "Vulkan1", sizeMiB: 1000, vision: true, projectorPath: "D:/mmproj.gguf" } });
  const ready = await f.exec.begin({ provider: "library", model: "vision" }, { vision: true });
  assert.equal(ready.config.model, "vision");
  assert.equal(f.leases.length, 1); assert.equal(f.leases[0].released, undefined);
  ready.release(); ready.release();
  assert.equal(f.leases[0].released, true); assert.equal(f.exec.snapshot().active, false);
});

test("managed local admission connects before the authoritative active counter increments", async () => {
  let active = 0;
  const engine = {
    current: () => null,
    connect: async selection => {
      if (active !== 0) throw Error("local inference engine is still using the resource");
      return { model: selection.modelId, backend: "cpu" };
    },
  };
  const f = createLocalExecution({
    engine,
    library: { plan: async ({ id }) => ({ modelId: id || "agoragentic-starter", modelKey: id || "starter", backend: "cpu", sizeMiB: 100, ramMiB: 100, gpuMiB: 0 }) },
    coordinator: { plan: x => x, acquire: async () => ({ commit() {}, release() {} }), recheck: async () => ({ ok: true }) },
    readSnapshot: async () => ({}),
    onActive: delta => { active += delta; },
  });
  const session = await f.begin({ provider: "starter" });
  assert.equal(session.config.model, "agoragentic-starter");
  assert.equal(active, 1);
  session.release();
  assert.equal(active, 0);
});

test("verification-style library admission never falls back to another model when fallback is disabled", async () => {
  let connected = 0;
  const f = createLocalExecution({
    engine: { current: () => null, connect: async selection => { connected++; return { model: selection.modelId }; } },
    library: { plan: async ({ id }) => ({ modelId: id, modelKey: id, backend: "cpu", sizeMiB: 100, ramMiB: 100, gpuMiB: 0 }) },
    coordinator: { plan: x => x, acquire: async () => { throw new ResourceWaitError("selected model has no resource headroom"); }, recheck: async () => ({ ok: true }) },
    readSnapshot: async () => ({}),
  });
  await assert.rejects(() => f.begin({ provider: "library", model: "selected", resourceFallback: false }), /no resource headroom/);
  assert.equal(connected, 0);
});

test("active lease counter only decrements after a successful connect", async () => {
  const deltas = [];
  const f = harness({ connect: async () => { throw Error("model resource unavailable"); } });
  f.exec = createLocalExecution({ engine: f.engine, library: { plan: async ({ id }) => ({ modelId: id, sizeMiB: 100, backend: "cpu", ramMiB: 100, gpuMiB: 0, reserveMiB: 1 }) }, coordinator: { plan: x => x, acquire: async () => ({ commit() {}, release() {} }), recheck: async () => ({ ok: true }) }, readSnapshot: async () => ({}), onActive: delta => deltas.push(delta) });
  await assert.rejects(() => f.exec.begin({ provider: "library", model: "bad" }), /resource unavailable/);
  assert.deepEqual(deltas, []);
});

test("foreground coordinator resource rejection can fall back to the starter", async () => {
  let attempts = 0;
  const deltas = [];
  const engine = { current: () => null, connect: async selection => ({ model: selection.modelId }) };
  const coordinator = { plan: x => x, acquire: async input => { attempts++; if (input.modelKey === "large") throw new ResourceWaitError("resource headroom unavailable"); return { commit() {}, release() {} }; }, recheck: async () => ({ ok: true }) };
  const exec = createLocalExecution({ engine, library: { plan: async ({ id }) => ({ modelId: id, modelKey: id, sizeMiB: 1000, backend: "cpu", ramMiB: 1000, gpuMiB: 0, reserveMiB: 100 }) }, coordinator, readSnapshot: async () => ({}), onActive: delta => deltas.push(delta) });
  const result = await exec.begin({ provider: "library", model: "large" });
  assert.equal(result.resourceFallback.model, "starter");
  assert.equal(result.config.model, "agoragentic-starter");
  result.release();
  assert.equal(attempts, 3);
  assert.deepEqual(deltas, [1, -1]);
});

test("GPU pressure tries the same model on CPU before the text starter", async () => {
  const planned = [];
  const engine = { current: () => null, connect: async selection => ({ model: selection.modelId, backend: selection.backend }) };
  const coordinator = {
    plan: x => x,
    acquire: async input => {
      if (input.backend === "vulkan") throw new ResourceWaitError("selected GPU headroom is below the model plan");
      return { commit() {}, release() {} };
    },
    recheck: async () => ({ ok: true }),
  };
  const exec = createLocalExecution({ engine, library: { plan: async ({ preferCpu }) => { planned.push(preferCpu); return { modelId: "same-model", sizeMiB: 1000, modelKey: "same-model", backend: preferCpu ? "cpu" : "vulkan", device: preferCpu ? null : "Vulkan1" }; } }, coordinator, readSnapshot: async () => ({}) });
  const result = await exec.begin({ provider: "library", model: "same-model" });
  assert.deepEqual(planned, [false, true]);
  assert.equal(result.config.backend, "cpu");
  result.release();
});

test("starter cannot be selected for a vision turn", async () => {
  const f = harness();
  await assert.rejects(() => f.exec.begin({ provider: "starter" }, { vision: true }), /vision-capable/);
});

test("library resource failure can fall back to the starter but never for vision", async () => {
  let calls = 0;
  const f = harness({ plan: { modelId: "starter", backend: "cpu", ramMiB: 1200, gpuMiB: 0, reserveMiB: 1024 }, connect: async (selection) => { calls++; return { model: selection.modelId }; } });
  f.exec = createLocalExecution({ engine: f.engine, library: { plan: async () => { throw new ResourceWaitError("Available memory is below the estimated model requirement."); } }, coordinator: { plan: x => x, acquire: async () => ({ commit() {}, release() {} }), recheck: async () => ({ ok: true }) }, readSnapshot: async () => ({}) });
  const result = await f.exec.begin({ provider: "library", model: "large" });
  assert.equal(result.resourceFallback.model, "starter"); assert.equal(result.config.model, "agoragentic-starter"); assert.equal(calls, 1);
  await assert.rejects(() => f.exec.begin({ provider: "library", model: "large" }, { vision: true }), /memory/);
});

test("foreground waiters are selected ahead of queued background work", async () => {
  let releaseConnect;
  const gate = new Promise(resolve => { releaseConnect = resolve; });
  const f = harness({ plan: { backend: "cpu", sizeMiB: 1000, ramMiB: 1000, gpuMiB: 0, reserveMiB: 1024 }, connect: async (selection) => { await gate; return { model: selection.modelId }; } });
  const first = f.exec.begin({ provider: "library", model: "first" });
  await new Promise(resolve => setImmediate(resolve));
  const background = f.exec.begin({ provider: "library", model: "background" }, { kind: "background" });
  const foreground = f.exec.begin({ provider: "library", model: "foreground" });
  releaseConnect();
  const a = await first; a.release();
  const b = await foreground; assert.equal(b.config.model, "foreground"); b.release();
  const c = await background; assert.equal(c.config.model, "background"); c.release();
});

test("background resource wait releases the engine so foreground work can proceed", async () => {
  let backgroundAttempts = 0;
  const engine = { current: () => null, connect: async selection => ({ model: selection.modelId }) };
  const coordinator = {
    plan: x => x,
    acquire: async input => {
      if (input.modelKey === "background" && backgroundAttempts++ === 0) throw new ResourceWaitError("resource pressure");
      return { commit() {}, release() {} };
    },
    recheck: async () => ({ ok: true }),
  };
  const exec = createLocalExecution({ engine, library: { plan: async ({ id }) => ({ modelId: id, sizeMiB: 100, modelKey: id, backend: "cpu" }) }, coordinator, readSnapshot: async () => ({}) });
  const background = exec.begin({ provider: "library", model: "background" }, { kind: "background" });
  await new Promise(resolve => setImmediate(resolve));
  const foreground = exec.begin({ provider: "library", model: "foreground" });
  const ready = await foreground;
  assert.equal(ready.config.model, "foreground");
  ready.release();
  const resumed = await background;
  assert.equal(resumed.config.model, "background");
  resumed.release();
});
