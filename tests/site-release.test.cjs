"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { SITE, REPO, compareVersions, candidateFeedUrl, validateAcceptanceReceipts, promotionCommand, validateCandidatePromotion, validateSiteSet } = require("../scripts/publish-site-release.cjs");
const { releaseCommand } = require("../scripts/publish-release.cjs");

test("site release uses canonical repository and refuses version downgrades", () => {
  assert.equal(REPO, "Agoragentic/agoragentic-desktop");
  assert.equal(compareVersions("0.20.0", "0.19.9"), 1);
  assert.equal(compareVersions("0.19.0", "0.19.0"), 0);
  assert.equal(compareVersions("0.19.0-rc.1", "0.19.0"), -1);
});

test("preview release command is explicit and can target a branch with a notes file", () => {
  const command = releaseCommand({ repo: REPO, version: "0.20.0", files: ["manifest.json"], latest: false, prerelease: true, target: "release/0.20", notesFile: "notes.md" });
  assert.ok(command.includes("--prerelease"));
  assert.ok(command.includes("--latest=false"));
  assert.deepEqual(command.slice(-4), ["--latest=false", "--target", "release/0.20", "--prerelease"]);
  assert.ok(command.includes("--notes-file"));
  assert.ok(command.includes("notes.md"));
});

test("candidate feed and promotion command are pinned to the immutable release tag", () => {
  assert.equal(candidateFeedUrl(REPO, "0.20.0"), "https://github.com/Agoragentic/agoragentic-desktop/releases/download/desktop-v0.20.0");
  assert.deepEqual(promotionCommand({ repo: REPO, version: "0.20.0" }), ["release", "edit", "desktop-v0.20.0", "--repo", REPO, "--prerelease=false", "--latest"]);
  assert.throws(() => candidateFeedUrl(REPO, "latest"), /version is invalid/);
});

