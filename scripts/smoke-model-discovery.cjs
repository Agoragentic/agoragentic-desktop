"use strict";
// Real renderer/IPC timing, plus a stalled optional runtime to prove local
// choices remain usable and background results preserve the user's edits.
const { _electron: electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const evidence = fs.mkdtempSync(path.join(root, ".smoke-model-discovery-"));
const profile = path.join(evidence, "profile");
fs.mkdirSync(profile);
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({ version: 1, setupComplete: true,
  settings: { provider: "starter", model: "" }, conversations: [],
  autopilot: { paused: true, everEnabled: true }, usageReporting: { enabled: false } }));
let desktop;
const receipt = { platform: process.platform };
(async () => {
  desktop = await electron.launch({ executablePath: process.argv[2] || require("electron"), args: process.argv[2] ? [] : [root],
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1", ELECTRON_RUN_AS_NODE: undefined } });
  const page = await desktop.firstWindow();
  await page.waitForFunction(() => !!window.workspace);
  receipt.actual = await page.evaluate(async () => {
    const start = performance.now();
    const fast = await window.workspace.settings("chatModels", { snapshot: true });
    const pickerMs = performance.now() - start;
    const hw = performance.now();
    await Promise.all([window.workspace.library("hardware"), window.workspace.library("recommend")]);
    const coldHardwareMs = performance.now() - hw;
    const warm = performance.now();
    await Promise.all([window.workspace.library("hardware"), window.workspace.library("recommend")]);
    return { pickerMs, localChoices: fast.local.length, coldHardwareMs, warmHardwareMs: performance.now() - warm };
  });
  assert.ok(receipt.actual.pickerMs < 2000, "local picker waited for optional runtime discovery");
  await page.evaluate(async () => {
    const { openModelPicker } = await import("./model-picker.js");
    const fast = { current: { provider: "subscription", runtime: "codex", model: "test-model" }, local: [{ kind: "starter", id: "starter", label: "Starter" }],
      subscriptions: [{ id: "codex", label: "Codex", status: "checking", models: [] }], hosted: [{ id: "openai", label: "OpenAI", hasKey: true }], subscriptionsChecking: true };
    window.discoverySaved = null;
    const pending = new Promise(resolve => { window.finishDiscovery = () => resolve({ ...fast, subscriptionsChecking: false,
      subscriptions: [{ id: "codex", label: "Codex", status: "ready", models: [{ id: "test-model", label: "Test model", efforts: [] }] }] }); });
    window.pickerWork = openModelPicker({ settings: async (action, input) => {
      if (action === "chatModel") { window.discoverySaved = input; return input; }
      return input?.snapshot ? fast : pending;
    } });
  });
  const dialog = page.getByRole("dialog", { name: "Model for replies" });
  await dialog.getByLabel("Runtime", { exact: true }).waitFor();
  assert.equal(await dialog.getByLabel("Runtime", { exact: true }).inputValue(), "codex", "checking a subscription must not silently select local");
  assert.equal(await dialog.getByRole("button", { name: "Save", exact: true }).isEnabled(), false);
  await dialog.getByLabel("Runtime", { exact: true }).selectOption("local");
  assert.equal(await dialog.getByRole("button", { name: "Save", exact: true }).isEnabled(), true);
  await dialog.getByLabel("Runtime", { exact: true }).selectOption("provider:openai");
  await dialog.getByLabel("Model", { exact: true }).fill("my-chosen-model");
  await page.evaluate(async () => { window.finishDiscovery(); await window.pickerWork; });
  assert.equal(await dialog.getByLabel("Runtime", { exact: true }).inputValue(), "provider:openai");
  assert.equal(await dialog.getByLabel("Model", { exact: true }).inputValue(), "my-chosen-model");
  await page.screenshot({ path: path.join(evidence, "model-picker.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.discoverySaved), { kind: "provider", provider: "openai", model: "my-chosen-model" });
  receipt.stalledRuntime = { localUsable: true, draftPreserved: true };
  receipt.ok = true;
})().catch(error => { receipt.error = error.stack; process.exitCode = 1; }).finally(async () => {
  await desktop?.close().catch(() => {});
  fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ ...receipt, evidence }, null, 2));
});
