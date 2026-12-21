"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createFamilySupervisor } = require("../src/family-supervisor.cjs");

function temp() { return fs.mkdtempSync(path.join(os.tmpdir(), "desktop-family-supervisor-")); }

test("local supervisor uses Electron run-as-node, minimal env, IPC and an ephemeral token", async () => {
  const dir = temp();
  const runtime = path.join(dir, "agent-os-local-runtime.mjs");
  fs.writeFileSync(runtime, "// synthetic installed runtime");
  let spawned;
  const child = new EventEmitter(); child.connected = true; child.send = message => { if (message.type === "family-shutdown") setImmediate(() => child.emit("exit", 0, null)); }; child.kill = () => setImmediate(() => child.emit("exit", 0, null));
  const supervisor = createFamilySupervisor({ runtimePath: runtime, ownerDirectory: path.join(dir, "owner"), execPath: "electron.exe", spawnImpl: (file, args, options) => { spawned = { file, args, options }; return child; } });
  const ready = supervisor.start();
  assert.equal(spawned.file, "electron.exe");
  assert.deepEqual(spawned.args, [runtime, "family", "supervise", path.join(dir, "owner")]);
  assert.equal(spawned.options.shell, false);
  assert.equal(spawned.options.stdio[3], "ipc");
  assert.equal(spawned.options.env.ELECTRON_RUN_AS_NODE, "1");
  assert.match(spawned.options.env.AGORAGENTIC_FAMILY_TOKEN, /^[A-Za-z0-9_-]{32,128}$/);
  child.emit("message", { type: "family-ready", port: 47832 });
  const status = await ready;
  assert.equal(status.state, "running");
  assert.equal(status.origin, "http://127.0.0.1:47832");
  await supervisor.stop();
  assert.equal(supervisor.status().state, "stopped");
});

test("invalid runtime paths are rejected before launch", async () => {
  const supervisor = createFamilySupervisor({ runtimePath: "relative/agent-os-local-runtime.mjs", ownerDirectory: temp() });
  assert.match(supervisor.status().lastError, /AGORAGENTIC_FAMILY_RUNTIME/);
  await assert.rejects(() => supervisor.start(), /Local family runtime is not configured/);
});

test("valid external bearer mode remains available without a local runtime", () => {
  const supervisor = createFamilySupervisor({ externalToken: "e".repeat(32), ownerDirectory: temp() });
  assert.deepEqual(supervisor.status(), { mode: "external", state: "external", active: true, origin: "http://127.0.0.1:47831", runtimeConfigured: false, lastError: null });
});

test("failed launch can be retried and only the current child may set the service origin", async () => {
  const dir = temp(), runtimePath = path.join(dir, "agent-os-local-runtime.mjs");
  fs.writeFileSync(runtimePath, "// synthetic installed runtime");
  const children = [];
  const supervisor = createFamilySupervisor({ runtimePath, ownerDirectory: dir, spawnImpl() {
    const child = new EventEmitter();
    child.connected = true;
    child.send = () => setImmediate(() => child.emit("exit", 0));
    children.push(child);
    return child;
  } });
  const first = supervisor.start();
  children[0].emit("error", Error("synthetic host detail"));
  await assert.rejects(first, /process error/);
  assert.equal(supervisor.status().active, false);
  const second = supervisor.start();
  children[0].emit("message", { type: "family-ready", port: 9999 });
  assert.equal(supervisor.status().active, false);
  children[1].emit("message", { type: "family-ready", port: 41234 });
  await second;
  children[1].emit("message", { type: "family-ready", port: 1234 });
  assert.equal(supervisor.status().origin, "http://127.0.0.1:41234");
  const stopped = supervisor.stop();
  assert.equal(supervisor.status().active, false);
  await stopped;
  assert.equal(supervisor.status().state, "stopped");
  const third = supervisor.start();
  const cancelled = assert.rejects(third, /cancelled/);
  const stop = supervisor.stop();
  children[2].emit("message", { type: "family-ready", port: 9999 });
  assert.equal(supervisor.status().active, false);
  await Promise.all([cancelled, stop]);
});

test("an external owner connection cannot be replaced by a renderer startup command", async () => {
  const dir = temp(), runtimePath = path.join(dir, "agent-os-local-runtime.mjs");
  fs.writeFileSync(runtimePath, "// synthetic installed runtime");
  const supervisor = createFamilySupervisor({ externalToken: "e".repeat(32), runtimePath, ownerDirectory: dir });
  await assert.rejects(supervisor.start(), /not configured/);
  assert.equal(supervisor.status().mode, "external");
});

test("close is single-flight, bounded, and prevents a new managed worker", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = temp(), runtimePath = path.join(dir, "agent-os-local-runtime.mjs");
  fs.writeFileSync(runtimePath, "// synthetic installed runtime");
  const child = new EventEmitter();
  child.connected = true;
  let killCalls = 0;
  child.send = () => {};
  child.kill = () => {
    killCalls += 1;
  };
  const supervisor = createFamilySupervisor({
    runtimePath,
    ownerDirectory: dir,
    spawnImpl: () => child,
  });
  const started = supervisor.start();
  child.emit("message", { type: "family-ready", port: 41235 });
  await started;
  const first = supervisor.close();
  const second = supervisor.close();
  t.mock.timers.tick(4999);
  assert.equal(killCalls, 0);
  t.mock.timers.tick(1);
  assert.equal(supervisor.status().state, "stopping");
  child.emit("exit", null, "SIGTERM");
  await Promise.all([first, second]);
  assert.equal(killCalls, 1);
  assert.equal(supervisor.status().state, "stopped");
  await assert.rejects(supervisor.start(), /shutting down/);

  const stubborn = new EventEmitter();
  stubborn.connected = true;
  let stubbornKills = 0;
  stubborn.send = () => {};
  stubborn.kill = () => { stubbornKills += 1; };
  const unknown = createFamilySupervisor({
    runtimePath,
    ownerDirectory: dir,
    spawnImpl: () => stubborn,
  });
  const unknownStart = unknown.start();
  stubborn.emit("message", { type: "family-ready", port: 41236 });
  await unknownStart;
  const timedOut = assert.rejects(unknown.close(), /Could not confirm supervisor shutdown/);
  stubborn.emit("close", null, "SIGTERM");
  t.mock.timers.tick(10000);
  await timedOut;
  assert.equal(stubbornKills, 1);
});

test("a failed spawn during quit cannot leave shutdown pending", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = temp(), runtimePath = path.join(dir, "agent-os-local-runtime.mjs");
  fs.writeFileSync(runtimePath, "// synthetic installed runtime");
  const child = new EventEmitter();
  const supervisor = createFamilySupervisor({ runtimePath, ownerDirectory: dir, spawnImpl: () => child });
  const starting = assert.rejects(supervisor.start(), /process error/);
  const stopping = assert.rejects(supervisor.close(), /Could not confirm supervisor shutdown/);
  child.emit("error", Error("synthetic failed spawn"));
  child.emit("close", -1);
  t.mock.timers.tick(10000);
  await Promise.all([starting, stopping]);
  assert.equal(supervisor.status().active, false);
  await assert.rejects(supervisor.start(), /shutting down/);
});
