"use strict";
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const net = require("node:net");
const crypto = require("node:crypto");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { pipeline } = require("node:stream/promises");
const { setTimeout: sleep } = require("node:timers/promises");
const { serverProbeOptions } = require("./desktop-runtimes.cjs");
const VERSION = "0.3.29";
const releases = {
  "win32-x64": ["windows-x64-msvc", "5d0e97f4f5d84a8446fdb19e9e74db0899b579e6da10dac297fb72e996884ba3", 96362553],
  "darwin-arm64": ["darwin-arm64", "01e4b0ccdb084f6811437b2d4cd151afa7d5607910fcd81e2a9f3c03e1628a3b", 67740653],
};

const engines = {
  "windows-x64-msvc": ["f864aa45c5d3978250333bdd610240a47b99e26922dc2a1d1d8cc08c53591d25", 177903884],
  "darwin-arm64": ["aa56633a93b2abad3b36ab34a8411ae44eabf3a530b9dfe9157f9be1805c7eac", 115567343],
};

function artifact(platform, arch) {
  const row = releases[platform + "-" + arch];
  if (!row) return null;
  const [target, sha256, bytes] = row;
  const base = "https://github.com/magnitudedev/magnitude/releases/download/%40magnitudedev/cli%40" + VERSION + "/";
  const [engineHash, engineBytes] = engines[target];
  return { sha256, bytes, url: base + "magnitude-cli-only-" + target + ".tar.gz", target,
    manifest: { url: base + "magnitude-release.json", bytes: 10704, sha256: "35cdf88a1ef1e9c2981297212b8a540f0c69dba9faa0170af4c4856badd1fe00" },
    engine: { url: base + "magnitude-icn-base-" + target + ".tar.gz", bytes: engineBytes, sha256: engineHash } };
}

async function download(pin, dest, signal, request) {
  const result = await request(pin.url, { signal, credentials: "omit" });
  if (!result.ok || !result.body) throw Error("Could not download Magnitude from GitHub.");
  const hash = crypto.createHash("sha256");
  let size = 0;
  await pipeline(result.body, async function* (chunks) {
    for await (const chunk of chunks) {
      size += chunk.length;
      if (size > pin.bytes) throw Error("Unexpected Magnitude download size.");
      hash.update(chunk);
      yield chunk;
    }
  }, fs.createWriteStream(dest, { flags: "wx", mode: 0o600 }), { signal });
  if (size !== pin.bytes || hash.digest("hex") !== pin.sha256)
    throw Error("Magnitude download did not match the pinned release.");
}

function privatePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => port === 10100 ? reject(Error("Please retry with a private port.")) : resolve(port));
    });
  });
}

// The CLI can delegate inference to a service. Never signal by port or
// process name. Retain ownership of the private files until it unbinds.
function portClosed(port) {
  return new Promise(resolve => {
    const conn = net.createConnection({ host: "127.0.0.1", port });
    const finish = closed => { conn.destroy(); resolve(closed); };
    conn.once("connect", () => finish(false));
    conn.once("error", error => finish(error.code === "ECONNREFUSED"));
    conn.setTimeout(300, () => finish(false));
  });
}

