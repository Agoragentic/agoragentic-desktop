"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const { createMagnitudeRuntime, artifact } = require("../src/magnitude-runtime.cjs");

function fixture(t, complete = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-mag-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const data = Buffer.from("synthetic release");
  const digest = data => crypto.createHash("sha256").update(data).digest("hex");
  const pin = { bytes: data.length, sha256: digest(data), url: "https://download.invalid" };
  if (complete) {
    pin.target = "test-host";
    pin.engine = { ...pin, url: pin.url + "/engine" };
    pin.manifest = { ...pin.engine, url: pin.url + "/manifest" };
  }
  const modelPath = path.join(directory, "one.gguf");
  fs.writeFileSync(modelPath, "synthetic GGUF");
  fs.writeFileSync(path.join(directory, "not-shared.gguf"), "other");
  const f = { directory, data, pin, launches: 0, imports: 0, empty: [],
    plan: { modelPath, sha256: digest("synthetic GGUF") }, signal: new AbortController().signal };
  const runtime = f.runtime = createMagnitudeRuntime({
    directory, platform: process.platform, folders: { home:directory, local:directory }, pin, stopMs: 20, closed: async port => port === 51111 && !f.lingering, getPort: async () => 51111,
    request: async (url, opts) => {
      if (url === pin.url || url === pin.manifest?.url) return new Response(f.data);
      if (url === pin.engine?.url) return new Response(f.engineData ?? f.data);
      assert.equal(url, "http://127.0.0.1:51111/inference/v1/models");
      assert.equal(opts.redirect, "error");
      f.onListing?.();
      return Response.json({ data: f.imports ? [{ id:"test", reasoning:{ supported_efforts:["none"] } }] : f.empty });
    },
    run: async (exe, args, opts) => {
      if (f.failExtraction && args[0] === "-xzf" && !args[1].endsWith(".icn")) {
        f.failExtraction = false;
        throw Error("synthetic extraction failure");
      }
      if (args[0] === "-xzf" && args[1].endsWith(".icn")) {
        assert.equal(path.basename(args[3]), pin.engine.sha256);
        const catalog = path.join(args[3], "catalog");
        fs.mkdirSync(catalog);
        fs.writeFileSync(path.join(catalog, "model-planner-inputs.bundle"), "synthetic planner");
        return;
      }
      if (args[0] === "-xzf") {
        fs.writeFileSync(path.join(args[3], "magnitude-launcher.exe"), "synthetic launcher");
        fs.writeFileSync(path.join(args[3], process.platform === "win32" ? "magnitude.exe" : "magnitude"), "synthetic executable");
        return;
      }
      assert.deepEqual(args.slice(0, 3), ["models", "folders", "add"]);
      assert.equal(opts.env, f.env);
      f.imports++;
      f.shared = args[3];
      assert.deepEqual(fs.readdirSync(args[3]), ["one.gguf"]);
      assert.equal(fs.statSync(modelPath).ino, fs.statSync(path.join(args[3], "one.gguf")).ino);
    },
    launch: (file, args, opts) => {
      f.launches++;
      assert.ok(file.startsWith(directory));
      if (process.platform === "win32") {
        assert.equal(path.basename(file), "magnitude-launcher.exe");
        assert.equal(fs.readFileSync(path.join(directory, ".magnitude", "cli", "current"), "utf8"), "0.3.29");
      }
      assert.deepEqual(args, ["serve"]);
      const env = f.env = opts.env;
      assert.equal(env.MAGNITUDE_DEV_PORT, "51111");
      assert.ok(env.MAGNITUDE_DEV_DATA_DIR.startsWith(process.platform === "darwin" ? "/private/tmp/ag-mag-" : directory));
      assert.equal(env.GITHUB_TOKEN, undefined);
      assert.equal(env.NODE_OPTIONS, undefined);
      const config = JSON.parse(fs.readFileSync(path.join(env.MAGNITUDE_DEV_DATA_DIR, "config.json")));
      if (complete) {
        const releases = path.join(env.MAGNITUDE_DEV_DATA_DIR, "releases");
        assert.deepEqual(fs.readFileSync(path.join(releases, "manifests", "0.3.29", "magnitude-release.json")), data);
        assert.ok(fs.existsSync(path.join(releases, "artifacts", "0.3.29", pin.target, "icn-base-" + pin.target, pin.engine.sha256, "catalog", "model-planner-inputs.bundle")));
      }
      assert.equal(config.network.enabled, false);
      assert.equal(config.autoDownloadUpdates, false);
      assert.deepEqual(config.providers, {});
      const proc = Object.assign(new EventEmitter(), { pid: 123, exitCode: null });
      proc.kill = signal => {
        (f.stops ??= []).push(signal);
        if (f.ignoreFirst && signal === "SIGTERM") return;
        f.killed = true; proc.exitCode = 0; proc.emit("exit", 0);
      };
      return proc;
    },
  });
  t.after(() => runtime.dispose());
  return f;
}

