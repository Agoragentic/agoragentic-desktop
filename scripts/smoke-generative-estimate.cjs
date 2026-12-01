"use strict";

// Source Electron smoke for the built-in Estimate effort starter.  This uses
// the bundled local starter model, a disposable D: profile, and no accounts.
const { _electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const executable = path.resolve(process.argv[2] || require("electron"));
const sourceLaunch = !process.argv[2];
const run = path.join(root, ".build-cache", `generative-estimate-${Date.now()}-${process.pid}`);
const profile = path.join(run, "profile");
const evidence = path.join(run, "evidence");
fs.mkdirSync(profile, { recursive: true }); fs.mkdirSync(evidence, { recursive: true });
const conversationId = "estimate-direct-chat";
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
  version: 1, setupComplete: true, agentRuntime: "prime",
  settings: { provider: "starter", model: "" },
  conversations: [{ id: conversationId, title: "Estimate effort", messages: [], updated: new Date().toISOString() }],
  workspace: { projects: [], agents: [] }, roomLibrary: { rooms: [], folders: [], pages: [], activity: [] },
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false },
}));

let desktop, page, rendererErrors = [];
const report = { executable, sourceLaunch, run, profile, checks: {} };
async function poll(fn, message, timeout = 180000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await fn(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 160)); }
  throw Error(message);
}
async function messages() {
  return page.evaluate(async id => (await window.workspace.chat("get", { id }))?.messages || [], conversationId);
}
async function launch() {
  desktop = await _electron.launch({ executablePath: executable, args: sourceLaunch ? [root] : [], env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, TEMP: run, TMP: run, ELECTRON_RUN_AS_NODE: undefined }, timeout: 45000 });
  page = await desktop.firstWindow(); page.setDefaultTimeout(20000);
  page.on("pageerror", error => rendererErrors.push(error.message));
  const runtime = await desktop.evaluate(({ app }) => ({ version: app.getVersion(), executable: process.execPath, pid: process.pid }));
  report.version = runtime.version; report.runtime = runtime;
  assert.equal(runtime.executable.toLowerCase(), executable.toLowerCase());
  await page.locator("#history").getByRole("button", { name: "Estimate effort", exact: true }).click();
}

(async () => {
  await launch();
  const starter = page.getByRole("region", { name: "Workspace content" }).getByRole("button", { name: "Estimate effort", exact: true });
  await starter.waitFor();
  await starter.click();
  const input = page.locator("textarea").last();
  assert.equal(await input.inputValue(), "Create an interactive estimate for 4 reviews at 15 minutes each, with 10 minutes of setup.");
  await page.getByRole("button", { name: /Send/ }).click();
  const assistant = await poll(async () => (await messages()).filter(item => item.role === "assistant" && item.generatedSurface).at(-1), "The local model did not persist an estimate surface.");
  const surface = assistant.generatedSurface;
  assert.equal(surface.kind, "calculator");
  assert.equal(assistant.runtime, "prime");
  assert.equal(surface.origin, "model");
  assert.equal(assistant.tools?.length || 0, 0);
  report.checks.runtime = assistant.runtime;
  const calculator = page.locator('[data-generated-surface="calculator"]').last();
  await calculator.waitFor();
  const inputs = calculator.locator('input[type="number"]');
  assert.equal(await inputs.count(), 3);
  assert.equal(await inputs.nth(0).inputValue(), "4");
  assert.equal(await inputs.nth(1).inputValue(), "15");
  assert.equal(await inputs.nth(2).inputValue(), "10");
  const initialText = await calculator.getByRole("status").innerText();
  assert.match(initialText, /70/);
  await inputs.nth(0).fill("5");
  const changedText = await calculator.getByRole("status").innerText();
  assert.match(changedText, /85/);
  report.checks.calculator = { kind: surface.kind, title: surface.title, inputs: [4, 15, 10], initialTotal: 70, changedQuantity: 5, changedTotal: 85, persisted: true, adjustable: true };
  report.rendererErrors = rendererErrors;
  fs.writeFileSync(path.join(evidence, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: true, report: path.join(evidence, "report.json"), version: report.version, initialTotal: 70, changedTotal: 85 }));
})().catch(async error => {
  report.error = String(error.stack || error); report.rendererErrors = rendererErrors;
  fs.writeFileSync(path.join(evidence, "failure.json"), JSON.stringify(report, null, 2));
  console.error(error.stack || error); process.exitCode = 1;
}).finally(async () => { if (desktop) await desktop.close().catch(() => {}); });
