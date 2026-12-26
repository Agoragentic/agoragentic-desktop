"use strict";
// Optional public-page reader. No PATH discovery, persistent browser, or shared profile.
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const VERSION = "0.2.9";
const platforms = {
  "win32-x64": {
    name: "obscura-x86_64-windows-no-render.zip",
    archive: "34fe04b5fea0687a456cfb31b392a6880e1e8931c64dcd688156df14bdcd99bb",
    files: {
      "obscura.exe": "88cc48dd8a9f40fa9061a14ac9d5d67561cb4f57285d455057e6eadbb9b56aa0",
      "vcruntime140.dll": "eb1ee979bf02324712346e5bdbfc59c785388bc50d18cc2688aae4b0734915a0",
      "vcruntime140_1.dll": "a14b4a42a2c6df04d6d53a8340816023d953406f7f3d94996c7cab30c414ff63",
    },
  },
  "darwin-arm64": {
    name: "obscura-aarch64-macos-no-render.tar.gz",
    archive: "b3de912fbe7a890cf1e148d19f3e97133a6fe2f2df7f54e9619d9a92f482777f",
    files: { obscura: "f38b86b84c97e679f20ef814eeb26198bfbd6451fe7a7fcadf4c3049395b012f" },
  },
  "darwin-x64": {
    name: "obscura-x86_64-macos-no-render.tar.gz",
    archive: "5bd8b067e2fabd0989496b91c543f74a1ec00e44499e29018553b0152a69ec11",
    files: { obscura: "71c33661e5b5293e4136121a0fe7095394180ca82ec11d140137ffb7bb2e05b2" },
  },
};
const target = process.platform + "-" + process.arch;
const release = platforms[target];
const executable = process.platform === "win32" ? "obscura.exe" : "obscura";

function isolatedEnv(dir) {
  const env = { HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, APPDATA: dir, TMP: dir, TEMP: dir, TMPDIR: dir, LANG: "en_US.UTF-8" };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  return env;
}

async function verifyRuntime(dir) {
  if (!release || !(await fsp.lstat(dir)).isDirectory()) throw Error("Missing Obscura runtime.");
  const entries = await fsp.readdir(dir);
  if (entries.length !== Object.keys(release.files).length) throw Error("Unexpected Obscura files.");
  for (const [name, digest] of Object.entries(release.files)) {
    const file = path.join(dir, name);
    if (!(await fsp.lstat(file)).isFile()) throw Error("Invalid Obscura runtime.");
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (hash.digest("hex") !== digest) throw Error("Obscura verification failed.");
  }
  return path.join(dir, executable);
}

