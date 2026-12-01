"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const script = fs.readFileSync(path.join(root, "scripts", "accept-native-update.cjs"), "utf8");
const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "desktop-update-acceptance.yml"), "utf8");

test("native update acceptance uses signed feed IPC and isolated profile", () => {
  assert.match(script, /window\.workspace\.settings\("checkUpdates"\)/);
  assert.match(script, /never exposed its signed default feed/);
  assert.match(script, /window\.workspace\.settings\("setUpdates", \{ feedUrl: feed \}\)/, "an explicit HTTPS acceptance feed is applied only after default-feed verification");
  assert.match(script, /source\.feedUrl !== expectedDefaultSite/, "the installed default feed is checked first");
  assert.match(script, /window\.workspace\.settings\("restartToUpdate"\)/);
  assert.match(script, /AGORAGENTIC_DESKTOP_DATA/);
  assert.match(script, /codesign/);
  assert.match(script, /spctl/);
  assert.match(script, /mainProcessCount:1/);
  assert.match(script, /manifestSha256/);
  assert.match(script, /packageSha256/);
  assert.match(script, /candidateCommit/);
  assert.match(script, /native-update-acceptance:/);
});

test("native update acceptance is dispatch-only and covers both runners", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /runs-on: windows-2022/);
  assert.match(workflow, /runs-on: macos-15/);
  assert.match(workflow, /fetch-acceptance-installer.cjs 0\.19\.1/);
  assert.match(workflow, /xcrun stapler validate "\$dmg"/);
  assert.match(workflow, /chmod -R u\+rwX/);
  assert.match(workflow, /accept-native-update\.cjs/);
  assert.doesNotMatch(workflow, /publish-site-release|--publish/);
});

test("acceptance downloads use versioned native installer names", () => {
  const {installerName} = require("../scripts/fetch-acceptance-installer.cjs");
  assert.equal(installerName("0.19.2","darwin"), "Agoragentic-Desktop-0.19.2-macos-arm64.dmg");
  assert.throws(() => installerName("../other","win32"));
  assert.throws(() => installerName("0.19.2","linux"));
});