// Verified against the CLI's resolveApplicationProfile at c35c937. Do not
// inherit provider tokens, electron flags, proxy settings or a user's CLI home.
function environment(home, port) {
  const env = {};
  for (const name of ["SystemRoot", "WINDIR", "ComSpec", "PATH", "PATHEXT", "LANG", "LC_ALL", "PROCESSOR_ARCHITECTURE"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return { ...env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
    XDG_CACHE_HOME: home, XDG_CONFIG_HOME: home, TEMP: home, TMP: home, TMPDIR: home,
    MAGNITUDE_DEV_DATA_DIR: path.join(home, ".magnitude"), MAGNITUDE_DEV_PORT: String(port),
    MAGNITUDE_DESKTOP_STATE_DIR: path.join(home, "state") };
}

// Upstream's Windows foreground launcher contains the whole service tree in
// a Job Object. It resolves the CLI through the real user's Known Folder,
// even with an isolated HOME. Make a temporary pointer only in a NEW folder.
// Never adopt, replace or remove an existing installation, link or profile.
async function prepareWindowsLauncher(file, { home, local }) {
  const conflict = () => Error("Magnitude already has a user profile or installation. Use Find local model servers instead.");
  const existing = path.join(local, "Programs", "Magnitude", "resources", "magnitude.exe");
  const absent = err => { if (err.code !== "ENOENT") throw err; };
  if (await fsp.lstat(existing).catch(absent)) throw conflict();
  const payload = path.dirname(file);
  const cliRoot = path.dirname(payload);
  const launcher = path.join(payload, "magnitude-launcher.exe");
  if (!(await fsp.lstat(launcher)).isFile()) throw Error("Magnitude launcher is missing.");
  const profile = path.join(home, ".magnitude");
  try { await fsp.mkdir(profile, { mode: 0o700 }); }
  catch (error) { if (error.code === "EEXIST") throw conflict(); throw error; }
  const pointer = path.join(profile, "cli");
  try {
    await fsp.symlink(cliRoot, pointer, "junction");
  } catch (error) {
    await fsp.rmdir(profile).catch(() => {});
    throw error;
  }
  return { launcher, async release() {
    const info = await fsp.lstat(pointer).catch(absent);
    if (!info) return;
    if (!info.isSymbolicLink() || await fsp.realpath(pointer) !== await fsp.realpath(cliRoot))
      throw Error("Magnitude launcher path changed. Close Desktop and check the CLI installation.");
    await fsp.unlink(pointer);
    await fsp.rmdir(profile).catch(error => { if (error.code !== "ENOTEMPTY") throw error; });
  } };
}

function createMagnitudeRuntime({ directory, platform = process.platform, arch = process.arch,
  request = fetch, run = promisify(execFile), launch = spawn, getPort = privatePort, pin = artifact(platform, arch), stopMs = 4000, closed = portClosed,
  folders = { home: require("node:os").homedir(), local: process.env.LOCALAPPDATA }, onDiagnostic } = {}) {
  const root = path.join(directory, "inference", "magnitude");
  const archive = path.join(root, VERSION + "-" + platform + "-" + arch + ".tgz");
  const payloads = pin ? [[pin, archive]] : [];
  if (pin?.engine) payloads.push([pin.manifest, archive + ".json"], [pin.engine, archive + ".icn"]);
  const tar = platform === "win32" ? path.join(process.env.SystemRoot, "System32", "tar.exe") : "/usr/bin/tar";
  let session, binary, extracting, extractingIdentity, stopping, starting, closing;
  let invalid = false;
  const status = async () => {
    const files = await Promise.all(payloads.map(([, file]) => fsp.lstat(file).catch(() => null)));
    const corrupt = invalid || files.some((file, i) => file && (!file.isFile() || file.size !== payloads[i][0].bytes));
    return { supported: !!pin, installed: !!pin && files.every(Boolean) && !corrupt, corrupt, windows: platform === "win32" };
  };
  async function install({ signal }) {
    if (!pin) throw Error("Magnitude requires Windows x64 or Apple silicon.");
    await fsp.mkdir(root, { recursive: true, mode: 0o700 });
    signal = AbortSignal.any([signal, AbortSignal.timeout(600000)]);
    for (const [spec, file] of payloads) {
      const temp = path.join(root, crypto.randomUUID() + ".part");
      try {
        await download(spec, temp, signal, request);
        signal.throwIfAborted();
        await fsp.rename(temp, file);
      } finally { await fsp.rm(temp, { force: true }); }
    }
    invalid = false;
  }
  async function verify(spec, file, signal) {
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
    if (hash.digest("hex") !== spec.sha256) { invalid = true; throw Error("Reinstall Magnitude. Its archive changed."); }
  }
  // Seed the pinned CLI's release cache in the private profile. A CLI-only
  // install otherwise downloads ICN during the first request of every session.
  async function stageEngine(dataDir, signal) {
    if (!pin.engine) return;
    const [manifest, engine] = payloads.slice(1);
    await verify(...manifest, signal);
    await verify(...engine, signal);
    const manifestDir = path.join(dataDir, "releases", "manifests", VERSION);
    const dir = path.join(dataDir, "releases", "artifacts", VERSION, pin.target, "icn-base-" + pin.target, pin.engine.sha256);
    await fsp.mkdir(manifestDir, { recursive: true, mode: 0o700 });
    await fsp.copyFile(manifest[1], path.join(manifestDir, "magnitude-release.json"), fs.constants.COPYFILE_EXCL);
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    await run(tar, ["-xzf", engine[1], "-C", dir], { windowsHide: true, timeout: 120000, signal });
    if (!(await fsp.lstat(path.join(dir, "catalog", "model-planner-inputs.bundle"))).isFile())
      throw Error("Magnitude inference files are missing.");
  }
  // Never search PATH for a CLI.
  async function extract(signal) {
    if (binary) return binary;
    if (extracting) {
      try {
        await cleanupExtraction(extracting, extractingIdentity);
        extracting = extractingIdentity = null;
      } catch (error) {
        throw Error("Magnitude extraction cleanup is still pending. Close Desktop and retry.", { cause: error });
      }
    }
    const state = await status();
    if (state.corrupt) throw Error("Reinstall Magnitude. Its archive changed.");
    if (!state.installed) throw Error("Install Magnitude first.");
    await verify(pin, archive, signal);
    const candidate = await fsp.mkdtemp(path.join(root, "run-"));
    extracting = candidate;
    try {
      extractingIdentity = await fsp.lstat(candidate, { bigint: true });
      const dir = path.join(candidate, "cli", VERSION);
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      await run(tar, ["-xzf", archive, "-C", dir], { windowsHide: true, timeout: 120000, signal });
      const file = path.join(dir, platform === "win32" ? "magnitude.exe" : "magnitude");
      if (!(await fsp.lstat(file)).isFile()) throw Error("Missing Magnitude executable.");
      const currentPath = path.join(candidate, "cli", "current");
      if (platform === "win32") await fsp.writeFile(currentPath, VERSION, { flag: "wx" });
      else await fsp.symlink(VERSION, currentPath);
      binary = file;
      return file;
    } catch (error) {
      try {
        await cleanupExtraction(candidate, extractingIdentity);
        extracting = extractingIdentity = null;
      } catch (cleanupError) {
        // Retain the owned path so a later attempt cannot orphan or overwrite it.
        extracting = candidate;
        throw Error("Magnitude extraction failed and its cleanup is pending.", { cause: cleanupError });
      }
      throw error;
    }
  }
  async function cleanupExtraction(candidate, identity) {
    const info = await fsp.lstat(candidate, { bigint: true }).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!info) return;
    if (!info.isDirectory() || !identity || info.dev !== identity.dev || info.ino !== identity.ino)
      throw Error("Magnitude extraction path changed. Cleanup paused.");
    await fsp.rm(candidate, { recursive: true, force: true, maxRetries: 3 });
  }
  const current = () => session?.ready && session.child?.exitCode === null && !session.child.signalCode ? session.config : null;
  function stop() {
    if (!stopping) stopping = stopOwned().finally(() => { stopping = null; });
    return stopping;
  }
  async function stopOwned() {
    const item = session;
    if (!item) return;
    item.ready = false;
    const proc = item.child;
    if (proc && proc.exitCode === null && !proc.signalCode && proc.pid) {
      for (const signal of ["SIGTERM", "SIGKILL"]) {
        proc.kill(signal);
        await Promise.race([item.exited, sleep(stopMs, null, { ref: false })]);
        if (proc.exitCode !== null || proc.signalCode) break;
      }
      if (proc.exitCode === null && !proc.signalCode) {
        // Keep ownership until exit. Never remove a running service's profile.
        item.exited.then(() => { if (session === item) void stop().catch(() => {}); });
        throw Error("Waiting for the private Magnitude runtime to exit.");
      }
    }
    if (proc?.pid) {
      const until = Date.now() + stopMs;
      while (!await closed(item.port)) {
        if (Date.now() >= until) throw Error("Waiting for the private Magnitude service to close.");
        await sleep(100);
      }
    }
    await item.command?.release();
    // Only the new directories made for this invocation. The model itself is
    // never copied, modified, moved or removed from the library.
    if (item.shared) {
      // Magnitude can add sidecars beside the link. Never clean a directory
      // that was swapped out while the service ran.
      const info = await fsp.lstat(item.shared, { bigint: true }).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (info) {
        if (!info.isDirectory() || info.dev !== item.identity?.dev || info.ino !== item.identity?.ino)
          throw Error("Magnitude staging folder changed. Cleanup paused.");
        await fsp.rm(item.shared, { recursive: true, force: true, maxRetries: 3 });
      }
    }
    if (item.home) await fsp.rm(item.home, { recursive: true, force: true, maxRetries: 3 });
    if (item === session) session = null;
  }
  async function dispose() {
    closing = true;
    if (starting) await starting.catch(() => {});
    await stop();
    if (extracting) await cleanupExtraction(extracting, extractingIdentity);
    extracting = extractingIdentity = binary = null;
  }
  function connect(plan, options = {}) {
    if (starting || closing) return Promise.reject(Error("Magnitude is busy or closing."));
    starting = start(plan, options).finally(() => { starting = null; });
    return starting;
  }
  async function start(plan, { signal }) {
    if (!pin || !path.isAbsolute(plan.modelPath || "") || !/\.gguf$/i.test(plan.modelPath) ||
        !/^[a-f0-9]{64}$/.test(plan.sha256) || plan.vision || plan.gameMode)
      throw Error("Magnitude needs a verified local text model.");
    signal = AbortSignal.any([signal || new AbortController().signal, AbortSignal.timeout(180000)]);
    signal.throwIfAborted();
    if (current() && session.sha256 === plan.sha256) return current();
    await stop();
    const file = await extract(signal);
    const port = await getPort();
    signal.throwIfAborted();
    const item = session = { sha256: plan.sha256, port };
    try {
      // Darwin control sockets must fit the system's short Unix path limit.
      const prefix = platform === "darwin" ? "/private/tmp/ag-mag-" : path.join(root, "profile-");
      item.home = await fsp.mkdtemp(prefix);
      const env = environment(item.home, port);
      await fsp.mkdir(env.MAGNITUDE_DEV_DATA_DIR, { mode: 0o700 });
      await stageEngine(env.MAGNITUDE_DEV_DATA_DIR, signal);
      await fsp.writeFile(path.join(env.MAGNITUDE_DEV_DATA_DIR, "config.json"), JSON.stringify({
        pinnedVersion: VERSION, autoDownloadUpdates: false, network: { enabled: false },
        modelsDirectory: path.join(item.home, "models"), providers: {},
      }), { flag: "wx", mode: 0o600 });
      // The CLI watches a folder. Expose a single verified file through a
      // same-volume link and refuse filesystems that cannot isolate the model.
      item.shared = await fsp.mkdtemp(path.join(path.dirname(plan.modelPath), ".desktop-inference-"));
      item.identity = await fsp.lstat(item.shared, { bigint: true });
      const link = path.join(item.shared, path.basename(plan.modelPath));
      await fsp.link(plan.modelPath, link);
      signal.throwIfAborted();
      const options = { env, cwd: item.home, windowsHide: true };
      if (platform === "win32") item.command = await prepareWindowsLauncher(file, folders);
      signal.throwIfAborted();
      const proc = item.child = launch(item.command?.launcher || file, ["serve"], {
        ...options, stdio: onDiagnostic ? ["ignore","ignore","pipe"] : "ignore",
      });
      if (onDiagnostic) proc.stderr.on("data", onDiagnostic);
      item.exited = new Promise(resolve => { proc.once("exit", resolve); proc.once("error", resolve); });
      const endpoint = "http://127.0.0.1:" + port + "/inference/v1";
      async function listing() {
        for (;;) {
          signal.throwIfAborted();
          if (!proc.pid || proc.exitCode !== null || proc.signalCode) throw Error("Magnitude exited during startup.");
          try {
            const response = await request(endpoint + "/models", {
              redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
            });
            if (response.ok) {
              const result = await response.json();
              if (Array.isArray(result.data)) return result;
            }
          } catch { /* The service may still be initializing. */ }
          await sleep(300, null, { signal });
        }
      }
      if ((await listing()).data.length) throw Error("Expected a clean Magnitude profile.");
      await item.command?.release();
      item.command = null;
      signal.throwIfAborted();
      await run(file, ["models", "folders", "add", item.shared, "--json"], { ...options, signal, timeout: 30000 });
      let result;
      for (let i = 0; i < 60; i++) {
        result = await listing();
        if (result.data.length) break;
        await sleep(500, null, { signal });
      }
      signal.throwIfAborted();
      const model = result.data[0]?.id;
      if (result.data.length !== 1 || typeof model !== "string" || !model.trim() || model.length > 512)
        throw Error("Magnitude could not identify this model on its own. Keep using the built-in engine.");
      item.config = { endpoint, model, noReasoning: serverProbeOptions(endpoint, model, result).reasoning_effort === "none" };
      item.ready = true;
      if (!current()) throw Error("Magnitude stopped.");
      return item.config;
    } catch (error) {
      await stop();
      if (signal.aborted) signal.throwIfAborted();
      if (invalid || error.message.startsWith("Magnitude already has")) throw error;
      throw Error("Could not start an isolated Magnitude session. " +
        (error.code === "EXDEV" || error.code === "EPERM" ? "Choose a writable library with hard link support." :
          error.message?.startsWith("Magnitude ") ? error.message : "Check that the model is supported."));
    }
  }
  return { status, install, current, connect, stop, dispose };
}

module.exports = { createMagnitudeRuntime, VERSION, artifact, environment, download };
