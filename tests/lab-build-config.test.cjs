"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { LAB_APP_ID, LAB_LABEL, labPackageConfig } = require("../scripts/lab-build-config.cjs");

test("lab config disables shortcut and automatic first-run side effects", () => {
  const production = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  const lab = labPackageConfig(production);
  assert.equal(production.build.appId, "com.agoragentic.desktop");
  assert.equal(production.build.nsis.createDesktopShortcut, true);
  assert.equal(production.build.nsis.createStartMenuShortcut, true);
  assert.equal(production.build.nsis.runAfterFinish, true);
  assert.equal(lab.build.appId, LAB_APP_ID);
  assert.equal(lab.build.nsis.createDesktopShortcut, false);
  assert.equal(lab.build.nsis.createStartMenuShortcut, false);
  assert.equal(lab.build.nsis.runAfterFinish, false);
  assert.equal(lab.build.nsis.shortcutName, LAB_LABEL);
  assert.equal(lab.build.nsis.uninstallerDisplayName, LAB_LABEL);
  assert.notStrictEqual(lab, production);
  assert.notStrictEqual(lab.build, production.build);
  assert.notStrictEqual(lab.build.nsis, production.build.nsis);
});

test("lab builder uses the shared lab config helper and keeps loopback policy explicit", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "scripts", "build-update-candidate.cjs"), "utf8");
  assert.match(source, /lab-build-config\.cjs/);
  assert.match(source, /labPackageConfig\(pkg\)/);
  assert.match(source, /patchUpdaterForLoopback/);
  const policy = fs.readFileSync(path.join(__dirname, "..", "scripts", "candidate-update-policy.cjs"), "utf8");
  assert.match(policy, /AGORAGENTIC_ALLOW_LOOPBACK_FEED/);
  assert.match(policy, /127\.0\.0\.1:18443/);
  assert.doesNotMatch(policy, /192\.168|localhost/);
});
