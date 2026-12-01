"use strict";
// Publishes the signed immutable site-feed manifest and binaries to the
// public Agoragentic Desktop repository. The website relays these pinned
// URLs; it never receives credentials or mutable package contents.
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { releaseCommand, readTagVerificationKey } = require("./publish-release.cjs");
const { supportedBaselines } = require("./acceptance-baselines.cjs");
const root = path.resolve(__dirname, "..");
const pkg = require("../package.json");
const SITE = "https://agoragentic.com/desktop/releases";
const REPO = "Agoragentic/agoragentic-desktop";
const fail = (m) => { throw new Error(m); };
function candidateFeedUrl(repo, version) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(String(repo || ""))) fail("Candidate feed repository is invalid.");
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(String(version || ""))) fail("Candidate feed version is invalid.");
  return "https://github.com/" + repo + "/releases/download/desktop-v" + version;
}

function validateAcceptanceReceipts({ folder, version, feed, candidateCommit = "", manifestSha256 = "", packageShaByPlatform = {}, sources = ["0.19.1", "0.19.2"], platforms = ["win32", "darwin"] }) {
  if (!folder || !fs.existsSync(folder)) fail("Native upgrade receipt folder is missing.");
  const files = fs.readdirSync(folder).filter((name) => name.endsWith(".json"));
  const required = new Set(platforms.flatMap((platform) => sources.map((source) => platform + ":" + source)));
  const seen = new Set();
  const receipts = [];
  for (const name of files) {
    let receipt;
    try { receipt = JSON.parse(fs.readFileSync(path.join(folder, name), "utf8")); }
    catch { continue; }
    const key = String(receipt.platform || "") + ":" + String(receipt.from || "");
    if (!required.has(key)) continue;
    if (seen.has(key)) fail("Duplicate native upgrade receipt for " + key + ".");
    const expectedPackageSha = packageShaByPlatform[receipt.platform];
    if (receipt.version !== version || receipt.feed !== feed || receipt.autoRelaunched !== true || receipt.chatPreserved !== true || receipt.lab === true || receipt.mainProcessCount !== 1 ||
      (candidateCommit && receipt.candidateCommit !== candidateCommit) || (manifestSha256 && receipt.manifestSha256 !== manifestSha256) ||
      (expectedPackageSha && receipt.packageSha256 !== expectedPackageSha))
      fail("Native upgrade receipt is not a successful candidate-bound result for " + key + ".");
    seen.add(key); receipts.push({ name, ...receipt });
  }
  const missing = [...required].filter((key) => !seen.has(key));
  if (missing.length) fail("Missing native upgrade receipts: " + missing.join(", ") + ".");
  return receipts;
}

function validatePromotionNotes({ notesFile, version }) {
  if (!notesFile || !fs.existsSync(notesFile) || !fs.statSync(notesFile).isFile()) fail("Promotion requires a readable reviewed notes file.");
  const notes = fs.readFileSync(notesFile, "utf8");
  if (!new RegExp("^#\\s+Agoragentic Desktop\\s+" + String(version).replace(/[.*+?^${}()|[\\]\\]/g, "\\$&") + "(?:\\s|$)", "m").test(notes))
    fail("Promotion notes must name Agoragentic Desktop " + version + ".");
  return notesFile;
}

function promotionCommand({ repo = REPO, version, notesFile }) {
  return ["release", "edit", "desktop-v" + version, "--repo", repo, "--prerelease=false", "--latest", "--notes-file", notesFile];
}