async function installRuntime(root, signal) {
  if (!release) throw Error("Unsupported Obscura platform.");
  const dir = path.join(root, VERSION + "-" + target);
  let repair = false;
  if (fs.existsSync(dir)) {
    if (!(await fsp.lstat(dir)).isDirectory()) throw Error("Unexpected Obscura location.");
    try { return await verifyRuntime(dir); }
    catch { repair = true; }
  }
  await fsp.mkdir(root, { recursive: true, mode: 0o700 });
  const work = await fsp.mkdtemp(path.join(root, ".setup-"));
  try {
    const archive = path.join(work, release.name);
    const stage = path.join(work, "runtime");
    const timeout = AbortSignal.timeout(180000);
    const bound = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await fetch("https://github.com/h4ckf0r0day/obscura/releases/download/v" + VERSION + "/" + release.name, { signal: bound });
    if (!response.ok || !response.body) throw Error("Obscura download failed.");
    let bytes = 0;
    const hash = crypto.createHash("sha256");
    const check = new Transform({ transform(chunk, encoding, done) {
      bytes += chunk.length;
      if (bytes > 48 * 1024 * 1024) return done(Error("Unexpected archive size."));
      hash.update(chunk);
      done(null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), check, fs.createWriteStream(archive, { flags: "wx" }), { signal: bound });
    if (hash.digest("hex") !== release.archive) throw Error("Obscura archive verification failed.");
    await fsp.mkdir(stage, { mode: 0o700 });
    const tar = process.platform === "win32" ? path.join(process.env.SystemRoot, "System32", "tar.exe") : "/usr/bin/tar";
    await promisify(execFile)(tar, ["-xf", release.name, "-C", "runtime", ...Object.keys(release.files)],
      { cwd: work, env: isolatedEnv(work), windowsHide: true, timeout: 30000, signal: bound });
    await verifyRuntime(stage);
    bound.throwIfAborted();
    // Preserve unexpected contents for inspection. Never delete a previous
    // installation, and leave it in place until the new bytes are verified.
    const previous = path.join(root, ".previous-" + crypto.randomUUID());
    if (repair) await fsp.rename(dir, previous);
    try { await fsp.rename(stage, dir); }
    catch (error) {
      if (repair && !fs.existsSync(dir)) await fsp.rename(previous, dir);
      throw error;
    }
    return path.join(dir, executable);
  } finally {
    await fsp.rm(work, { recursive: true, force: true });
  }
}

function policy(game, level) {
  const reduced = game || level !== "normal";
  return { limit: level === "critical" ? 0 : reduced ? 1 : 2, reduced, timeout: reduced ? 8000 : 15000 };
}

// One short-lived process per read. Reject oversize or incomplete output and
// hold the slot until close, even after a cancellation or timeout.
function fetchHtml(binary, cwd, url, plan, signal, launch = spawn) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const proc = launch(binary, ["fetch", url, "--dump", "html", "--wait-until", "networkidle0",
      "--timeout", String(plan.timeout / 1000), "--obey-robots"], {
      cwd, env: isolatedEnv(cwd), windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks = [];
    let size = 0, failed = false;
    const stop = () => {
      if (!failed) { failed = true; proc.kill("SIGKILL"); }
    };
    proc.once("error", () => { failed = true; });
    proc.stdout.on("error", stop);
    proc.stdout.on("data", chunk => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) stop();
      else chunks.push(chunk);
    });
    proc.once("close", code => {
      signal.removeEventListener("abort", stop);
      if (failed || code !== 0 || signal.aborted || !size) reject(Error("Obscura could not complete the page."));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    if (plan.reduced && proc.pid) {
      try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); }
      catch { /* Priority is advisory. The deadline and concurrency limit still apply. */ }
    }
  });
}

function createObscura({ root, gameMode, memoryLevel, shutdown, verify = verifyRuntime, run = fetchHtml }) {
  const dir = path.join(root, VERSION + "-" + target);
  const jobs = new Set();
  const current = () => policy(gameMode(), memoryLevel());
  let setup, damaged = false;
  function snapshot() {
    return { version: VERSION, supported: !!release, installed: !!release && !damaged && fs.existsSync(path.join(dir, executable)),
      installing: !!setup, running: jobs.size, limit: current().limit };
  }
  function install() {
    if (!setup) setup = installRuntime(root, shutdown)
      .then(() => { damaged = false; })
      .finally(() => { setup = null; });
    return setup;
  }
  function cancel() { for (const task of jobs) task.abort(); }
  async function read(url, signal) {
    const plan = current();
    if (!plan.limit) throw Error("Obscura is waiting for available memory.");
    if (jobs.size >= plan.limit) throw Error("Obscura is busy.");
    const task = new AbortController();
    const bound = AbortSignal.any([task.signal, shutdown, signal, AbortSignal.timeout(plan.timeout)].filter(Boolean));
    bound.throwIfAborted();
    jobs.add(task);
    let work;
    try {
      const binary = await verify(dir).catch(error => { damaged = true; throw error; });
      bound.throwIfAborted();
      work = await fsp.mkdtemp(path.join(root, ".page-"));
      bound.throwIfAborted();
      const fresh = current();
      if (jobs.size > fresh.limit) throw Error("Obscura capacity changed.");
      return await run(binary, work, url, fresh, bound);
    } finally {
      jobs.delete(task);
      if (work) await fsp.rm(work, { recursive: true, force: true });
    }
  }
  return { read, snapshot, install, cancel };
}

module.exports = { createObscura, installRuntime, verifyRuntime, fetchHtml, policy, VERSION };
