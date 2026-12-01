"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { supportedBaselines } = require("../scripts/acceptance-baselines.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { validateAcceptanceReceipts } = require("../scripts/publish-site-release.cjs");

test("baseline rule deduplicates current Latest and caps future coverage at three versions", () => {
  assert.deepEqual(supportedBaselines("0.19.2"), ["0.19.1", "0.19.2"]);
  assert.deepEqual(supportedBaselines("0.19.5"), ["0.19.1", "0.19.2", "0.19.5"]);
  assert.throws(() => supportedBaselines("desktop-main"), /stable semver/);
});

test("manual acceptance of published Latest tests only older installations", () => {
  assert.deepEqual(supportedBaselines("0.19.2", { beforeVersion: "0.19.2" }), ["0.19.1"]);
  assert.deepEqual(supportedBaselines("0.19.5", { beforeVersion: "0.19.6" }), ["0.19.1", "0.19.2", "0.19.5"]);
  assert.throws(() => supportedBaselines("0.19.5", { beforeVersion: "0.19.2" }), /older than Latest/);
  assert.throws(() => supportedBaselines("0.19.1", { beforeVersion: "0.19.1" }), /No supported older/);
});

test("promotion rejects receipts that omit the newly advanced prior stable", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "agora-baseline-receipts-"));
  try {
    for (const platform of ["win32", "darwin"])
      for (const from of ["0.19.1", "0.19.2"])
        fs.writeFileSync(path.join(folder, platform + "-" + from + ".json"), JSON.stringify({ platform, from, version: "0.19.6", feed: "https://github.com/Agoragentic/agoragentic-desktop/releases/download/desktop-v0.19.6", autoRelaunched: true, chatPreserved: true, mainProcessCount: 1 }));
    assert.throws(() => validateAcceptanceReceipts({ folder, version: "0.19.6", feed: "https://github.com/Agoragentic/agoragentic-desktop/releases/download/desktop-v0.19.6", sources: supportedBaselines("0.19.5") }), /win32:0\.19\.5/);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
