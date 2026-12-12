"use strict";

// Isolated native setup/model smoke. It never downloads a catalog model and
// never uses the user's normal Desktop data directory.
const { _electron: electron } = require("playwright-core");
const assert = require("node:assert/strict");
const { probeMacMetal } = require("./smoke-mac-metal.cjs");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const executablePath = path.resolve(process.argv[2] || require("electron"));
const sourceLaunch = !process.argv[2];
const evidence = fs.mkdtempSync(path.join(root, ".smoke-local-setup-"));
const profile = path.join(evidence, "profile");
fs.mkdirSync(profile, { recursive: true });
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
  version: 1,
  setupComplete: false,
  settings: { provider: "starter", model: "", theme: "light" },
  conversations: [],
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false, steps: [], receipts: [], events: [] },
  usageReporting: { enabled: false },
}));

const receipt = { platform: process.platform, arch: process.arch, executablePath, profile, evidence };
let desktop, page;
async function launch() {
  desktop = await electron.launch({ executablePath, args: sourceLaunch ? [root] : [], timeout: 60000,
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1", ELECTRON_RUN_AS_NODE: undefined } });
  page = await desktop.firstWindow();
  page.setDefaultTimeout(30000);
  await page.waitForFunction(() => !!window.workspace);
}
async function goChat() {
  const nav = page.locator('nav button[data-page="chat"]');
  if (await nav.count()) await nav.click();
  await page.locator("textarea").waitFor();
}

(async () => {
  await launch();
  receipt.hardware = await page.evaluate(() => window.workspace.setup("inspect"));
  receipt.mainProcessMemory = await desktop.evaluate(() => {
    const os = process.getBuiltinModule("node:os");
    return {
      node: process.version,
      uv: process.versions.uv,
      totalBytes: os.totalmem(),
      freeBytes: os.freemem(),
      availableBytes: typeof process.availableMemory === "function" ? process.availableMemory() : null,
    };
  });
  receipt.recommendation = await page.evaluate(() => window.workspace.library("recommend"));
  receipt.library = await page.evaluate(() => window.workspace.library("list"));
  assert.ok(receipt.hardware && Number.isFinite(receipt.hardware.freeDiskGiB), "hardware inspection did not return a bounded result");
  assert.ok(receipt.library && Array.isArray(receipt.library.catalog), "model-library inspection did not return a catalog");

  const proof = await page.evaluate(() => window.workspace.setup("verify", { provider: "starter" }));
  assert.ok(proof && proof.model, "starter verification returned no model");
  receipt.backend = proof.backend || null;
  receipt.replyMs = proof.replyMs;
  receipt.setupProof = { provider: proof.provider, model: proof.model, backend: proof.backend || null, replyMs: proof.replyMs };
  assert.equal(proof.backend, "cpu", "starter setup verification should use the explicit CPU starter path");
  const resources = sourceLaunch ? path.join(root, "vendor", "starter") : path.resolve(path.dirname(executablePath), "..", "Resources", "starter");
  receipt.metal = await probeMacMetal(resources);
  await page.evaluate(({ model }) => window.workspace.setup("finish", { provider: "starter", model }), { model: proof.model });
  // setup.finish commits through the main process; reload to exercise the same
  // renderer boot path a packaged user sees after completing setup.
  await page.reload();
  await page.waitForFunction(() => !!window.workspace);
  await goChat();

  const chat = await page.evaluate(() => window.workspace.chat("new"));
  await page.getByRole("button", { name: "Choose a chat model", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Model for replies" });
  await picker.getByRole("combobox", { name: "Runtime", exact: true }).selectOption("local");
  await picker.getByRole("combobox", { name: "Model", exact: true }).selectOption("starter");
  await picker.getByRole("button", { name: "Save", exact: true }).click();
  const settingsAfterPicker = await page.evaluate(() => window.workspace.settings("get"));
  assert.equal(settingsAfterPicker.provider, "starter");
  receipt.picker = { visible: true, selected: "starter" };
  await page.screenshot({ path: path.join(evidence, "setup-model-picker.png"), animations: "disabled" });

  let sent;
  const send = async () => {
    sent = await page.evaluate(({ id }) => window.workspace.chat("send", { id, text: "Reply with just hello." }), { id: chat.id });
  };
  if (process.platform === "darwin" && !sourceLaunch) {
    await require("./smoke-mac-game-mode.cjs").withMacGame(page, send);
    receipt.primeDuringFullscreen = true;
  } else await send();
  const reply = sent.messages?.find(message => message.role === "assistant") || sent.messages?.at(-1);
  assert.ok(reply?.content?.trim(), "simple local Prime chat returned no text");
  receipt.reply = { model: reply.model || null, runtime: reply.runtime || null, text: String(reply.content).slice(0, 240) };
  assert.equal(reply.runtime, "prime", "simple smoke reply did not use Prime");
  await page.screenshot({ path: path.join(evidence, "setup-simple-prime.png"), animations: "disabled" });

  await desktop.close(); desktop = null;
  await launch();
  const restored = await page.evaluate(id => window.workspace.chat("get", { id }), chat.id);
  const restoredSettings = await page.evaluate(() => window.workspace.settings("get"));
  assert.ok(restored?.messages?.some(message => message.role === "assistant" && message.content === reply.content), "chat reply did not survive restart");
  assert.equal(restoredSettings.provider, "starter");
  receipt.restart = { chatPreserved: true, provider: restoredSettings.provider, setupComplete: restoredSettings.setupComplete === true };
  receipt.ok = true;
  fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ ok: true, platform: receipt.platform, backend: receipt.backend, metal: receipt.metal, reply: receipt.reply, recommendation: receipt.recommendation?.id || null, restart: receipt.restart, evidence }, null, 2));
})().catch(async error => {
  receipt.error = error.stack || error.message;
  if (error.metalDiagnostics) receipt.metalDiagnostics = error.metalDiagnostics;
  fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.error(receipt.error);
  console.error(JSON.stringify({ ok: false, evidence }));
  process.exitCode = 1;
}).finally(async () => { await desktop?.close().catch(() => {}); });
