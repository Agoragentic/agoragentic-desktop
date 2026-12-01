"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { SITE, REPO, compareVersions, validateSiteSet } = require("../scripts/publish-site-release.cjs");

test("site release uses canonical repository and refuses version downgrades", () => {
  assert.equal(REPO, "Agoragentic/agoragentic-desktop");
  assert.equal(compareVersions("0.20.0", "0.19.9"), 1);
  assert.equal(compareVersions("0.19.0", "0.19.0"), 0);
  assert.equal(compareVersions("0.19.0-rc.1", "0.19.0"), -1);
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
    fs.writeFileSync(path.join(dir, "stray.txt"), "not allowed");
    assert.throws(() => validateSiteSet({ version, folder: dir, publicKeyPem: key.publicKey.export({ type: "spki", format: "pem" }) }), /unlisted/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
