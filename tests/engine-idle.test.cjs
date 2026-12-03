"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createEngine } = require("../src/engine.cjs");

test("unloadIfIdle does nothing with no model loaded and respects Always (0)", () => {
  const e = createEngine("nowhere");
  assert.equal(e.unloadIfIdle(1), false);
  e.touch();
  assert.equal(e.unloadIfIdle(0), false);
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agora-engine-idle-"));
  fs.writeFileSync(path.join(root, "llama-server"), "fixture");
  fs.writeFileSync(path.join(root, "starter.gguf"), "fixture");
  return root;
}

test("engine retains offload evidence from either native output stream across long logs", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const output of ["stdout", "stderr"]) {
    let child;
    const spawnImpl = (file, args, options) => {
      assert.deepEqual(options.stdio, ["ignore", "pipe", "pipe"]);
      child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.exitCode = null; child.signalCode = null;
      child.kill = () => { child.exitCode = 0; child.emit("exit", 0, "SIGTERM"); };
      return child;
    };
    const engine = createEngine(root, { platform: "linux", spawnImpl, fetchImpl: async () => {
      child[output].emit("data", Buffer.from("load_tensors: offloaded 25/"));
      child[output === "stdout" ? "stderr" : "stdout"].emit("data", Buffer.from("unrelated stream\n"));
      child[output].emit("data", Buffer.from("25 layers to GPU\n"));
      child[output].emit("data", Buffer.from("later inference log\n".repeat(2000)));
      return { ok: true, json: async () => ({ data: [{ id: "agoragentic-starter" }] }) };
    } });
    const config = await engine.connect();
    assert.equal(config.offload, "25/25", output);
    engine.stop();
  }
});

test("vision engine launch includes a verified projector and keys connections by it", async (t) => {
  const root = fixture();
  const projector = path.join(root, "mmproj.gguf");
  fs.writeFileSync(projector, "projector");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let child, launches = [];
  const spawnImpl = (_file, args) => {
    launches.push(args);
    child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null; child.signalCode = null;
    child.kill = () => { child.exitCode = 0; child.emit("exit", 0, "SIGTERM"); };
    return child;
  };
  const fetchImpl = async (url) => url.endsWith("/v1/models") ? { ok: true, json: async () => ({ data: [{ id: "vision" }] }) } : { ok: false, json: async () => ({}) };
  const engine = createEngine(root, { platform: "linux", spawnImpl, fetchImpl });
  const config = await engine.connect({ modelPath: path.join(root, "starter.gguf"), modelId: "vision", vision: true, projectorPath: projector });
  assert.equal(launches[0].includes("--mmproj"), true);
  assert.equal(launches[0][launches[0].indexOf("--mmproj") + 1], projector);
  assert.equal(config.vision, true);
  assert.equal(config.projectorPath, projector);
  await assert.rejects(engine.connect({ modelPath: path.join(root, "starter.gguf"), modelId: "bad", vision: true, projectorPath: path.join(root, "missing.mmproj") }), /projector/);
  engine.stop();
});

test("public engine switching and unload refuse an active local turn", async (t) => {
  const root = fixture(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let activeCount = 1, child;
  const spawnImpl = () => { child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null; child.signalCode = null; child.kill = () => { child.exitCode = 0; child.emit("exit", 0, "SIGTERM"); }; return child; };
  const engine = createEngine(root, { platform: "linux", activeCount: () => activeCount, spawnImpl, fetchImpl: async (url) => url.endsWith("/v1/models") ? { ok: true, json: async () => ({ data: [{ id: "agoragentic-starter" }] }) } : { ok: false, json: async () => ({}) } });
  activeCount = 0; await engine.connect(); activeCount = 1;
  await assert.rejects(engine.connect({ modelPath: path.join(root, "starter.gguf"), modelId: "other" }), /still using/);
  await assert.rejects(engine.unload(), /still using/);
  activeCount = 0; engine.stop();
});

test("idle unload defers while llama reports an active slot, then unloads after it clears", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let active = true, child;
  const fetchImpl = async (url) => {
    if (url.endsWith("/v1/models")) return { ok: true, json: async () => ({ data: [{ id: "agoragentic-starter" }] }) };
    if (url.endsWith("/slots")) return { ok: true, json: async () => [{ is_processing: active }] };
    throw Error("unexpected engine URL");
  };
  const spawnImpl = () => {
    child = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null; child.signalCode = null;
    child.kill = () => { child.exitCode = 0; child.emit("exit", 0, "SIGTERM"); };
    return child;
  };
  const engine = createEngine(root, { platform: "linux", spawnImpl, fetchImpl });
  await engine.connect();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(await engine.unloadIfIdle(1), false);
  assert.equal(child.exitCode, null, "active inference remains alive");
  active = false;
  assert.equal(await engine.unloadIfIdle(1), true);
  assert.equal(child.exitCode, 0);
});

