"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { SITE, REPO, compareVersions, candidateFeedUrl, validateAcceptanceReceipts, promotionCommand, validatePromotionNotes, validateCandidatePromotion, validateSiteSet, promoteCandidate } = require("../scripts/publish-site-release.cjs");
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
  assert.deepEqual(promotionCommand({ repo: REPO, version: "0.20.0", notesFile: "docs/RELEASE.md" }), ["release", "edit", "desktop-v0.20.0", "--repo", REPO, "--prerelease=false", "--latest", "--notes-file", "docs/RELEASE.md"]);
  assert.throws(() => candidateFeedUrl(REPO, "latest"), /version is invalid/);
});

test("promotion receipts require both old baselines on both native platforms", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-upgrade-receipts-"));
  const feed = candidateFeedUrl(REPO, "0.20.0");
  try {
    for (const platform of ["win32", "darwin"])
      for (const from of ["0.19.1", "0.19.2"])
        fs.writeFileSync(path.join(dir, platform + "-" + from + ".json"), JSON.stringify({ platform, from, version: "0.20.0", feed, autoRelaunched: true, chatPreserved: true, mainProcessCount: 1 }));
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
        fs.writeFileSync(path.join(receipts, platform + "-" + from + ".json"), JSON.stringify({ platform, from, version, feed, candidateCommit: commit, manifestSha256, packageSha256: packages.find((p) => p.platform === platform && ["nsis", "app-bundle"].includes(p.kind)).sha256, autoRelaunched: true, chatPreserved: true, mainProcessCount: 1 }));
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
    receipt.manifestSha256 = manifestSha256; receipt.mainProcessCount = 2; fs.writeFileSync(receiptPath, JSON.stringify(receipt));
    assert.throws(() => validateCandidatePromotion(input), /candidate-bound/);
    receipt.mainProcessCount = 1; receipt.lab = true; fs.writeFileSync(receiptPath, JSON.stringify(receipt));
    assert.throws(() => validateCandidatePromotion(input), /candidate-bound/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(receipts, { recursive: true, force: true }); }
});

