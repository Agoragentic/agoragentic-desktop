"use strict";
// Automatic updates, modelled on Linger's desktop updater.
// A release feed serves manifest.json plus manifest.json.sig (base64 Ed25519 over the exact manifest bytes).
// The app verifies the signature with the public key shipped in src/update-public-key.pem, downloads the
// package for this platform, checks its SHA-256 and size, and installs it. On Windows the NSIS setup runs
// silently over the installation and starts Desktop again. On macOS ("app-bundle") the signed .app.tar.gz is swapped in for the
// .app bundle and Desktop relaunches, as in Linger (src/mac-update.cjs). A restart chosen while agents work waits for them.
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

const MAX_MANIFEST = 64 * 1024;
const SHORT_RETRY_MS = 5000;

// Retry-After may contain delta seconds or an HTTP date. Do not guess a
// short delay when the server hasn't provided one.
function retryDelay(header, now) {
  const value = String(header || "").trim();
  if (/^\d+$/.test(value)) {
    const delay = Number(value) * 1000;
    if (Number.isSafeInteger(delay) && delay < 8.64e15 - now) return Math.max(1000, delay);
  }
  if (/[a-z]/i.test(value)) {
    const date = Date.parse(value);
    if (Number.isFinite(date)) return Math.max(1000, date - now);
  }
  return 60000 + Math.floor(Math.random() * 30000);
}
// The bundled local model puts a normal installer over 600 MiB.
const MAX_PACKAGE = 2 ** 31 - 1;
// Package kinds Desktop can install itself. Anything else is offered as a download link.
const INSTALLABLE = new Set(["nsis", "app-bundle"]);
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre = ""] = String(v).split("-");
    return { nums: core.split(".").map((n) => Number(n) || 0), pre };
  };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.nums[i] || 0) !== (y.nums[i] || 0)) return (x.nums[i] || 0) - (y.nums[i] || 0);
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1; // a release outranks its prereleases
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

// Checks shape and signature; returns the parsed manifest or throws.
function verifyManifest(bytes, signatureB64, publicKeyPem) {
  if (!publicKeyPem) throw Error("This build has no update signing key, so it cannot verify updates.");
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_MANIFEST) throw Error("The update manifest is missing or too large.");
  const sig = Buffer.from(String(signatureB64 || "").trim(), "base64");
  let ok = false;
  try { ok = crypto.verify(null, bytes, crypto.createPublicKey(publicKeyPem), sig); } catch {}
  if (!ok) throw Error("The update manifest signature is not valid. The update was not installed.");
  let m;
  try { m = JSON.parse(bytes.toString("utf8")); } catch { throw Error("The update manifest is not readable."); }
  if (m?.schema !== "agoragentic.update.v1" || !VERSION.test(m.version) || !Array.isArray(m.packages))
    throw Error("The update manifest has an unknown format.");
  return m;
}

// Where the signed list lives. A GitHub Releases feed ("https://github.com/<owner>/<repo>/releases"), as Linger
// uses: manifest.json and manifest.json.sig from the latest release (latest/download/), each package from its own
// release (download/desktop-v<version>/<file>), and the release page for people who download by hand. Any other
// https folder holds manifest.json and manifest.json.sig directly.
const GITHUB_RELEASES = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases$/;
const trimFeed = (feed) => String(feed || "").replace(/\/+$/, "");
function feedUrls(feed) {
  const base = trimFeed(feed);
  const dir = GITHUB_RELEASES.test(base) ? base + "/latest/download" : base;
  return { manifest: dir + "/manifest.json", signature: dir + "/manifest.json.sig" };
}
// The feed a build ships with (package.json "agoragentic"): "updateFeed" when set, otherwise the GitHub Releases of
// "releaseRepo" ("owner/repo"), where scripts/publish-release.cjs and the desktop-release workflow publish.
function feedFromConfig(cfg = {}) {
  if (cfg.updateFeed) return trimFeed(cfg.updateFeed);
  const repo = String(cfg.releaseRepo || "").trim();
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? "https://github.com/" + repo + "/releases" : "";
}
function packageUrl(feed, version, file) {
  const base = trimFeed(feed);
  if (base === "https://agoragentic.com/desktop/releases") return base + "/" + version + "/" + file;
  return GITHUB_RELEASES.test(base) ? base + "/download/desktop-v" + version + "/" + file : base + "/" + file;
}
function releasePageUrl(feed, version) {
  const base = trimFeed(feed);
  if (base === "https://agoragentic.com/desktop/releases") return "https://agoragentic.com/desktop/";
  return GITHUB_RELEASES.test(base) ? base + "/tag/desktop-v" + version : null;
}
// electron-builder's NSIS setup in update mode, as Linger's /update /relaunch: --updated skips every question and
// shows only its progress window ("Updating Agoragentic Desktop to …", build/installer.nsh), closes Desktop, then
// relaunches it; --force-run also relaunches when the setup runs silently.
// NSIS must be explicitly silent when launched by the running Desktop
// process. Without /S the installer can wait on an interactive wizard on a
// headless runner and never relaunch the updated app.
const SETUP_ARGS = ["/S", "--updated", "--force-run"];

