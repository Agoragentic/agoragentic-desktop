"use strict";

// Assemble a disposable app with a synthetic publisher. Only the two JSON
// receipts leave the runner. This path never builds installers or uses signing
// credentials, real Google clients or the stable distribution workflow.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const asar = require("@electron/asar");
const { verifyPublisherOAuth } = require("../src/release-oauth.cjs");

const root = path.resolve(__dirname, "..");
const dir = process.env.AG_GOOGLE_PUBLISHER_PACKAGE_DIR;
assert.ok(dir && path.isAbsolute(dir), "Supply a fresh absolute Google package test directory.");
const stage = path.join(dir, "stage");
const output = path.join(dir, "output");
const smoke = path.join(dir, "google-workspace");
const mac = process.platform === "darwin";
assert.ok((mac && process.arch === "arm64") ||
  (process.platform === "win32" && process.arch === "x64"), "Expected Apple Silicon or x64 Windows.");
const fixture = {
  DESKTOP_GOOGLE_CLIENT_ID: "123-fixture.apps.googleusercontent.com",
  DESKTOP_GOOGLE_CLIENT_SECRET: "synthetic-desktop-parameter",
  DESKTOP_APPLE_TEAM: "TESTTEAM00",
  DESKTOP_WINDOWS_PUBLISHER: "",
};

function node(script, args = [], extra = {}) {
  execFileSync(process.execPath, [script, ...args], {
    cwd: stage, stdio: "inherit", windowsHide: true,
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false", ...extra },
  });
}

function prepare() {
  fs.mkdirSync(dir); // Never reuse or remove caller-owned files.
  fs.mkdirSync(stage);
  for (const name of ["src", "ui", "scripts/configure-release.cjs", "package-lock.json"]) {
    fs.cpSync(path.join(root, name), path.join(stage, name), { recursive: true });
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const { productName, files, asarUnpack } = pkg.build;
  pkg.build = {
    appId: "com.agoragentic.desktop.googlefixture", productName, files, asarUnpack,
    asar: true, npmRebuild: false, electronVersion: pkg.devDependencies.electron,
    directories: { output }, win: { signAndEditExecutable: false },
    mac: { identity: "-", hardenedRuntime: false, notarize: false },
  };
  fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify(pkg, null, 2));
  node("scripts/configure-release.cjs", [], fixture);
}

function verify() {
  const staged = JSON.parse(fs.readFileSync(path.join(stage, "package.json"), "utf8"));
  const name = staged.build.productName;
  const expected = { ...fixture, PUBLISH: "true" };
  verifyPublisherOAuth(staged, staged, expected);
  node(path.join(root, "node_modules/electron-builder/cli.js"),
    ["--projectDir", stage, mac ? "--mac" : "--win", "dir", "--" + process.arch, "--publish", "never"]);
  const app = mac ? path.join(output, "mac-arm64", name + ".app", "Contents") : path.join(output, "win-unpacked");
  const archive = path.join(app, mac ? "Resources" : "resources", "app.asar");
  const packaged = JSON.parse(asar.extractFile(archive, "package.json").toString("utf8"));
  verifyPublisherOAuth(staged, packaged, expected);
  const exe = mac ? path.join(app, "MacOS", name) : path.join(app, name + ".exe");
  node(path.join(root, "scripts/smoke-google-workspace.cjs"), [exe],
    { PUBLISH: "true", AG_GOOGLE_SMOKE_DIR: smoke });
  const result = JSON.parse(fs.readFileSync(path.join(smoke, "receipt.json"), "utf8"));
  assert.equal(result.status, "passed");
  assert.equal(result.platform, process.platform);
  assert.equal(result.packagedSupport, true);
  assert.equal(result.providerCalls, false);
  assert.equal(result.realMail, false);
  assert.ok(result.checks.includes("packaged-publisher-ready-before-sign-in"));
  assert.ok(result.checks.includes("gmail-and-calendar-connect-buttons-enabled"));
  fs.writeFileSync(path.join(dir, "package-receipt.json"), JSON.stringify({
    platform: process.platform, arch: process.arch, version: packaged.version,
    source: process.env.GITHUB_SHA, syntheticPublisher: true, archiveVerified: true,
    status: "passed", providerCalls: false, realMail: false,
  }, null, 2));
}

if (process.argv[2] === "prepare") prepare();
else if (process.argv[2] === "verify") verify();
else throw Error("Specify prepare or verify.");