test("managed releases are pinned for Windows x64 and Apple Silicon only", () => {
  for (const [platform, arch] of [["win32","x64"], ["darwin","arm64"]]) {
    const pin = artifact(platform, arch);
    assert.match(pin.sha256, /^[0-9a-f]{64}$/);
    assert.match(pin.url, /^https:\/\/github.com\/magnitudedev\/magnitude\/releases\/download\//);
    assert.ok(pin.bytes > 1000000);
    assert.match(pin.engine.sha256, /^[0-9a-f]{64}$/);
    assert.equal(pin.manifest.bytes, 10704);
    assert.ok(pin.engine.url.endsWith("magnitude-icn-base-" + pin.target + ".tar.gz"));
  }
  assert.equal(artifact("darwin", "x64"), null);
  assert.equal(artifact("linux", "x64"), null);
});

test("wrong download rejected, same-size altered cache refused and reinstalled over original path", async t => {
  const f = fixture(t);
  f.data = Buffer.alloc(f.pin.bytes);
  await assert.rejects(f.runtime.install(f), /pinned release/);
  assert.equal((await f.runtime.status()).installed, false);
  f.data = Buffer.from("synthetic release");
  await f.runtime.install(f);
  const root = path.join(f.directory,"inference","magnitude");
  const archive = path.join(root,fs.readdirSync(root)[0]);
  fs.writeFileSync(archive, Buffer.alloc(f.pin.bytes));
  await assert.rejects(f.runtime.connect(f.plan, f), /archive changed/);
  assert.equal(f.launches, 0);
  await f.runtime.install(f);
  assert.equal((await f.runtime.status()).corrupt, false);
  assert.deepEqual(fs.readFileSync(archive), f.data);
  assert.equal(fs.readdirSync(root).length, 1);
});

test("failed extraction cleans its owned run and a later attempt can recover", async t => {
  const f = fixture(t);
  const directory = f.directory;
  await f.runtime.install(f);
  f.failExtraction = true;
  await assert.rejects(f.runtime.connect(f.plan, f), /synthetic extraction failure/);
  const root = path.join(directory, "inference", "magnitude");
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith("run-")), []);
  await f.runtime.connect(f.plan, f);
  assert.equal(f.launches, 1);
  assert.equal(fs.readdirSync(root).filter(name => name.startsWith("run-")).length, 1);
  await f.runtime.stop();
  await f.runtime.dispose();
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith("run-")), []);
});

test("disposal keeps a replacement directory and retries only after the original returns", async t => {
  const f = fixture(t);
  await f.runtime.install(f);
  await f.runtime.connect(f.plan, f);
  await f.runtime.stop();
  const root = path.join(f.directory, "inference", "magnitude");
  const dir = path.join(root, fs.readdirSync(root).find(name => name.startsWith("run-")));
  fs.renameSync(dir, dir + "-original");
  fs.mkdirSync(dir);
  try {
    await assert.rejects(f.runtime.dispose(), /extraction path changed/);
    assert.ok(fs.existsSync(dir));
  } finally {
    if (fs.existsSync(dir)) fs.rmdirSync(dir);
    fs.renameSync(dir + "-original", dir);
  }
  await f.runtime.dispose();
  assert.equal(fs.existsSync(dir), false);
});

test("cancel during a live start ends only the owned child and releases its link", async t => {
  const f = fixture(t);
  const ac = new AbortController();
  f.ignoreFirst = true;
  f.onListing = () => ac.abort();
  await f.runtime.install(f);
  const pending = f.runtime.connect(f.plan, { signal: ac.signal });
  const keepAlive = setTimeout(() => {}, 5000);
  try { await assert.rejects(pending, { name:"AbortError" }); } finally { clearTimeout(keepAlive); }
  assert.deepEqual(f.stops, ["SIGTERM","SIGKILL"]);
  assert.equal(f.runtime.current(), null);
  assert.equal(fs.existsSync(f.env.HOME), false);
  assert.equal(fs.statSync(f.plan.modelPath).nlink, 1);
});