test("promotion route reads remote metadata, downloads bytes, rechecks latest, then edits", () => {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), "agora-gh-source-"));
  const receipts = fs.mkdtempSync(path.join(os.tmpdir(), "agora-gh-receipts-"));
  const shim = fs.mkdtempSync(path.join(os.tmpdir(), "agora-gh-shim-"));
  const version = "0.20.0", commit = "c".repeat(40), key = crypto.generateKeyPairSync("ed25519");
  try {
    const files = [
      ["win32", "x64", "nsis", "Agoragentic-Desktop-0.20.0-Windows-Setup.exe", Buffer.from("win")],
      ["darwin", "arm64", "app-bundle", "Agoragentic-Desktop-0.20.0-macos-arm64.app.tar.gz", Buffer.from("mac")],
      ["darwin", "arm64", "dmg", "Agoragentic-Desktop-0.20.0-macos-arm64.dmg", Buffer.from("dmg")],
    ];
    const packages = files.map(([platform, arch, kind, name, data]) => {
      fs.writeFileSync(path.join(source, name), data);
      return { platform, arch, kind, url: SITE + "/" + version + "/" + name, size: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex") };
    });
    const manifest = { schema: "agoragentic.update.v1", version, packages };
    const body = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
    fs.writeFileSync(path.join(source, "manifest.json"), body);
    fs.writeFileSync(path.join(source, "manifest.json.sig"), crypto.sign(null, body, key.privateKey).toString("base64"));
    const feed = candidateFeedUrl(REPO, version), manifestSha256 = crypto.createHash("sha256").update(body).digest("hex");
    for (const platform of ["win32", "darwin"])
      for (const from of ["0.19.1", "0.19.2"])
        fs.writeFileSync(path.join(receipts, platform + "-" + from + ".json"), JSON.stringify({ platform, from, version, feed, candidateCommit: commit, manifestSha256, packageSha256: packages.find((p) => p.platform === platform && ["nsis", "app-bundle"].includes(p.kind)).sha256, autoRelaunched: true, chatPreserved: true, mainProcessCount: 1 }));
    const release = { tagName: "desktop-v" + version, isDraft: false, isPrerelease: true, assets: ["manifest.json", "manifest.json.sig", ...files.map(([, , , name]) => name)].map((name) => ({ name, size: fs.statSync(path.join(source, name)).size })) };
    const log = path.join(shim, "calls.log"), keyPem = key.publicKey.export({ type: "spki", format: "pem" });
    const notesFile = path.join(shim, "RELEASE.md");
    fs.writeFileSync(notesFile, "# Agoragentic Desktop " + version + "\n\nQualified native upgrade release.\n");
    const fake = path.join(shim, "fake-gh.cjs");
    fs.writeFileSync(fake, `const fs=require("node:fs"),path=require("node:path");
      const a=process.argv.slice(2), advanced=process.env.LOG+".latest";
      fs.appendFileSync(process.env.LOG,a.join(" ")+"\\n");
      if(a[0]==="api"&&a.some(x=>x.includes("git/ref/tags/desktop-v0.20.0"))){
        console.log(JSON.stringify({object:{type:"commit",sha:process.env.COMMIT}}));
      } else if(a[0]==="api"&&a.some(x=>x.includes("contents/src/update-public-key.pem?ref=desktop-v0.20.0"))){
        process.stdout.write(process.env.KEY);
      } else if(a[0]==="api"&&a.some(x=>x.includes("releases/latest"))){
        if(process.env.LATEST_ERROR){process.exit(1);}
        console.log(fs.existsSync(advanced)?fs.readFileSync(advanced,"utf8"):process.env.LATEST);
      } else if(a[0]==="release"&&a[1]==="view"){
        console.log(process.env.RELEASE);
      } else if(a[0]==="release"&&a[1]==="download"){
        const d=a[a.indexOf("--dir")+1]; fs.mkdirSync(d,{recursive:true});
        for(const n of fs.readdirSync(process.env.SOURCE)) fs.copyFileSync(path.join(process.env.SOURCE,n),path.join(d,n));
        if(process.env.LATEST_AFTER_DOWNLOAD)fs.writeFileSync(advanced,process.env.LATEST_AFTER_DOWNLOAD);
      } else if(a[0]==="release"&&a[1]==="edit"){
        fs.writeFileSync(process.env.EDITED,"yes");
      }`);
    const cmd = [process.execPath, fake];
    const edited = path.join(shim, "edited");
    const savedEnv = Object.fromEntries(["LOG", "COMMIT", "KEY", "RELEASE", "SOURCE", "EDITED", "LATEST", "LATEST_ERROR", "LATEST_AFTER_DOWNLOAD"].map((name) => [name, process.env[name]]));
    Object.assign(process.env, { LOG: log, COMMIT: commit, KEY: keyPem, RELEASE: JSON.stringify(release), SOURCE: source, EDITED: edited, LATEST: "desktop-v0.19.2" });
    promoteCandidate({ gh: cmd, repo: REPO, version, commit, receiptsFolder: receipts, folder: path.join(shim, "downloaded"), notesFile });
    const calls = fs.readFileSync(log, "utf8").trim().split(/\r?\n/);
    assert.ok(calls.some((line) => line.startsWith("release view")));
    assert.ok(calls.some((line) => line.includes("git/ref/tags/desktop-v0.20.0")));
    assert.ok(calls.some((line) => line.startsWith("release download")));
    assert.ok(calls.some((line) => line.includes("contents/src/update-public-key.pem")));
    assert.ok(calls.some((line) => line.includes("releases/latest")));
    assert.ok(calls.at(-1).startsWith("release edit"));
    assert.ok(calls.at(-1).includes("--notes-file " + notesFile));
    assert.equal(fs.readFileSync(edited, "utf8"), "yes");
    process.env.LATEST_AFTER_DOWNLOAD = "desktop-v0.19.3";
    assert.throws(() => promoteCandidate({ gh: cmd, repo: REPO, version, commit, receiptsFolder: receipts, folder: path.join(shim, "downloaded"), notesFile }), /Latest changed during validation/);
    assert.equal(fs.readFileSync(log, "utf8").split(/\r?\n/).filter(line => line.startsWith("release edit")).length, 1, "a newly required baseline must prevent a second edit");
    delete process.env.LATEST_AFTER_DOWNLOAD;
    fs.unlinkSync(log + ".latest");
    for (const platform of ["win32", "darwin"]) {
      const receipt = JSON.parse(fs.readFileSync(path.join(receipts, platform + "-0.19.1.json")));
      receipt.from = "0.20.1";
      fs.writeFileSync(path.join(receipts, platform + "-0.20.1.json"), JSON.stringify(receipt));
    }
    process.env.LATEST = "desktop-v0.20.1";
    assert.throws(() => promoteCandidate({ gh: cmd, repo: REPO, version, commit, receiptsFolder: receipts, folder: path.join(shim, "downloaded"), notesFile }), /current latest/);
    assert.equal(fs.readFileSync(edited, "utf8"), "yes", "newer latest must prevent a second edit");
    delete process.env.LATEST;
    process.env.LATEST_ERROR = "1";
    assert.throws(() => promoteCandidate({ gh: cmd, repo: REPO, version, commit, receiptsFolder: receipts, folder: path.join(shim, "downloaded"), notesFile }), /Could not verify/);
    assert.equal(fs.readFileSync(edited, "utf8"), "yes", "latest API errors must prevent promotion");
    for (const [name, value] of Object.entries(savedEnv)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  } finally { fs.rmSync(source, { recursive: true, force: true }); fs.rmSync(receipts, { recursive: true, force: true }); fs.rmSync(shim, { recursive: true, force: true }); }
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