test("promotion receipts require both old baselines on both native platforms", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-upgrade-receipts-"));
  const feed = candidateFeedUrl(REPO, "0.20.0");
  try {
    for (const platform of ["win32", "darwin"])
      for (const from of ["0.19.1", "0.19.2"])
        fs.writeFileSync(path.join(dir, platform + "-" + from + ".json"), JSON.stringify({ platform, from, version: "0.20.0", feed, autoRelaunched: true, chatPreserved: true }));
    assert.equal(validateAcceptanceReceipts({ folder: dir, version: "0.20.0", feed }).length, 4);
    fs.rmSync(path.join(dir, "darwin-0.19.2.json"));
    assert.throws(() => validateAcceptanceReceipts({ folder: dir, version: "0.20.0", feed }), /darwin:0\.19\.2/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("candidate promotion rejects tag, commit, signature, asset and receipt mutations", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-promotion-"));
  const receipts = fs.mkdtempSync(path.join(os.tmpdir(), "agora-promotion-receipts-"));
  const version = "0.20.0", commit = "a".repeat(40), key = crypto.generateKeyPairSync("ed25519");
  try {
    const files = [
      ["win32", "x64", "nsis", "Agoragentic-Desktop-0.20.0-Windows-Setup.exe", Buffer.from("win")],
      ["darwin", "arm64", "app-bundle", "Agoragentic-Desktop-0.20.0-macos-arm64.app.tar.gz", Buffer.from("mac")],
      ["darwin", "arm64", "dmg", "Agoragentic-Desktop-0.20.0-macos-arm64.dmg", Buffer.from("dmg")],
    ];
    const packages = files.map(([platform, arch, kind, name, data]) => { fs.writeFileSync(path.join(dir, name), data); return { platform, arch, kind, url: SITE + "/" + version + "/" + name, size: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex") }; });
    const body = Buffer.from(JSON.stringify({ schema: "agoragentic.update.v1", version, packages }, null, 2) + "\n");
    fs.writeFileSync(path.join(dir, "manifest.json"), body); fs.writeFileSync(path.join(dir, "manifest.json.sig"), crypto.sign(null, body, key.privateKey).toString("base64"));
    const feed = candidateFeedUrl(REPO, version), manifestSha256 = crypto.createHash("sha256").update(body).digest("hex");
    for (const platform of ["win32", "darwin"])
      for (const from of ["0.19.1", "0.19.2"])
        fs.writeFileSync(path.join(receipts, platform + "-" + from + ".json"), JSON.stringify({ platform, from, version, feed, candidateCommit: commit, manifestSha256, packageSha256: packages.find((p) => p.platform === platform && ["nsis", "app-bundle"].includes(p.kind)).sha256, autoRelaunched: true, chatPreserved: true }));
    const release = { tagName: "desktop-v" + version, commit, isDraft: false, isPrerelease: true, assets: [
      { name: "manifest.json", size: body.length },
      { name: "manifest.json.sig", size: fs.statSync(path.join(dir, "manifest.json.sig")).size },
      ...files.map(([, , , name, data]) => ({ name, size: data.length })),
    ] };
    const input = { repo: REPO, version, commit, release, manifest: { schema: "agoragentic.update.v1", version, packages }, publicKeyPem: key.publicKey.export({ type: "spki", format: "pem" }), folder: dir, receiptsFolder: receipts };
    assert.equal(validateCandidatePromotion(input).receipts.length, 4);
    assert.throws(() => validateCandidatePromotion({ ...input, release: { ...release, tagName: "desktop-v0.20.1" } }), /identity/);
    assert.throws(() => validateCandidatePromotion({ ...input, commit: "b".repeat(40) }), /identity|candidate-bound/);
    assert.throws(() => validateCandidatePromotion({ ...input, release: { ...release, isPrerelease: false } }), /identity/);
    fs.writeFileSync(path.join(dir, "manifest.json.sig"), "tampered");
    assert.throws(() => validateCandidatePromotion(input), /sig/);
    fs.writeFileSync(path.join(dir, "manifest.json.sig"), crypto.sign(null, body, key.privateKey).toString("base64"));
    fs.writeFileSync(path.join(dir, files[0][3]), "changed");
    assert.throws(() => validateCandidatePromotion(input), /hash|size/);
    fs.writeFileSync(path.join(dir, files[0][3]), files[0][4]);
    release.assets[2].digest = "sha256:" + "0".repeat(64);
    assert.throws(() => validateCandidatePromotion(input), /digest/);
    delete release.assets[2].digest;
    release.assets.push({ name: "unlisted.zip", size: 1 });
    assert.throws(() => validateCandidatePromotion(input), /unlisted/);
    release.assets.pop();
    const receiptPath = path.join(receipts, "win32-0.19.1.json"), receipt = JSON.parse(fs.readFileSync(receiptPath)); receipt.manifestSha256 = "0".repeat(64); fs.writeFileSync(receiptPath, JSON.stringify(receipt));
    assert.throws(() => validateCandidatePromotion(input), /candidate-bound/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(receipts, { recursive: true, force: true }); }
});

test("site release validates exact signed bytes, hashes, complete platforms and no stray files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-site-release-")), version = "0.19.0";
  try {
    const key = crypto.generateKeyPairSync("ed25519"), packages = [];
    for (const [platform, arch, kind, name] of [["win32", "x64", "nsis", "setup.exe"], ["darwin", "arm64", "app-bundle", "app.tar.gz"], ["darwin", "arm64", "dmg", "app.dmg"]]) {
      const data = Buffer.from(name); fs.writeFileSync(path.join(dir, name), data);
      packages.push({ platform, arch, kind, url: SITE + "/" + version + "/" + name, size: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex") });
    }
    const bytes = Buffer.from(JSON.stringify({ schema: "agoragentic.update.v1", version, packages }, null, 2) + "\n");
    fs.writeFileSync(path.join(dir, "manifest.json"), bytes);
    fs.writeFileSync(path.join(dir, "manifest.json.sig"), crypto.sign(null, bytes, key.privateKey).toString("base64") + "\n");
    const good = validateSiteSet({ version, folder: dir, publicKeyPem: key.publicKey.export({ type: "spki", format: "pem" }) });
    assert.equal(good.files.length, 5);
    const unrelatedKey = crypto.generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });
    assert.throws(() => validateSiteSet({ version, folder: dir, publicKeyPem: unrelatedKey }), /manifest.json.sig/);
    fs.writeFileSync(path.join(dir, "stray.txt"), "not allowed");
    assert.throws(() => validateSiteSet({ version, folder: dir, publicKeyPem: key.publicKey.export({ type: "spki", format: "pem" }) }), /unlisted/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("Windows beta accepts only the signed Windows installer metadata", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-site-beta-")), version = "0.20.0-rc.1";
  try {
    const key = crypto.generateKeyPairSync("ed25519"), data = Buffer.from("signed setup"), name = "setup.exe";
    fs.writeFileSync(path.join(dir, name), data);
    const manifest = { schema: "agoragentic.update.v1", version, packages: [{ platform: "win32", arch: "x64", kind: "nsis", url: SITE + "/" + version + "/" + name, size: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex") }] };
    const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
    fs.writeFileSync(path.join(dir, "manifest.json"), bytes);
    fs.writeFileSync(path.join(dir, "manifest.json.sig"), crypto.sign(null, bytes, key.privateKey).toString("base64"));
    assert.equal(validateSiteSet({ version, folder: dir, windowsBeta: true, publicKeyPem: key.publicKey.export({ type: "spki", format: "pem" }) }).files.length, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
