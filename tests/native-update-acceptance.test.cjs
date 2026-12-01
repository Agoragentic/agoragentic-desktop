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
  assert.match(script, /Remember that this installation has acceptance marker/);
  assert.match(script, /appAsarSha256/);
  assert.match(script, /downloadedPackage\(profile, signed\.manifest\)/);
});

test("native update acceptance covers both published baselines on both runners", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /runs-on: windows-2022/);
  assert.match(workflow, /runs-on: macos-15/);
  assert.match(workflow, /chmod -R u\+rwX/);
  assert.match(workflow, /fetch-acceptance-installer\.cjs \$env:DESKTOP_ACCEPT_SOURCE_VERSION/);
  assert.match(workflow, /jobs:\n  baselines:/);
  assert.match(workflow, /source_version: .*fromJSON\(needs\.baselines\.outputs\.source_versions\)/);
  assert.match(workflow, /accept-native-update\.cjs/);
  assert.doesNotMatch(workflow, /publish-site-release|--publish/);
});

test("candidate acceptance can be called with an exact GitHub release-download feed", () => {
  assert.match(workflow, /workflow_call:/);
  assert.match(workflow, /feed_url:/);
  assert.match(workflow, /DESKTOP_ACCEPT_FEED:/);
  assert.match(workflow, /DESKTOP_ACCEPT_CANDIDATE_COMMIT: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /inputs\.feed_url/);
});

test("stable release stages a prerelease candidate and promotes only after the reusable matrix", () => {
  const release = fs.readFileSync(path.join(root, ".github", "workflows", "desktop-release.yml"), "utf8");
  assert.match(release, /candidate:/);
  assert.match(release, /--publish --prerelease/);
  assert.match(release, /native-upgrade:/);
  assert.match(release, /uses: \.\/\.github\/workflows\/desktop-update-acceptance\.yml/);
  assert.match(release, /--promote --candidate-commit/);
  assert.doesNotMatch(release, /candidate:[\s\S]{0,1200}--publish\s*$/m);
});

test("acceptance downloads use versioned native installer names", () => {
  const {installerName} = require("../scripts/fetch-acceptance-installer.cjs");
  assert.equal(installerName("0.19.2","darwin"), "Agoragentic-Desktop-0.19.2-macos-arm64.dmg");
  assert.throws(() => installerName("../other","win32"));
  assert.throws(() => installerName("0.19.2","linux"));
});