function validateCandidatePromotion({ repo = REPO, version, commit, release, manifest, publicKeyPem, folder, receiptsFolder, sources }) {
  const feed = candidateFeedUrl(repo, version);
  if (!release || release.tagName !== "desktop-v" + version || release.commit !== commit || release.isDraft || !release.isPrerelease)
    fail("Candidate release identity or prerelease state does not match the accepted commit.");
  if (!manifest || manifest.schema !== "agoragentic.update.v1" || manifest.version !== version)
    fail("Candidate manifest version or schema does not match the release.");
  const checked = validateSiteSet({ version, folder, publicKeyPem });
  const assets = new Map((release.assets || []).map((asset) => [asset.name, asset]));
  const expectedNames = new Set(checked.files.map((file) => path.basename(file)));
  const unexpected = [...assets.keys()].filter((name) => !expectedNames.has(name));
  if (unexpected.length) fail("Candidate release contains unlisted assets: " + unexpected.join(", "));
  for (const file of checked.files) {
    const name = path.basename(file), asset = assets.get(name);
    if (!asset || asset.size !== fs.statSync(file).size) fail("Candidate asset is missing or has the wrong size: " + name);
    const actual = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const digest = asset.digest ? String(asset.digest).replace(/^sha256:/, "") : "";
    // GitHub's API did not expose `digest` on older releases. In that case the
    // bytes downloaded by this promotion run must still have been verified by
    // the signed manifest/signature above; never accept size-only evidence.
    const signedPackage = (manifest.packages || []).find((item) => decodeURIComponent(String(item.url || "").split("/").pop()) === name);
    const actualDownloadHashVerified = name === "manifest.json" || name === "manifest.json.sig" || signedPackage?.sha256 === actual;
    if (!actualDownloadHashVerified) fail("Candidate asset download was not verified: " + name);
    if (digest && digest !== actual) fail("Candidate asset digest differs: " + name);
  }
  const manifestSha256 = crypto.createHash("sha256").update(fs.readFileSync(path.join(folder, "manifest.json"))).digest("hex");
  const packageShaByPlatform = Object.fromEntries(manifest.packages.filter((p) => p.kind === "nsis" || p.kind === "app-bundle").map((p) => [p.platform, p.sha256]));
  const receipts = validateAcceptanceReceipts({ folder: receiptsFolder, version, feed, candidateCommit: commit, manifestSha256, packageShaByPlatform, sources });
  return { feed, receipts, command: promotionCommand({ repo, version }) };
}

function ghJson(gh, args) {
  try { return JSON.parse(ghRun(gh, args, { encoding: "utf8" })); }
  catch (error) { fail("GitHub metadata read failed: " + String(error.message || error)); }
}

function ghRun(gh, args, options = {}) {
  return execFileSync(Array.isArray(gh) ? gh[0] : gh, Array.isArray(gh) ? [...gh.slice(1), ...args] : args, options);
}