test("isolated install, startup, single verified file, warm reuse and cleanup", async t => {
  const f = fixture(t);
  await assert.rejects(f.runtime.connect(f.plan, f), /Install/);
  await f.runtime.install(f);
  assert.equal(f.launches, 0);
  const config = await f.runtime.connect(f.plan, f);
  assert.deepEqual(config, { endpoint: "http://127.0.0.1:51111/inference/v1", model: "test", noReasoning: true });
  assert.equal(await f.runtime.connect(f.plan, f), config);
  assert.equal(f.launches, 1);
  fs.writeFileSync(path.join(f.shared, "metadata"), "synthetic sidecar");
  await f.runtime.stop();
  assert.equal(f.killed, true);
  assert.equal(f.runtime.current(), null);
  assert.equal(fs.existsSync(f.shared), false);
  assert.equal(fs.existsSync(f.env.HOME), false);
  assert.equal(fs.readFileSync(f.plan.modelPath, "utf8"), "synthetic GGUF");
});

test("native engine installation requires the correct ICN and verifies the cache before launch", async t => {
  const f = fixture(t, true);
  f.engineData = Buffer.alloc(f.data.length);
  await assert.rejects(f.runtime.install(f), /pinned release/);
  assert.equal((await f.runtime.status()).installed, false);
  f.engineData = f.data;
  await f.runtime.install(f);
  await f.runtime.connect(f.plan, f);
  await f.runtime.stop();
  const root = path.join(f.directory, "inference", "magnitude");
  fs.writeFileSync(path.join(root, fs.readdirSync(root).find(name => name.endsWith(".icn"))), Buffer.alloc(f.data.length));
  await assert.rejects(f.runtime.connect(f.plan, f), /archive changed/);
  assert.equal(f.launches, 1);
  assert.equal((await f.runtime.status()).corrupt, true);
});

test("cleanup stops if another directory replaces the model share", async t => {
  const f = fixture(t);
  await f.runtime.install(f);
  await f.runtime.connect(f.plan, f);
  const original = f.shared + "-moved";
  fs.renameSync(f.shared, original);
  fs.mkdirSync(f.shared);
  try {
    await assert.rejects(f.runtime.stop(), /folder changed/);
    assert.ok(fs.existsSync(f.shared));
  } finally {
    if (fs.existsSync(f.shared)) fs.rmdirSync(f.shared);
    fs.renameSync(original, f.shared);
  }
  await f.runtime.stop();
  assert.equal(fs.statSync(f.plan.modelPath).nlink, 1);
});

test("an existing Windows CLI profile stays untouched", { skip: process.platform !== "win32" }, async t => {
  const f = fixture(t);
  const other = path.join(f.directory, ".magnitude");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "existing"), "keep");
  await f.runtime.install(f);
  await assert.rejects(f.runtime.connect(f.plan, f), /existing|already has/);
  assert.equal(f.launches, 0);
  assert.deepEqual(fs.readdirSync(other), ["existing"]);
  assert.equal(fs.readFileSync(path.join(other, "existing"), "utf8"), "keep");
});

test("a lingering service blocks a clean stop until the private listener is gone", async t => {
  const f = fixture(t);
  await f.runtime.install(f);
  await f.runtime.connect(f.plan, f);
  f.lingering = true;
  try {
    await assert.rejects(f.runtime.stop(), /private Magnitude service/);
    assert.equal(f.runtime.current(), null);
    assert.equal(fs.existsSync(f.shared), true);
  } finally { f.lingering = false; }
  await f.runtime.stop();
  assert.equal(fs.existsSync(f.shared), false);
});

test("unexpected models or canceled starts never expose a route", async t => {
  const f = fixture(t);
  await f.runtime.install(f);
  await assert.rejects(f.runtime.connect(f.plan, {signal: AbortSignal.abort()}), {name: "AbortError"});
  await assert.rejects(f.runtime.connect({...f.plan, vision:true}, f), /text model/);
  assert.equal(f.launches, 0);
  f.empty.push({ id:"unrelated" });
  await assert.rejects(f.runtime.connect(f.plan, f), /isolated/);
  assert.equal(f.killed, true);
  assert.equal(f.imports, 0);
  assert.equal(f.runtime.current(), null);
});