function packageFor(manifest, platform, arch) {
  const kind = platform === "darwin" ? "app-bundle" : "nsis";
  return (manifest.packages || []).find((p) => p.platform === platform && p.arch === arch && p.kind === kind && /^[0-9a-f]{64}$/.test(p.sha256 || "") &&
    Number.isSafeInteger(p.size) && p.size > 0 && p.size <= MAX_PACKAGE && /^https:\/\//.test(p.url || "")) || null;
}

function createUpdater({
  version, platform = process.platform, arch = process.arch,
  installKind, // "nsis" for the installed Windows app, "app-bundle" for a macOS app in a writable folder; anything else can only point to the download
  getSettings, publicKeyPem, downloadDirectory, fetchImpl = fetch,
  spawnSetup, quit, activeWork = () => 0, notify = () => {}, now = Date.now,
  verifyInstaller = null, // optional: checks the installer's Windows code signature (publisher) before it runs
  waitForRetry = (ms, signal) => require("node:timers/promises").setTimeout(ms, undefined, { signal }),
  updatingCardMs = 1500, pause = (ms) => new Promise((r) => setTimeout(r, ms)), // time for the "Updating" card
  installPackage = null, // "app-bundle": unpacks and checks the downloaded .app.tar.gz and swaps the bundle (see mac-update.cjs)
}) {
  const canInstall = INSTALLABLE.has(installKind) && (installKind !== "app-bundle" || typeof installPackage === "function");
  let state = { kind: "idle" };
  let pending = null; // { version, file, manifest }
  let checking = null;
  let installing = null;
  const listeners = new Set();
  const set = (next) => { state = { ...next, at: new Date(now()).toISOString() }; for (const l of listeners) l(state); };

  let cooldown = null;

  function throttled(until) {
    return Object.assign(Error("The update service is busy (HTTP 429). Try again after " +
      new Date(until).toLocaleString() + "."), { retryAt: until });
  }

  async function fetchUpdate(url, signal, settings, manual) {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const res = await fetchImpl(url, { redirect: "follow", signal });
      if (res.status !== 429) return res;
      const requested = retryDelay(res.headers?.get?.("retry-after"), now());
      const delay = Math.max(requested, attempt >= 2 ? 300000 : 1000 * (2 ** attempt));
      const until = now() + delay;
      cooldown = { feed: settings.feedUrl, until };
      try { await res.body?.cancel(); } catch { /* No error body is needed. */ }
      // Don't hold the UI or the feed timeout open for a long server cooldown.
      if (attempt >= 2 || delay > SHORT_RETRY_MS) throw throttled(until);
      await waitForRetry(delay, signal);
      const current = getSettings();
      if (current.feedUrl !== settings.feedUrl || (!manual && !current.auto))
        throw Error("Update settings changed. Check for updates again.");
      cooldown = null;
    }
  }

  async function matchesPackage(file, pkg) {
    if ((await fsp.stat(file)).size !== pkg.size) return false;
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest("hex") === pkg.sha256;
  }

  async function getBytes(url, max, signal, request, { allowMissing = false } = {}) {
    if (!/^https:\/\//.test(url)) throw Error("Update feeds must use https.");
    const res = await request(url, signal);
    if (allowMissing && res.status === 404) return null;
    if (!res.ok) throw Error("The update feed returned HTTP " + res.status + ".");
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body || []) {
      size += chunk.length;
      if (size > max) throw Error("The update file is larger than expected.");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  }

  async function download(pkg, ver, signal, request) {
    const dir = path.join(downloadDirectory, ver);
    await fsp.mkdir(dir, { recursive: true });
    const name = path.basename(new URL(pkg.url).pathname).replace(/[^\w.-]/g, "_") || (pkg.kind === "app-bundle" ? "update.app.tar.gz" : "update.exe");
    const target = path.join(dir, name);
    if (fs.existsSync(target)) {
      if (await matchesPackage(target, pkg)) return target;
    }
    const res = await request(pkg.url, signal);
    if (!res.ok || !res.body) throw Error("Downloading the update failed (HTTP " + res.status + ").");
    const hash = crypto.createHash("sha256");
    const part = target + ".part";
    let size = 0;
    try {
      const { pipeline } = require("node:stream/promises");
      await pipeline(res.body, async function* (source) {
        for await (const chunk of source) {
          size += chunk.length;
          if (size > pkg.size) throw Error("The update download is larger than its manifest says.");
          hash.update(chunk);
          yield chunk;
        }
      }, fs.createWriteStream(part), { signal });
    } catch (e) {
      await fsp.rm(part, { force: true });
      throw e;
    }
    if (size !== pkg.size || hash.digest("hex") !== pkg.sha256) {
      await fsp.rm(part, { force: true });
      throw Error("The downloaded update does not match its signed checksum. It was deleted.");
    }
    await fsp.rename(part, target);
    return target;
  }

  async function check({ manual = false } = {}) {
    if (installing || state.kind === "installing") return state;
    if (checking) return checking;
    checking = (async () => {
      const s = { ...getSettings() };
      if (!s.feedUrl) { set({ kind: "unconfigured" }); return state; }
      if (!manual && !s.auto) return state;
      // A downloaded update stays ready (the account menu keeps offering Restart to Update) until a newer one arrives.
      const keep = pending && ["ready", "waiting"].includes(state.kind) ? state : null;
      if (keep && !manual) return state;
      if (!keep) set({ kind: "checking" });
      const signal = AbortSignal.timeout(30000);
      try {
        if (cooldown?.feed === s.feedUrl && now() < cooldown.until) throw throttled(cooldown.until);
        const request = (url, signal) => fetchUpdate(url, signal, s, manual);
        const urls = feedUrls(s.feedUrl);
        const bytes = await getBytes(urls.manifest, MAX_MANIFEST, signal, request, { allowMissing: true });
        if (bytes === null) {
          set(keep || { kind: "no-release" });
          return state;
        }
        const sig = (await getBytes(urls.signature, 4096, signal, request)).toString("utf8");
        const m = verifyManifest(bytes, sig, publicKeyPem);
        if (compareVersions(m.version, version) <= 0) { set({ kind: "current", version }); return state; }
        if (keep && compareVersions(m.version, pending.version) <= 0) { set(keep); return state; }
        const pkg = packageFor(m, platform, arch);
        if (!pkg || !canInstall || pkg.kind !== installKind) {
          set({ kind: "available", version: m.version, notes: String(m.notes || "").slice(0, 2000), url: releasePageUrl(s.feedUrl, m.version) || m.releaseUrl || pkg?.url || null });
          return state;
        }
        set({ kind: "downloading", version: m.version });
        const file = await download(pkg, m.version, AbortSignal.timeout(2 * 60 * 60 * 1000), request);
        pending = { version: m.version, file, pkg };
        set({ kind: "ready", version: m.version, notes: String(m.notes || "").slice(0, 2000) });
        notify({ title: "Agoragentic Desktop " + m.version + " is ready", body: "Restart to update. Agents finish their current work first." });
        return state;
      } catch (e) {
        if (keep) set(keep); else set({ kind: "failed", error: e.message, ...(e.retryAt && { retryAt: e.retryAt }) });
        return state;
      }
    })().finally(() => { checking = null; }); // also after the early returns above, or every later check would reuse this one
    return checking;
  }

  async function installNow() {
    if (installing) return installing;
    if (state.kind === "installing") return;
    if (!pending) throw Error("No downloaded update is ready.");
    installing = applyPackage(pending).finally(() => { installing = null; });
    return installing;
  }

  async function applyPackage(record) {
    try {
      if (!await matchesPackage(record.file, record.pkg)) throw Error("checksum differs");
    } catch {
      pending = null;
      set({ kind: "failed", error: "The cached update no longer matches the signed package. Check for updates again." });
      return;
    }
    // A build that names its publisher only runs installers code-signed by that publisher.
    if (verifyInstaller) {
      try { await verifyInstaller(record.file); }
      catch (e) { pending = null; try { fs.rmSync(record.file, { force: true }); } catch {} set({ kind: "failed", error: "The update's code signature didn't match, so it wasn't installed: " + e.message }); return; }
    }
    if (installKind === "app-bundle") {
      // Unpack and check the new app before quitting; a bad signature leaves this version running.
      try { await installPackage(record.file); }
      catch (e) { pending = null; try { fs.rmSync(record.file, { force: true }); } catch {} set({ kind: "failed", error: "The update couldn't be installed: " + e.message }); return; }
      set({ kind: "installing", version: record.version });
      await pause(updatingCardMs);
      await quit();
      return;
    }
    set({ kind: "installing", version: record.version });
    // A moment for the window to show "Updating Agoragentic Desktop" before it closes.
    await pause(updatingCardMs);
    spawnSetup(record.file, [...SETUP_ARGS]);
    await quit();
  }
  async function restartToUpdate() {
    if (!pending) throw Error("No downloaded update is ready.");
    if (activeWork() > 0) { set({ kind: "waiting", version: pending.version }); return state; }
    await installNow();
    return state;
  }
  // Called periodically: a waiting restart proceeds once agent work has finished.
  async function tick() {
    if (state.kind === "waiting" && activeWork() === 0) await installNow();
  }
  function cancelWaiting() {
    if (state.kind === "waiting" && pending) set({ kind: "ready", version: pending.version });
    return state;
  }
  return { check, restartToUpdate, cancelWaiting, tick, status: () => ({ ...state, current: version, ...getSettings(), canInstall, signed: !!publicKeyPem }), onChange: (l) => (listeners.add(l), () => listeners.delete(l)) };
}

module.exports = { createUpdater, retryDelay, verifyManifest, compareVersions, packageFor, feedUrls, feedFromConfig, packageUrl, releasePageUrl, SETUP_ARGS };