function latestReleaseVersion(gh, repo) {
  let tag;
  try { tag = String(ghRun(gh, ["api", "repos/" + repo + "/releases/latest", "--jq", ".tag_name"], { encoding: "utf8" })).trim(); }
  catch (error) { fail("Could not verify the current latest release; refusing promotion: " + String(error.stderr || error.message || error).trim()); }
  const version = tag.replace(/^desktop-v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail("The current latest release did not return a stable version.");
  return version;
}

function peeledTagCommit(gh, repo, tag) {
  const ref = ghJson(gh, ["api", "repos/" + repo + "/git/ref/tags/" + tag]);
  if (ref?.object?.type === "commit") return ref.object.sha;
  if (ref?.object?.type === "tag") return String(ghRun(gh, ["api", "repos/" + repo + "/git/tags/" + ref.object.sha, "--jq", ".object.sha"], { encoding: "utf8" })).trim();
  fail("The candidate tag did not resolve to a commit.");
}

function downloadCandidateSet(gh, repo, version, folder) {
  fs.mkdirSync(folder, { recursive: true });
  const tag = "desktop-v" + version;
  ghRun(gh, ["release", "download", tag, "--repo", repo, "--dir", folder, "--pattern", "manifest.json", "--pattern", "manifest.json.sig", "--pattern", "Agoragentic-Desktop-*", "--clobber"], { stdio: "inherit" });
}

function verifyLatestBeforePromotion(gh, repo, version, acceptedSources) {
  let latest;
  try { latest = String(ghRun(gh, ["api", "repos/" + repo + "/releases/latest", "--jq", ".tag_name"], { encoding: "utf8" })).trim().replace(/^desktop-v/, ""); }
  catch (error) {
    const detail = String(error.stderr || error.message || error);
    if (!acceptedSources && /404|not found/i.test(detail)) return;
    fail("Could not verify the current latest release; refusing to promote: " + detail.trim());
  }
  if (!latest) fail("The current latest release did not return a version.");
  const ordering = compareVersions(version, latest);
  if (ordering === null || ordering <= 0)
    fail("Refusing to promote " + version + " over current latest " + latest + ".");
  if (acceptedSources && supportedBaselines(latest).some(source => !acceptedSources.includes(source)))
    fail("Latest changed during validation; required upgrade baselines were not accepted: " + latest + ".");
}

function promoteCandidate({ gh, repo = REPO, version, commit, receiptsFolder, folder, notesFile }) {
  const tag = "desktop-v" + version;
  const release = ghJson(gh, ["release", "view", tag, "--repo", repo, "--json", "tagName,isDraft,isPrerelease,assets"]);
  release.commit = peeledTagCommit(gh, repo, tag);
  if (release.commit !== commit) fail("Candidate tag resolves to " + release.commit + ", not the accepted commit " + commit + ".");
  const downloadFolder = folder || fs.mkdtempSync(path.join(require("node:os").tmpdir(), "agora-candidate-"));
  const sources = supportedBaselines(latestReleaseVersion(gh, repo));
  downloadCandidateSet(gh, repo, version, downloadFolder);
  const publicKeyPem = Array.isArray(gh)
    ? String(ghRun(gh, ["api", "-H", "Accept: application/vnd.github.raw+json", "repos/" + repo + "/contents/src/update-public-key.pem?ref=" + tag], { encoding: "utf8" }))
    : readTagVerificationKey(gh, repo, version);
  const manifest = JSON.parse(fs.readFileSync(path.join(downloadFolder, "manifest.json"), "utf8"));
  const result = validateCandidatePromotion({ repo, version, commit, release, manifest, publicKeyPem, folder: downloadFolder, receiptsFolder, sources });
  // Re-read latest immediately before the state-changing edit. A different
  // candidate may have completed its matrix while this candidate was running.
  verifyLatestBeforePromotion(gh, repo, version, sources);
  validatePromotionNotes({ notesFile, version });
  ghRun(gh, promotionCommand({ repo, version, notesFile }), { stdio: "inherit" });
  return result;
}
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
  const argv = process.argv.slice(2), promote = argv.includes("--promote"), key = argv[argv.indexOf("--key") + 1], publish = argv.includes("--publish"), preview = argv.includes("--prerelease"), windowsBeta = argv.includes("--windows-beta");
  if (promote) {
    if (!publish) fail("Candidate promotion requires --publish.");
    const commit = argv[argv.indexOf("--candidate-commit") + 1], receipts = argv[argv.indexOf("--receipts") + 1];
    if (!commit || !/^[0-9a-f]{40}$/.test(commit) || !receipts) fail("Promotion requires --candidate-commit <40-char-sha> and --receipts <folder>.");
    const gh = fs.existsSync(path.join(root, "vendor", "github-cli", process.platform === "win32" ? "gh.exe" : "gh")) ? path.join(root, "vendor", "github-cli", process.platform === "win32" ? "gh.exe" : "gh") : "gh";
    if (spawnSync(gh, ["auth", "status", "--hostname", "github.com"], { stdio: "ignore" }).status !== 0) fail("Sign in to GitHub first: gh auth login");
    const notesFile = argv[argv.indexOf("--notes-file") + 1];
    promoteCandidate({ gh, version: pkg.version, commit, receiptsFolder: receipts, notesFile });
    console.log("Promoted the already-qualified candidate " + pkg.version + " to latest without changing its assets.");
    return;
  }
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
    ? readTagVerificationKey(gh, REPO, version)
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
module.exports = { SITE, REPO, compareVersions, candidateFeedUrl, validateAcceptanceReceipts, promotionCommand, validatePromotionNotes, validateCandidatePromotion, validateSiteSet, promoteCandidate, peeledTagCommit, downloadCandidateSet, latestReleaseVersion, verifyLatestBeforePromotion };