test("idle unload fails closed when slot inspection is unavailable", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let child;
  const spawnImpl = () => { child = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null; child.signalCode = null; child.kill = () => { child.exitCode = 0; child.emit("exit", 0, "SIGTERM"); }; return child; };
  const engine = createEngine(root, { platform: "linux", spawnImpl, fetchImpl: async (url) => url.endsWith("/v1/models") ? { ok: true, json: async () => ({ data: [{ id: "agoragentic-starter" }] }) } : { ok: false, json: async () => ({}) } });
  await engine.connect();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(await engine.unloadIfIdle(1), false);
  assert.equal(child.exitCode, null);
});

test("idle unload fails closed for empty or unknown slot responses", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let child, slots = [[]];
  const spawnImpl = () => { child = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null; child.signalCode = null; child.kill = () => { child.exitCode = 0; child.emit("exit", 0, "SIGTERM"); }; return child; };
  const engine = createEngine(root, { platform: "linux", spawnImpl, fetchImpl: async (url) => {
    if (url.endsWith("/v1/models")) return { ok: true, json: async () => ({ data: [{ id: "agoragentic-starter" }] }) };
    return { ok: true, json: async () => slots[0] };
  } });
  await engine.connect();
  for (const value of [[], [{}], [{ state: "mystery" }]]) {
    slots[0] = value;
    assert.equal(await engine.unloadIfIdle(1), false, JSON.stringify(value));
    assert.equal(child.exitCode, null);
  }
});

test("public unload fails closed when slot activity is unknown", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let child;
  const spawnImpl = () => { child = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null; child.signalCode = null; child.kill = () => { child.exitCode = 0; child.emit("exit", 0, "SIGTERM"); }; return child; };
  const engine = createEngine(root, { platform: "linux", spawnImpl, fetchImpl: async (url) => {
    if (url.endsWith("/v1/models")) return { ok: true, json: async () => ({ data: [{ id: "agoragentic-starter" }] }) };
    return { ok: true, json: async () => ({ state: "mystery" }) };
  } });
  await engine.connect();
  await assert.rejects(() => engine.unload(), /unknown|processing/);
  assert.equal(child.exitCode, null);
});

test("idle unload rechecks a touch that arrives while slot inspection is pending", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  let child, inspect, releaseSlots;
  const inspectionStarted = new Promise((resolve) => { inspect = resolve; });
  const slotResponse = new Promise((resolve) => { releaseSlots = resolve; });
  const spawnImpl = () => { child = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null; child.signalCode = null; child.kill = () => { child.exitCode = 0; child.emit("exit", 0, "SIGTERM"); }; return child; };
  const engine = createEngine(root, { platform: "linux", spawnImpl, fetchImpl: async (url) => {
    if (url.endsWith("/v1/models")) return { ok: true, json: async () => ({ data: [{ id: "agoragentic-starter" }] }) };
    inspect();
    await slotResponse;
    return { ok: true, json: async () => [{ is_processing: false }] };
  } });
  await engine.connect();
  now += 60000;
  const unloading = engine.unloadIfIdle(60000);
  await inspectionStarted;
  engine.touch();
  // The computer can resume long after the status response was requested.
  now += 60001;
  releaseSlots();
  assert.equal(await unloading, false);
  assert.equal(child.exitCode, null);
});

test("engine unload rechecks the authoritative foreground lease after slot inspection", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let child, releaseSlots, activeCount = 0;
  const slotsReady = new Promise((resolve) => { releaseSlots = resolve; });
  const spawnImpl = () => { child = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null; child.signalCode = null; child.kill = () => { child.exitCode = 0; child.emit("exit", 0, "SIGTERM"); }; return child; };
  const engine = createEngine(root, { platform: "linux", activeCount: () => activeCount, spawnImpl, fetchImpl: async (url) => {
    if (url.endsWith("/v1/models")) return { ok: true, json: async () => ({ data: [{ id: "agoragentic-starter" }] }) };
    await slotsReady;
    return { ok: true, json: async () => [{ is_processing: false }] };
  } });
  await engine.connect();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const unloading = engine.unloadIfIdle(1);
  await new Promise((resolve) => setImmediate(resolve));
  activeCount = 1;
  releaseSlots();
  assert.equal(await unloading, false);
  assert.equal(child.exitCode, null);
});
