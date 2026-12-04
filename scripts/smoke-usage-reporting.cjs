"use strict";
const { readSmokeWorkspace } = require("./smoke-workspace-storage.cjs");
// Real renderer/main IPC and restart checks in a new, isolated profile.
const { _electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const executablePath = path.resolve(process.argv[2] || require("electron"));
const run = path.join(root, ".build-cache", `usage-reporting-${Date.now()}`);
const profile = path.join(run, "profile");
fs.mkdirSync(profile, { recursive: true });
const canary = "PRIVATE-CONTENT-MUST-NOT-APPEAR-IN-USAGE";
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
  version: 1, setupComplete: true,
  settings: { provider: "starter", model: "" },
  conversations: [{ id: "privacy-canary", title: canary, messages: [{ role: "user", content: canary }] }],
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false },
}));
const report = { executablePath, profile, checks: {}, rendererErrors: [] };
let desktop, page;
const state = () => readSmokeWorkspace(profile);
async function launch() {
  desktop = await _electron.launch({ executablePath, args: process.argv[2] ? [] : [root], timeout: 60000,
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1", ELECTRON_RUN_AS_NODE: undefined } });
  page = await desktop.firstWindow(); page.setDefaultTimeout(20000);
  page.on("pageerror", e => report.rendererErrors.push(e.message));
  report.version = await desktop.evaluate(({ app }) => app.getVersion());
  await page.locator('[data-page="settings"]').click();
  await page.getByRole("button", { name: "Privacy & data", exact: true }).click();
}
const snapshot = () => page.evaluate(() => window.workspace.settings("usageReporting"));
const toggle = () => page.getByRole("switch", { name: "Share basic app usage" });
async function settle(enabled) {
  await page.waitForFunction(value => {
    const input = document.querySelector('[aria-label="Share basic app usage"]');
    return input && !input.disabled && input.checked === value;
  }, enabled);
}
(async () => {
  await launch();
  await settle(false);
  let current = await snapshot();
  assert.equal(current.enabled, false);
  assert.ok(!state().usageReporting?.installationId);
  await page.getByText("Preview the report", { exact: true }).click();
  const preview = await page.locator(".usage-report-preview").textContent();
  assert.ok(!preview.includes(canary));
  assert.deepEqual(Object.keys(JSON.parse(preview)).sort(), ["consentVersion", "installationId", "day", "version", "platform", "arch", "event"].sort());
  report.checks.defaultOffNoIdAndAllowlistedPreview = true;
  await toggle().check(); await settle(true);
  current = await snapshot();
  assert.equal(current.enabled, true); assert.equal(current.suppressed, true);
  const firstId = current.preview.installationId;
  assert.match(firstId, /^[0-9a-f-]{36}$/i);
  assert.ok(!current.lastSentDay);
  assert.equal(JSON.stringify(current.preview).includes(canary), false);
  report.checks.explicitConsentSavedWithoutTestTraffic = true;
  await desktop.close(); desktop = null;
  await launch(); await settle(true);
  assert.equal((await snapshot()).preview.installationId, firstId);
  report.checks.choiceAndIdSurviveRestart = true;
  await toggle().uncheck(); await settle(false);
  assert.ok(!state().usageReporting?.installationId);
  assert.ok(!state().usageReporting?.lastSentDay);
  await toggle().check(); await settle(true);
  assert.notEqual((await snapshot()).preview.installationId, firstId);
  await toggle().uncheck(); await settle(false);
  report.checks.optOutClearsIdAndReenableRotates = true;
  const rejected = await page.evaluate(async () => {
    try { await window.workspace.settings("setUsageReporting", { enabled: true, consentVersion: "old", secret: "test" }); return false; }
    catch { return true; }
  });
  assert.equal(rejected, true); assert.equal((await snapshot()).enabled, false);
  report.checks.invalidConsentRejected = true;
  assert.ok(JSON.stringify(state().conversations).includes(canary));
  assert.deepEqual(report.rendererErrors, []);
  await page.screenshot({ path: path.join(run, "privacy-settings.png"), fullPage: true, animations: "disabled" });
  report.ok = true;
})().catch(e => { report.error = String(e.stack || e); process.exitCode = 1; }).finally(async () => {
  if (desktop) await desktop.close().catch(() => {});
  fs.writeFileSync(path.join(run, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: report.ok === true, report: path.join(run, "report.json"), error: report.error }));
});
