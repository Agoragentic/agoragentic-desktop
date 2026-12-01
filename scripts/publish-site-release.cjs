"use strict";
// Publishes the signed immutable site-feed manifest and binaries to the
// public Agoragentic Desktop repository. The website relays these pinned
// URLs; it never receives credentials or mutable package contents.
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { releaseCommand } = require("./publish-release.cjs");
const root = path.resolve(__dirname, "..");
const pkg = require("../package.json");
const SITE = "https://agoragentic.com/desktop/releases";
const REPO = "Agoragentic/agoragentic-desktop";
const fail = (m) => { throw new Error(m); };
function compareVersions(a, b) {
  const p = v => { const m = String(v || "").match(/^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?$/); return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] || ""] : null; };
  const x = p(a), y = p(b); if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  if (x[3] === y[3]) return 0; if (!x[3]) return 1; if (!y[3]) return -1; return x[3] > y[3] ? 1 : -1;
}
function validateSiteSet({ version, folder, publicKeyPem, windowsBeta = false }) {
  const manifestFile = path.join(folder, "manifest.json"), sigFile = path.join(folder, "manifest.json.sig");
  const bytes = fs.readFileSync(manifestFile), signature = Buffer.from(fs.readFileSync(sigFile, "utf8").trim(), "base64");
  let manifest; try { manifest = JSON.parse(bytes); } catch { fail("manifest.json is not valid JSON."); }
  if (manifest.version !== version || manifest.schema !== "agoragentic.update.v1") fail("Signed manifest has the wrong version or schema.");
  if (!crypto.verify(null, bytes, crypto.createPublicKey(publicKeyPem), signature)) fail("manifest.json.sig does not match shipped update-public-key.pem.");
  const packages = manifest.packages || [], required = new Set(["manifest.json", "manifest.json.sig"]);
  if (windowsBeta && (packages.length !== 1 || packages[0].platform !== "win32")) fail("The Windows-only beta must contain exactly one Windows installer.");
  for (const p of packages) {
    const prefix = SITE + "/" + version + "/";
    if (!String(p.url || "").startsWith(prefix)) fail("Package URL is not an immutable site URL: " + p.url);
    const name = decodeURIComponent(p.url.slice(prefix.length));
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]+$/.test(name)) fail("Invalid package filename: " + name);
    required.add(name);
    const file = path.join(folder, name), data = fs.readFileSync(file);
    if (data.length !== p.size || crypto.createHash("sha256").update(data).digest("hex") !== p.sha256) fail("Package hash or size mismatch: " + name);
  }
  const requiredTargets = windowsBeta ? [["win32", "x64", "nsis"]] : [["win32", "x64", "nsis"], ["darwin", "arm64", "app-bundle"], ["darwin", "arm64", "dmg"]];
  for (const [platform, arch, kind] of requiredTargets)
    if (!packages.some(p => p.platform === platform && p.arch === arch && p.kind === kind)) fail("Signed set is incomplete: missing " + platform + "/" + arch + "/" + kind);
  const actual = new Set(fs.readdirSync(folder));
  const missing = [...required].filter(n => !actual.has(n)), stray = [...actual].filter(n => !required.has(n));
  if (missing.length) fail("Release set is missing: " + missing.join(", "));
  if (stray.length) fail("Release set contains unlisted files: " + stray.join(", "));
  return { manifest, files: [...required].map(n => path.join(folder, n)) };
}
function main() {
  const argv = process.argv.slice(2), key = argv[argv.indexOf("--key") + 1], publish = argv.includes("--publish"), preview = argv.includes("--prerelease"), windowsBeta = argv.includes("--windows-beta");
  if (!key) fail("Give --key <private-key.pem>.");
  if (windowsBeta && !preview) fail("--windows-beta requires --prerelease and never creates a stable release.");
  if (String(pkg.agoragentic?.releaseRepo || "") !== REPO) fail("package.json releaseRepo must remain " + REPO + ".");
  const version = pkg.version, folder = path.join(root, "release", "update-" + version);
  execFileSync(process.execPath, [path.join(__dirname, "sign-release.cjs"), "--key", key, "--feed", SITE, "--site", ...(windowsBeta ? ["--windows-only"] : []), ...(argv.includes("--notes") ? ["--notes", argv[argv.indexOf("--notes") + 1]] : [])], { stdio: "inherit" });

  const bundledGh = path.join(root, "vendor", "github-cli", process.platform === "win32" ? "gh.exe" : "gh");
  const gh = fs.existsSync(bundledGh) ? bundledGh : "gh";
  // A local fixture can supply its own key pair. Only the key shipped at the
  // existing public version tag is authoritative for an upload.
  const publicKeyPem = publish
    ? execFileSync(gh, ["api", "-H", "Accept: application/vnd.github.raw+json",
        `repos/${REPO}/contents/src/update-public-key.pem?ref=desktop-v${version}`],
        { encoding: "utf8", maxBuffer: 65536 })
    : fs.readFileSync(path.join(root, "src", "update-public-key.pem"), "utf8");
  const { files } = validateSiteSet({ version, folder, windowsBeta, publicKeyPem });
  if (!publish) { console.log("Dry run. Site feed is signed and validated; add --publish to upload to " + REPO + "."); return; }
  if (spawnSync(gh, ["auth", "status", "--hostname", "github.com"], { stdio: "ignore" }).status !== 0) fail("Sign in to GitHub first: gh auth login");
  const latestProbe = spawnSync(gh, ["api", "repos/" + REPO + "/releases/latest", "--jq", ".tag_name"], { encoding: "utf8" });
  if (latestProbe.status !== 0 && !/404|not found/i.test(String(latestProbe.stderr || ""))) fail("Could not verify the current latest release; refusing to publish: " + String(latestProbe.stderr || "").trim());
  const latest = latestProbe.status === 0 ? String(latestProbe.stdout || "").trim() : "";
  const current = latest.replace(/^desktop-v/, ""), ordering = compareVersions(version, current);
  if (ordering !== null && ordering <= 0) fail("Refusing duplicate or downgrade over latest " + latest + ".");
  if (spawnSync(gh, ["release", "view", "desktop-v" + version, "--repo", REPO], { stdio: "ignore" }).status === 0) fail("desktop-v" + version + " already exists.");
  const notesFile = argv.includes("--notes-file") ? argv[argv.indexOf("--notes-file") + 1] : "";
  if (notesFile && (!fs.existsSync(notesFile) || !fs.statSync(notesFile).isFile())) fail("--notes-file must point to a readable file.");
  const target = argv.includes("--target") ? argv[argv.indexOf("--target") + 1] : String(process.env.DESKTOP_RELEASE_TARGET || "");
  execFileSync(gh, releaseCommand({ repo: REPO, version, files, notes: "Agoragentic Desktop " + version + " site-feed release", notesFile, latest: !preview ? true : false, target, prerelease: preview }), { stdio: "inherit" });
  console.log("Published immutable site-feed release " + version + " to " + REPO + ".");
}
if (require.main === module) { try { main(); } catch (e) { console.error(e.message); process.exit(1); } }
module.exports = { SITE, REPO, compareVersions, validateSiteSet };
