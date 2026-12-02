"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { LAB_APP_ID, LAB_LABEL, LAB_INSTALL_DIR, labInstallerInclude, labPackageConfig } = require("../scripts/lab-build-config.cjs");

test("lab config disables shortcut and automatic first-run side effects", () => {
  const production = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  const lab = labPackageConfig(production);
  assert.equal(production.build.appId, "com.agoragentic.desktop");
  assert.equal(production.build.nsis.createDesktopShortcut, true);
  assert.equal(production.build.nsis.createStartMenuShortcut, true);
  assert.equal(production.build.nsis.runAfterFinish, true);
  assert.equal(lab.build.appId, LAB_APP_ID);
  assert.equal(lab.productName, LAB_LABEL);
  assert.equal(lab.build.nsis.createDesktopShortcut, false);
  assert.equal(lab.build.nsis.createStartMenuShortcut, false);
  assert.equal(lab.build.nsis.runAfterFinish, false);
  assert.equal(lab.build.nsis.shortcutName, LAB_LABEL);
  assert.equal(lab.build.nsis.uninstallDisplayName, LAB_LABEL);
  assert.notStrictEqual(lab, production);
  assert.notStrictEqual(lab.build, production.build);
  assert.notStrictEqual(lab.build.nsis, production.build.nsis);
});

test("lab config cannot inherit the production uninstall GUID and passes the real builder schema", async () => {
  const { validateConfiguration } = require("app-builder-lib/out/util/config/config");
  const production = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  production.build.nsis.guid = "3a394692-4bcb-5aad-921a-8443510ccfae";
  const lab = labPackageConfig(production);
  assert.equal(Object.hasOwn(lab.build.nsis, "guid"), false);
  assert.equal(production.build.nsis.guid, "3a394692-4bcb-5aad-921a-8443510ccfae");
  await validateConfiguration(lab.build, { isEnabled: false });
});

test("lab installer include isolates the default folder and removes first-run launch only", () => {
  const productionInclude = fs.readFileSync(path.join(__dirname, "..", "build", "installer.nsh"), "utf8");
  const labInclude = labInstallerInclude(productionInclude);
  assert.match(labInclude, new RegExp(LAB_INSTALL_DIR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(labInclude, /D:\\\\Agoragentic\\\\Agoragentic Desktop"/);
  assert.doesNotMatch(labInclude, /!macro customFinishPage/);
  assert.match(labInclude, /!macro customInstall[\s\S]*--updated/);
  assert.match(labInclude, /!macro customCheckAppRunning/);
});

test("lab builder uses the shared lab config helper and keeps loopback policy explicit", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "scripts", "build-update-candidate.cjs"), "utf8");
  assert.match(source, /lab-build-config\.cjs/);
  assert.match(source, /labPackageConfig\(pkg,/);
  assert.match(source, /labInstallerInclude\(productionInstallerInclude\)/);
  assert.match(source, /patchUpdaterForLoopback/);
  const policy = fs.readFileSync(path.join(__dirname, "..", "scripts", "candidate-update-policy.cjs"), "utf8");
  assert.match(policy, /AGORAGENTIC_ALLOW_LOOPBACK_FEED/);
  assert.match(policy, /127\.0\.0\.1:18443/);
  assert.doesNotMatch(policy, /192\.168|localhost/);
});
