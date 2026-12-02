"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const script = fs.readFileSync(path.join(root, "scripts", "accept-native-update.cjs"), "utf8");
const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "desktop-update-acceptance.yml"), "utf8");

test("installer exit failures and unknown observations cannot qualify a release", () => {
  const { requireInstallerExit } = require("../scripts/accept-native-update.cjs");
  assert.doesNotThrow(() => requireInstallerExit({status:"observed",observed:[{status:"exited",exitCode:0}]}));
  for (const observed of [null,{status:"not-observed",observed:[]},{status:"observed",observed:[{status:"unknown",exitCode:null}]},{status:"observed",observed:[{status:"exited",exitCode:23}]}]) {
    assert.throws(() => requireInstallerExit(observed), /verified successful exit/);
  }
});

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
  assert.match(workflow, /DESKTOP_ACCEPT_CANDIDATE_COMMIT: \$\{\{ github\.event_name != 'workflow_dispatch' && github\.sha \|\| '' \}\}/);
  assert.match(workflow, /DESKTOP_ACCEPT_DIAGNOSTIC: \$\{\{ github\.event_name == 'workflow_dispatch' \}\}/);
  assert.match(workflow, /inputs\.feed_url/);
});

test("failure receipt preserves installed payload version and installer outcome without secret-bearing command lines", async () => {
  const os = require("node:os");
  const asar = require("@electron/asar");
  const { failureEvidence } = require("../scripts/accept-native-update.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-failure-evidence-"));
  try {
    const source = path.join(dir, "source");
    const appDir = process.platform === "win32" ? path.join(dir, "install") : path.join(dir, "install", "Contents", "MacOS");
    const resources = process.platform === "win32" ? path.join(appDir, "resources") : path.resolve(appDir, "../Resources");
    fs.mkdirSync(source, { recursive: true });
    fs.mkdirSync(resources, { recursive: true });
    fs.writeFileSync(path.join(source, "package.json"), JSON.stringify({ version: "0.19.1" }));
    await asar.createPackage(source, path.join(resources, "app.asar"));
    const receipt = path.join(dir, "failure.json");
    const observation = { status: "observed", observed: [{ pid: 123, exitCode: 23, status: "exited" }] };
    const result = failureEvidence(path.join(appDir, "Agoragentic Desktop.exe"), "0.19.5", receipt, Error("synthetic timeout"), { stage: "waiting-for-new-installation", installerObservation: observation });
    assert.equal(result.ok, false);
    assert.equal(result.asarVersion, "0.19.1");
    assert.equal(result.expected, "0.19.5");
    assert.deepEqual(result.diagnostic.installerObservation, observation);
    assert.deepEqual(JSON.parse(fs.readFileSync(receipt)), result);
    assert.doesNotMatch(JSON.stringify(result), /CommandLine|EnvironmentVariables/);
  } finally {
    // Let the archive stream's close callback release its Windows file handle.
    // Synchronous retry sleeps block that callback on a loaded runner.
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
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
