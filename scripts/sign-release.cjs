"use strict";
// After packaging: writes the signed update files for this version, ready to upload to your release feed.
//   node scripts/sign-release.cjs --key <your-private-update-key.pem> [--notes "What's new"]
// Reads the feed, the Windows publisher and the Apple Team ID from package.json "agoragentic", and collects every
// package of this version found in release/:
//   Agoragentic-Desktop-<version>-Windows-Setup.exe   (npm run package:win, on Windows)
//   Agoragentic-Desktop-<version>-macos-arm64.app.tar.gz   (npm run package:mac, on a Mac)
//   Agoragentic-Desktop-<version>-macos-x64.app.tar.gz     (only if you also build for Intel)
// Build on each computer, copy the packages into one release/ folder (the one beside your update key), then run this.
// Signatures are checked where this computer can check them: Authenticode on Windows, codesign and Gatekeeper on a
// Mac. package-mac.sh already checked the Mac archives' signatures and notarization when it built them.
// Writes release/update-<version>/ with manifest.json, manifest.json.sig and the packages. Upload that folder's files
// to the feed address; installed copies of Desktop pick the update up within six hours.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { releaseArtifact, parseCodesign } = require("../src/platform.cjs");
const { packageUrl, feedFromConfig } = require("../src/updater.cjs");

const root = path.resolve(__dirname, "..");
const pkg = require("../package.json");
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, a) => (v.startsWith("--") ? [...acc, [v.slice(2), a[i + 1]]] : acc), []));
const fail = (msg) => { console.error(msg); process.exit(1); };

const feed = String(args.feed || process.env.AGORAGENTIC_RELEASE_FEED || feedFromConfig(pkg.agoragentic || {})).replace(/\/+$/, "");
const packageFeed = args.site ? feed + "/" + pkg.version : feed;
if (!/^https:\/\//.test(feed)) fail('Set "agoragentic": { "releaseRepo": "owner/repo" } (GitHub Releases) or "updateFeed": "https://…" in package.json, then package again: installed apps learn the feed from the build.');
if (!args.key) fail("Give your private update key: --key <path>. Make it once with: node scripts/update-keygen.cjs <path outside this folder>");
if (!fs.existsSync(path.join(root, "src", "update-public-key.pem"))) fail("No src/update-public-key.pem. Run scripts/update-keygen.cjs, then package again so the app ships the public key.");

const macDmgArtifact = (version, arch) => "Agoragentic-Desktop-" + version + "-macos-" + arch + ".dmg";
const targets = [["win32", "x64", "nsis"], ["darwin", "arm64", "app-bundle"], ["darwin", "arm64", "dmg"], ["darwin", "x64", "app-bundle"], ["darwin", "x64", "dmg"]]
  .map(([platform, arch, kind]) => ({ platform, arch, kind, name: kind === "dmg" ? macDmgArtifact(pkg.version, arch) : releaseArtifact(pkg.version, platform, arch) }))
  .map((t) => ({ ...t, file: path.join(root, "release", t.name) }))
  .filter((t) => (!process.argv.includes("--windows-only") || t.platform === "win32") && fs.existsSync(t.file));
if (!targets.length) fail("No packages for " + pkg.version + " in release/. Run npm run package:win (Windows) or npm run package:mac (Mac) first.");

const publisher = String(pkg.agoragentic?.updatePublisher || "");
const teamId = String(pkg.agoragentic?.updateTeamId || "");
for (const t of targets) {
  if (t.platform === "win32" && publisher) {
    if (os.platform() !== "win32") { console.warn("Skipping the Authenticode check of " + t.name + ": it needs Windows."); continue; }
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$s = Get-AuthenticodeSignature -LiteralPath $env:AG_FILE; Write-Output ($s.Status.ToString() + '|' + $s.SignerCertificate.Subject)"], { env: { ...process.env, AG_FILE: t.file } }).toString().trim();
    const [status, subject = ""] = out.split("|");
    const cn = (subject.split(/,\s*/).find((p) => p.startsWith("CN=")) || "").slice(3).replace(/^"|"$/g, "");
    if (status !== "Valid" || cn !== publisher) fail("The installer's code signature is " + status + (cn ? " from " + cn : "") + ", but this build only installs updates signed by " + publisher + ". Sign it (CSC_LINK) and package again.");
  }
  // The updater installs the app.tar.gz. A DMG is an installer image, not a
  // tar archive; package-mac.sh already verifies the DMG by checking the
  // extracted app before it is emitted. Never pass the DMG to tar here.
  if (t.platform === "darwin" && t.kind === "app-bundle" && teamId) {
    if (os.platform() !== "darwin") { console.warn("Skipping the codesign check of " + t.name + " here; package-mac.sh checked it on the Mac."); continue; }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agoragentic-verify-"));
    try {
      execFileSync("/usr/bin/tar", ["-xzf", t.file, "-C", dir]);
      const app = path.join(dir, pkg.build.productName + ".app");
      execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
      // codesign prints the signature details on stderr.
      const info = require("node:child_process").spawnSync("/usr/bin/codesign", ["-dv", "--verbose=4", app], { encoding: "utf8" });
      const signer = parseCodesign(info.stderr + "\n" + info.stdout);
      if (signer.teamId !== teamId) fail(t.name + " is signed by team " + (signer.teamId || "none") + ", but this build only installs updates from team " + teamId + ".");
      execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", app]);
    } catch (e) {
      if (e.status !== undefined) fail(t.name + " failed its macOS signature check: " + String(e.stderr || e.message).trim());
      throw e;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
}

const out = path.join(root, "release", "update-" + pkg.version);
const signArgs = [path.join(__dirname, "sign-update.cjs"), "--key", args.key, "--out", out];
for (const t of targets) signArgs.push("--package", [t.platform, t.arch, t.kind, t.file, packageUrl(packageFeed, pkg.version, t.name)].join(","));
if (args.notes) signArgs.push("--notes", args.notes);
execFileSync(process.execPath, signArgs, { stdio: "inherit" });
for (const t of targets) fs.copyFileSync(t.file, path.join(out, t.name));
console.log("\nUpload these files to " + feed + "/ :\n  " + ["manifest.json", "manifest.json.sig", ...targets.map((t) => t.name)].map((f) => path.join(out, f)).join("\n  "));
