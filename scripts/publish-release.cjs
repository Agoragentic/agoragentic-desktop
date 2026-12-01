"use strict";
// Publishes this version so installed copies of Desktop update themselves, the way Linger ships its updates: a
// GitHub Release named desktop-v<version> in package.json "agoragentic.releaseRepo", holding the packages and the
// signed manifest.json / manifest.json.sig. Installed apps read releases/latest/download/manifest.json every hour,
// download their package, and show "Agoragentic Desktop <version> is ready to install" with Restart to Update.
//
//   node scripts/publish-release.cjs --key <your-private-update-key.pem> [--notes "What's new"]            (dry run)
//   node scripts/publish-release.cjs --key <your-private-update-key.pem> [--notes "What's new"] --publish  (upload)
//   add --draft to review the release on GitHub first; installed apps see it once you publish the draft there.
//
// Before: raise "version" in package.json, package (npm run package:win on Windows, npm run package:mac on a Mac,
// copying the Mac .app.tar.gz into release/ here), and sign in to GitHub once with `gh auth login`. You run the
// upload yourself; without --publish this only signs the list and prints the command it would run.
// The .github/workflows/desktop-release.yml workflow does the same from a pushed desktop-v<version> tag.
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const pkg = require("../package.json");
const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf("--" + name); return i >= 0 ? argv[i + 1] : undefined; };
const fail = (msg) => { console.error(msg); process.exit(1); };

// The owner of a local checkout can change its public key. For a public
// upload, trust the key shipped in the remote version tag.
function readTagVerificationKey(gh, repo, version) {
  return execFileSync(gh, ["api", "-H", "Accept: application/vnd.github.raw+json",
    `repos/${repo}/contents/src/update-public-key.pem?ref=desktop-v${version}`],
    { encoding: "utf8", maxBuffer: 65536 });
}

