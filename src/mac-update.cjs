"use strict";
// Installs a downloaded macOS update (package kind "app-bundle"), the way Linger's desktop updater does:
// the release's .app.tar.gz is unpacked with /usr/bin/tar (which keeps the symlinks and code signatures inside the
// bundle) into a staging folder beside the installed app, so the swap is two renames on one volume. The running
// process keeps its open files, so the bundle can be renamed under it; a failed second rename puts the old bundle
// back. The caller then relaunches. The updater has already checked the archive against the Ed25519-signed manifest
// (SHA-256 and size). In addition, when package.json names "agoragentic.updateTeamId", the new app must carry a valid
// Developer ID signature from that team and pass Gatekeeper (notarized) before anything is swapped.
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { parseCodesign } = require("./platform.cjs");

const STAGED_PREFIX = ".agoragentic-update-";
const OLD_PREFIX = ".agoragentic-previous-";

function createMacInstaller({ bundlePath, teamId = "", execFileImpl = execFile, fsImpl = fs, now = Date.now }) {
  if (!bundlePath || !/\.app$/.test(bundlePath)) throw Error("Desktop isn't running from an app bundle.");
  const parent = path.dirname(bundlePath), name = path.basename(bundlePath);
  const run = (cmd, args) => new Promise((resolve, reject) =>
    execFileImpl(cmd, args, { timeout: 180000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) =>
      error ? reject(Object.assign(error, { stderr: String(stderr || "") })) : resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") })));

  // Unpacks and checks the update next to the installed app; returns the staged .app.
  async function stage(archive) {
    const dir = path.join(parent, STAGED_PREFIX + now());
    fsImpl.rmSync(dir, { recursive: true, force: true });
    fsImpl.mkdirSync(dir, { recursive: true });
    try {
      try { await run("/usr/bin/tar", ["-xzf", archive, "-C", dir]); }
      catch { throw Error("the update archive couldn't be unpacked"); }
      const app = path.join(dir, name);
      if (!fsImpl.statSync(app, { throwIfNoEntry: false })?.isDirectory()) throw Error("the update archive doesn't hold " + name);
      if (teamId) {
        try { await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]); }
        catch { throw Error("the new app's code signature is not valid"); }
        const info = await run("/usr/bin/codesign", ["-dv", "--verbose=4", app]).catch(() => ({ stderr: "", stdout: "" }));
        const signer = parseCodesign(info.stderr + "\n" + info.stdout);
        if (signer.teamId !== teamId) throw Error("signed by team " + (signer.teamId || "none") + ", not " + teamId);
        try { await run("/usr/sbin/spctl", ["--assess", "--type", "execute", app]); }
        catch { throw Error("macOS Gatekeeper rejected the new app (it may not be notarized)"); }
      }
      return app;
    } catch (error) {
      fsImpl.rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }
  // Swaps the staged app in; on failure the old bundle goes back.
  function swap(staged) {
    const old = path.join(parent, OLD_PREFIX + now());
    fsImpl.renameSync(bundlePath, old);
    try { fsImpl.renameSync(staged, bundlePath); }
    catch (error) { fsImpl.renameSync(old, bundlePath); throw Error("the new app couldn't be moved into place: " + error.message); }
    fsImpl.rmSync(path.dirname(staged), { recursive: true, force: true });
    fsImpl.rmSync(old, { recursive: true, force: true });
  }
  async function install(archive) {
    const staged = await stage(archive);
    swap(staged);
    return bundlePath;
  }
  // Leftovers from an earlier update (a replaced bundle, an unused stage), removed at startup.
  function cleanup() {
    let removed = 0;
    try {
      for (const entry of fsImpl.readdirSync(parent))
        if (entry.startsWith(STAGED_PREFIX) || entry.startsWith(OLD_PREFIX)) { fsImpl.rmSync(path.join(parent, entry), { recursive: true, force: true }); removed++; }
    } catch {}
    return removed;
  }
  return { stage, swap, install, cleanup };
}

module.exports = { createMacInstaller, STAGED_PREFIX, OLD_PREFIX };
