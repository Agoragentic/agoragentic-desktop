"use strict";
const { _electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const executable = path.resolve(process.argv[2] || require("electron"));
const sourceLaunch = !process.argv[2];
const run = fs.mkdtempSync(path.join(root, ".smoke-generative-room-"));
const profile = path.join(run, "profile"), reportDir = path.join(run, "evidence");
fs.mkdirSync(profile, { recursive: true }); fs.mkdirSync(reportDir, { recursive: true });
const roomId = "generative-room", conversationId = "generative-conversation", agentId = "generative-agent";
const state = {
  version: 1, setupComplete: true, settings: { provider: "starter", model: "" }, agentRuntime: "prime",
  conversations: [{ id: conversationId, title: "Generative planning room", updated: new Date().toISOString(), messages: [], roomId }],
  workspace: { projects: [], agents: [{ id: agentId, name: "Planner", goal: "Turn requests into concise plans", status: "available" }] },
  roomLibrary: { rooms: [{ id: roomId, name: "Generative planning room", ownerAgentId: agentId, memberAgentIds: [agentId], conversationIds: [conversationId] }], folders: [], pages: [], activity: [] },
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false },
};
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(state));
let desktop, page, errors = [];
const report = { version: null, executable, sourceLaunch, run, profile, checks: {} };
async function poll(fn, message, timeout = 180000) { const end = Date.now() + timeout; while (Date.now() < end) { const value = await fn(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 150)); } throw Error(message); }
async function launch() {
  desktop = await _electron.launch({ executablePath: executable, args: sourceLaunch ? [root] : [], env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, TEMP: run, TMP: run, ELECTRON_RUN_AS_NODE: undefined }, timeout: 45000 });
  page = await desktop.firstWindow(); page.setDefaultTimeout(20000);
  page.on("pageerror", error => errors.push(error.message));
  const runtime = await desktop.evaluate(({ app }) => ({ version: app.getVersion(), executable: process.execPath, pid: process.pid }));
  report.version = runtime.version; report.runtime = runtime;
  assert.equal(runtime.executable.toLowerCase(), executable.toLowerCase());
  await page.getByRole("button", { name: "Generative planning room", exact: true }).click();
}
async function messageState() {
  return page.evaluate(async id => { const value = await window.workspace.chat("get", { id }); return value?.messages || value || []; }, conversationId);
}
(async () => {
  await launch();
  const input = page.locator("textarea").last();
  await input.fill("Make an onboarding checklist for my software team with these three checks in order: confirm room members, review the plan, verify the receipt. Keep each item to one sentence.");
  await page.getByRole("button", { name: /Send/ }).click();
  const assistant = await poll(async () => {
    const messages = await messageState();
    const rows = messages.filter(item => item.role === "assistant" && item.content);
    return rows.at(-1) || null;
  }, "The local room did not return an assistant message.");
  assert.equal(assistant.generatedSurface?.schema, "agoragentic.generated-surface.v1", "The room reply did not persist a validated generated surface.");
  assert.equal(assistant.generatedSurface.kind, "checklist");
  const surface = assistant.generatedSurface;
  assert.equal(surface.origin, "model");
  const checklist = page.locator('[data-generated-surface="checklist"]');
  await checklist.waitFor();
  assert.equal(await page.locator(".intelligent-checklist").count(), 1);
  assert.equal(await checklist.locator(".intelligent-answer-heading strong").innerText(), surface.title);
  assert.deepEqual(await checklist.locator("label span").allTextContents(), surface.items);
  const original = page.locator(".intelligent-original");
  await original.locator("summary").click();
  assert.equal(await original.locator("p").textContent(), assistant.content);
  await original.locator("summary").click();
  const itemCount = await checklist.locator("input[type=checkbox]").count();
  assert.equal(itemCount, 3);
  assert.match(surface.items[0], /member/i);
  assert.match(surface.items[1], /plan/i);
  assert.match(surface.items[2], /receipt/i);
  assert.equal(await checklist.locator("input:checked").count(), 0);
  await checklist.locator("input").first().check();
  assert.equal(await checklist.locator("input:checked").count(), 1);
  assert.equal(await page.locator(".intelligent-checklist-count").last().textContent(), "1 / " + itemCount);
  report.checks.generatedSurface = { kind: "checklist", persisted: assistant.generatedSurface, items: itemCount, source: surface.source, userCheckedOne: true, answerPreview: assistant.content.slice(0, 700) };
  assert.equal(await checklist.getByRole("button").count(), 0, "Checklist must not expose an external action control.");
  await desktop.close(); await launch();
  const reopened = page.locator('[data-generated-surface="checklist"]');
  await reopened.waitFor();
  assert.equal(await reopened.locator("input:checked").count(), 1, "The checked item must survive restart.");
  assert.deepEqual(await reopened.locator("label span").allTextContents(), surface.items);
  assert.equal(await reopened.getAttribute("aria-label"), surface.title);
  assert.deepEqual((await messageState()).find(message => message.generatedSurface)?.generatedSurface, surface);
  report.checks.progressSurvivedRestart = true;
  assert.deepEqual(errors, []);
  report.checks.persistedMessage = true; report.checks.noExternalAction = true; report.launches = 2; report.rendererErrors = errors;
  fs.writeFileSync(path.join(reportDir, "report.json"), JSON.stringify(report, null, 2));
  await page.screenshot({ path: path.join(reportDir, "generated-checklist.png") });
  console.log(JSON.stringify({ ok: true, report: path.join(reportDir, "report.json"), version: report.version, kind: "checklist", items: itemCount }));
})().catch(async error => { report.error = String(error.stack || error); report.rendererErrors = errors; fs.writeFileSync(path.join(reportDir, "failure.json"), JSON.stringify(report, null, 2)); console.error(error.stack || error); process.exitCode = 1; }).finally(async () => { if (desktop) await desktop.close().catch(() => {}); });
