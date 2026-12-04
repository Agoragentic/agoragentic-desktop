"use strict";
const { readSmokeWorkspace } = require("./smoke-workspace-storage.cjs");
// Real local inference and renderer test. Reuses the checksum-verified model on D:.
const { _electron: electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const root = path.resolve(__dirname, "..");
const evidence = fs.mkdtempSync(path.join(root, ".smoke-model-experience-"));
const profile = path.join(evidence, "profile");
const modelDirectory = process.env.MODEL_TEST_DIRECTORY || "D:/Agoragentic/Models";
const executablePath = process.argv[2] ? path.resolve(process.argv[2]) : require("electron");
const args = process.argv[2] ? [] : [root];
const receipt = { evidence, executablePath, modelDirectory };
fs.mkdirSync(profile, { recursive: true });
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
  version: 1, conversations: [], settings: { provider: "starter", model: "", theme: "light" },
  modelLibrary: { directory: modelDirectory, models: {} },
  autopilot: { paused: true, everEnabled: true, running: false },
}));
const log = message => console.log(new Date().toISOString(), message);
let desktop, page;
async function launch() {
  desktop = await electron.launch({ executablePath, args, timeout: 60000,
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1", ELECTRON_RUN_AS_NODE: undefined } });
  page = await desktop.firstWindow();
  page.setDefaultTimeout(30000);
  await page.waitForFunction(() => !!window.workspace);
}
async function newChat() {
  await page.locator("#add-chat").click();
  await page.locator("#create-chat-menu").getByRole("button", { name: "New conversation", exact: true }).click();
}
(async () => {
  await launch();
  await page.getByRole("button", { name: "Set up a local model", exact: true }).click();
  await page.locator(".setup-primary:not([disabled])").waitFor({ timeout: 60000 });
  receipt.hardware = await page.evaluate(() => window.workspace.library("hardware"));
  receipt.recommended = await page.evaluate(() => window.workspace.library("recommend"));
  assert.ok(receipt.recommended, "This test machine needs a recommended catalog model");
  const existing = path.join(modelDirectory, receipt.recommended.file);
  assert.ok(fs.existsSync(existing), "Inventory the recommended model first; this smoke must not download a duplicate");
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(existing)) hash.update(chunk);
  assert.equal(hash.digest("hex"), receipt.recommended.sha256, "Only reuse the exact pinned model; never replace an unknown file");
  receipt.bytesBefore = fs.statSync(existing).size;
  receipt.modelMtimeBefore = fs.statSync(existing).mtimeMs;
  await page.screenshot({ path: path.join(evidence, "setup-recommendation.png"), animations: "disabled" });
  log("Testing recommended model: " + receipt.recommended.label);
  await page.locator(".setup-primary").click();
  await page.waitForFunction(() => {
    const button = document.querySelector('.setup-primary');
    return !button || (button.textContent === 'Retry quick setup' && !button.disabled);
  }, undefined, { timeout: 240000 });
  if (await page.locator('.setup-primary').count()) {
    receipt.setupRetryReason = await page.locator('.setup-progress').innerText();
    log("Retrying after safe setup failure: " + receipt.setupRetryReason);
    await page.locator('.setup-primary').click();
  }
  await page.locator('nav button[data-page="chat"]').waitFor({ timeout: 240000 });
  receipt.routing = await page.evaluate(() => window.workspace.settings("workRouting"));
  assert.equal(receipt.routing.enabled, true);
  assert.equal(receipt.routing.ready, true);
  assert.equal(receipt.routing.model.model, receipt.recommended.id);
  receipt.setupProof = readSmokeWorkspace(profile).modelLibrary.models[receipt.recommended.id].testReceipt;
  assert.equal(receipt.setupProof.check, "real-reply");
  assert.equal(fs.statSync(existing).mtimeMs, receipt.modelMtimeBefore, "Reused model file must not be replaced");
  assert.equal(fs.statSync(existing).size, receipt.bytesBefore);
  log("Setup completed using existing model; selecting starter through chat UI");
  await newChat();
  const picker = page.getByRole("button", { name: "Choose a chat model", exact: true });
  assert.match(await picker.innerText(), /Change model/);
  await picker.click();
  const dialog = page.getByRole("dialog", { name: "Model for replies" });
  await dialog.getByLabel("Runtime", { exact: true }).selectOption("local");
  await dialog.getByLabel("Model", { exact: true }).selectOption("starter");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Model setup", exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.workspace.settings("get"))).provider, "starter");
  await page.screenshot({ path: path.join(evidence, "chat-switch-model.png"), animations: "disabled" });
  await page.locator("textarea").fill("Compare two ways to test a calculator function. Give exactly two short bullets. Do not browse, change files, or schedule anything.");
  await page.getByRole("button", { name: /^Send/ }).click();
  log("Waiting for real routed Prime response");
  await page.getByLabel("Model handoff", { exact: true }).waitFor({ timeout: 240000 });
  const chats = await page.evaluate(() => window.workspace.chat("list"));
  for (const chat of chats) {
    const full = await page.evaluate(id => window.workspace.chat("get", { id }), chat.id);
    const result = full.messages.find(m => m.role === "assistant" && m.modelRouting?.automatic);
    if (result) { receipt.chatId = chat.id; receipt.response = result; break; }
  }
  assert.equal(receipt.response.model, receipt.recommended.id);
  assert.equal(receipt.response.runtime, "prime");
  assert.equal(receipt.response.modelRouting.from.provider, "starter");
  assert.ok(receipt.response.content.trim());
  await page.screenshot({ path: path.join(evidence, "routed-response.png"), animations: "disabled" });
  await desktop.close(); desktop = null;
  log("Restarting installed route and checking durable receipt");
  await launch();
  const restored = await page.evaluate(id => window.workspace.chat("get", { id }), receipt.chatId);
  const response = restored.messages.find(m => m.modelRouting?.automatic);
  assert.equal(response.content, receipt.response.content);
  assert.equal(response.model, receipt.recommended.id);
  assert.equal((await page.evaluate(() => window.workspace.settings("workRouting"))).ready, true);
  assert.equal((await page.evaluate(() => window.workspace.settings("get"))).provider, "starter");
  receipt.restartPreserved = true;
  log("Checking a simple reply stays on the included starter");
  const simple = await page.evaluate(async () => {
    const chat = await window.workspace.chat("new");
    await window.workspace.chat("send", { id: chat.id, text: "Reply with just hello." });
    return window.workspace.chat("get", { id: chat.id });
  });
  const simpleReply = simple.messages.at(-1);
  assert.equal(simpleReply.role, "assistant");
  assert.ok(simpleReply.content.trim());
  assert.notEqual(simpleReply.model, receipt.recommended.id);
  assert.ok(!simpleReply.modelRouting?.automatic);
  receipt.simpleReply = { model: simpleReply.model, automatic: false, text: simpleReply.content };
  receipt.ok = true;
  fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2));
  log("PASS " + evidence);
})().catch(async error => {
  receipt.error = error.stack || error.message;
  fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2));
  await page?.screenshot({ path: path.join(evidence, "failure.png") }).catch(() => {});
  console.error(receipt.error); console.error("Evidence:", evidence); process.exitCode = 1;
}).finally(async () => { await desktop?.close().catch(() => {}); });