// The gh release command for these files (exported for tests). A release is never changed after it is out: people
// may already have downloaded it, so publishing the same version twice is refused (raise the version instead).
function releaseCommand({ repo, version, files, notes = "", notesFile = "", draft = false, latest = true, target = "", prerelease = false }) {
  const tag = "desktop-v" + version;
  return ["release", "create", tag, "--verify-tag", ...files, "--repo", repo, "--title", "Agoragentic Desktop " + version,
    ...(notesFile ? ["--notes-file", notesFile] : ["--notes", notes || "Agoragentic Desktop " + version]),
    ...(draft ? ["--draft"] : (latest === false ? ["--latest=false"] : ["--latest"])), ...(target ? ["--target", target] : []), ...(/-/.test(version) || prerelease ? ["--prerelease"] : [])];
}
// What must hold before anything is uploaded (exported for tests); returns the problem, or null. A manifest signed
// for another version, feed or tag must never reach installed apps.
function checkRelease({ repo, version, updateFeed = "", manifest, manifestBytes = null, files, signature = "", publicKeyPem = "", strict = false }) {
  const releases = "https://github.com/" + repo + "/releases";
  if (updateFeed && updateFeed.replace(/\/+$/, "") !== releases)
    return 'package.json "updateFeed" (' + updateFeed + ') and "releaseRepo" disagree: installed apps would look somewhere else. Set updateFeed to ' + releases + " or leave it empty.";
  if (manifest?.version !== version) return "The signed list is for version " + manifest?.version + ", not " + version + ". Sign this version again.";
  const prefix = releases + "/download/desktop-v" + version + "/";
  const names = new Set(files.map((f) => path.basename(f)));
  if (strict) {
    if (!signature || !publicKeyPem) return "A public release must include manifest.json.sig and the shipped update public key.";
    let valid = false;
    try {
      // Verify the exact bytes that will be uploaded. Re-serializing the
      // parsed object can validate different bytes when key order, whitespace,
      // or a duplicate JSON key changed on disk.
      const bytes = Buffer.isBuffer(manifestBytes) ? manifestBytes : Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
      valid = crypto.verify(null, bytes, crypto.createPublicKey(publicKeyPem), Buffer.from(String(signature).trim(), "base64"));
    } catch {}
    if (!valid) return "manifest.json.sig does not match the shipped src/update-public-key.pem.";
  }
  for (const p of manifest.packages || []) {
    if (!String(p.url || "").startsWith(prefix)) return "A package in the signed list points at " + p.url + ", not at this release (" + prefix + "). Sign this version again.";
    if (!names.has(decodeURIComponent(p.url.slice(prefix.length)))) return "The signed list names " + p.url.slice(prefix.length) + ", which isn't in release/update-" + version + "/.";
  }
  if (!(manifest.packages || []).length) return "The signed list has no packages.";
  if (strict) {
    const required = [
      ["win32", "x64", "nsis"],
      ["darwin", "arm64", "app-bundle"],
      ["darwin", "arm64", "dmg"],
    ];
    for (const [platform, arch, kind] of required) {
      const p = (manifest.packages || []).find((x) => x.platform === platform && x.arch === arch && x.kind === kind);
      if (!p) return "The signed list is incomplete: missing " + platform + "/" + arch + "/" + kind + ".";
      const name = decodeURIComponent(String(p.url).slice(prefix.length));
      const file = files.find((f) => path.basename(f) === name);
      if (!file) return "The signed list names " + name + ", which isn't in the release folder.";
      let bytes;
      try { bytes = fs.readFileSync(file); } catch (e) { return "Cannot read signed package " + name + ": " + e.message; }
      if (bytes.length !== p.size || crypto.createHash("sha256").update(bytes).digest("hex") !== p.sha256)
        return "The package " + name + " does not match its signed size or SHA-256.";
    }
    // Every package named by the signed manifest is part of the release
    // contract, including optional Intel builds. Verify those bytes too; an
    // unverified optional package would still be offered to installed apps.
    for (const p of manifest.packages || []) {
      const name = decodeURIComponent(String(p.url).slice(prefix.length));
      const file = files.find((f) => path.basename(f) === name);
      if (!file) return "The signed list names " + name + ", which isn't in the release folder.";
      let bytes;
      try { bytes = fs.readFileSync(file); } catch (e) { return "Cannot read signed package " + name + ": " + e.message; }
      if (bytes.length !== p.size || crypto.createHash("sha256").update(bytes).digest("hex") !== p.sha256)
        return "The package " + name + " does not match its signed size or SHA-256.";
    }
    const allowed = new Set(["manifest.json", "manifest.json.sig", ...manifest.packages.map((p) => decodeURIComponent(String(p.url).slice(prefix.length)))]);
    const stray = [...names].filter((n) => !allowed.has(n));
    if (stray.length) return "The release folder contains unlisted files: " + stray.join(", ") + ". Remove them before publishing.";
    const missing = [...allowed].filter((n) => !names.has(n));
    if (missing.length) return "The release folder is missing signed files: " + missing.join(", ") + ".";
  }
  return null;
}
function ghBinary() {
  const bundled = path.join(root, "vendor", "github-cli", process.platform === "win32" ? "gh.exe" : "gh");
  return fs.existsSync(bundled) ? bundled : "gh";
}
function stableVersion(value) {
  const m = String(value || "").match(/^desktop-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  return m ? m.slice(1).map(Number) : null;
}
function compareVersions(a, b) {
  const av = stableVersion(a), bv = stableVersion(b);
  if (!av || !bv) return null;
  for (let i = 0; i < 3; i++) if (av[i] !== bv[i]) return av[i] > bv[i] ? 1 : -1;
  return 0;
}

function main() {
  const repo = String(pkg.agoragentic?.releaseRepo || "").trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) fail('Set "agoragentic": { "releaseRepo": "owner/repo" } in package.json (a public GitHub repository you own), then package again so installed apps know where to look.');
  if (!arg("key")) fail("Give your private update key: --key <path>. Make it once with: node scripts/update-keygen.cjs <path outside this folder>");
  const signArgs = [path.join(__dirname, "sign-release.cjs"), "--key", arg("key"), ...(arg("notes") ? ["--notes", arg("notes")] : [])];
  execFileSync(process.execPath, signArgs, { stdio: "inherit" });
  const out = path.join(root, "release", "update-" + pkg.version);
  const files = fs.readdirSync(out).map((f) => path.join(out, f));
  if (!files.some((f) => f.endsWith("manifest.json.sig"))) fail("Signing didn't produce manifest.json.sig.");
  const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
  const manifestBytes = fs.readFileSync(path.join(out, "manifest.json"));
  const signature = fs.readFileSync(path.join(out, "manifest.json.sig"), "utf8");
  const gh = ghBinary();
  const publicKeyPem = argv.includes("--publish")
    ? readTagVerificationKey(gh, repo, pkg.version)
    : fs.readFileSync(path.join(root, "src", "update-public-key.pem"), "utf8");
  const problem = checkRelease({ repo, version: pkg.version, updateFeed: pkg.agoragentic?.updateFeed, manifest, manifestBytes, signature, publicKeyPem, files, strict: true });
  if (problem) fail(problem);
  // Dry runs must be usable offline. Only a real publish requires GitHub auth and a
  // positive public-repository check; this prevents accidentally publishing customer code.
  if (!argv.includes("--publish")) {
    const command = releaseCommand({ repo, version: pkg.version, files, notes: arg("notes"), draft: argv.includes("--draft") });
    console.log("\nDry run. To publish, run this again with --publish, which runs:\n  " + [gh, ...command].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" "));
    return;
  }
  if (spawnSync(gh, ["auth", "status", "--hostname", "github.com"], { stdio: "ignore" }).status !== 0) fail("Sign in to GitHub first: gh auth login");
  let privateRepo = "";
  try { privateRepo = execFileSync(gh, ["repo", "view", repo, "--json", "isPrivate", "--jq", ".isPrivate"], { encoding: "utf8" }).trim(); }
  catch { fail("Could not verify that " + repo + " is a public GitHub repository; refusing to publish."); }
  if (privateRepo.toLowerCase() === "true") fail("Refusing to publish a desktop release to private repository " + repo + ". Use a public repository.");
  if (spawnSync(gh, ["release", "view", "desktop-v" + pkg.version, "--repo", repo], { stdio: "ignore" }).status === 0)
    fail("desktop-v" + pkg.version + " is already published. Raise the version in package.json, package and publish again.");
  // GitHub's `--latest` selection can move backwards if an older tag is
  // published after a newer one. Refuse that downgrade before any upload.
  let latestTag = "";
  try { latestTag = execFileSync(gh, ["api", "repos/" + repo + "/releases/latest", "--jq", ".tag_name"], { encoding: "utf8" }).trim(); } catch {}
  const ordering = compareVersions("desktop-v" + pkg.version, latestTag);
  if (ordering !== null && ordering <= 0) fail("desktop-v" + pkg.version + " is not newer than the current latest " + latestTag + ". Raise the version before publishing.");
  const command = releaseCommand({ repo, version: pkg.version, files, notes: arg("notes"), draft: argv.includes("--draft") });
  execFileSync(gh, command, { stdio: "inherit" });
  console.log("\nPublished desktop-v" + pkg.version + " to https://github.com/" + repo + "/releases. Installed copies pick it up within an hour.");
}
if (require.main === module) main();
module.exports = { readTagVerificationKey, releaseCommand, checkRelease, stableVersion, compareVersions };
