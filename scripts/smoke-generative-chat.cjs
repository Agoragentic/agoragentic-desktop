"use strict";

// Verifies the normal direct-chat generated surface using the real local starter.
// The profile and evidence stay on D: and never use a connected account.
const { _electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const executable = path.resolve(process.argv[2] || require("electron"));
const sourceLaunch = !process.argv[2];
const stamp = `${Date.now()}-${process.pid}`;
const run = path.join(root, ".build-cache", `generative-chat-${stamp}`);
const profile = path.join(run, "profile");
const evidence = path.join(run, "evidence");
fs.mkdirSync(profile, { recursive: true }); fs.mkdirSync(evidence, { recursive: true });
const conversationId = "generative-direct-chat";
const state = {
  version: 1, setupComplete: true, agentRuntime: "prime",
  settings: { provider: "starter", model: "" },
  conversations: [{ id: conversationId, title: "New conversation", messages: [], updated: new Date().toISOString() }],
  workspace: { projects: [], agents: [] },
  roomLibrary: { rooms: [], folders: [], pages: [], activity: [] },
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false },
};
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(state));

let desktop, page, rendererErrors = [], conversationTitle = "New conversation";
const report = { version: null, executable, sourceLaunch, run, profile, checks: {} };
async function poll(fn, message, timeout = 180000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await fn(); if (value) return value; await new Promise(r => setTimeout(r, 160)); }
  throw Error(message);
}
async function messages() {
  return page.evaluate(async id => { const value = await window.workspace.chat("get", { id }); return value?.messages || value || []; }, conversationId);
}
async function launch() {
  desktop = await _electron.launch({ executablePath: executable, args: sourceLaunch ? [root] : [], env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, TEMP: run, TMP: run, ELECTRON_RUN_AS_NODE: undefined }, timeout: 45000 });
  page = await desktop.firstWindow(); page.setDefaultTimeout(20000);
  page.on("pageerror", error => rendererErrors.push(error.message));
  const runtime = await desktop.evaluate(({ app }) => ({ version: app.getVersion(), executable: process.execPath, pid: process.pid }));
  report.version = runtime.version; report.runtime = runtime;
  assert.equal(runtime.executable.toLowerCase(), executable.toLowerCase());
  const history = page.locator("#history").getByRole("button", { name: conversationTitle, exact: true });
  await history.click();
}

(async () => {
  await launch();
  const starter = page.getByRole("button", { name: "Compare options", exact: true });
  await starter.waitFor();
  await starter.click();
  const input = page.locator("textarea").last();
  assert.match(await input.inputValue(), /compare|table/i);
  await input.fill("Compare two supplied local release options in a table. Alpha has 12 minutes of setup and Beta has 7 minutes of setup. Use exactly the supplied values and include columns Option and Setup minutes.");
  await page.getByRole("button", { name: /Send/ }).click();
  const assistant = await poll(async () => (await messages()).filter(item => item.role === "assistant" && item.generatedSurface).at(-1), "The local direct chat did not persist a generated surface.");
  const surface = assistant.generatedSurface;
  assert.equal(surface.schema, "agoragentic.generated-surface.v1");
  assert.equal(surface.kind, "table");
  assert.equal(surface.origin, "model");
  assert.ok(typeof surface.title === "string" && surface.title.trim());
  assert.deepEqual(surface.columns, ["Option", "Setup minutes"]);
  assert.ok(surface.rows.some(row => row[0] === "Alpha" && /^12\b/.test(String(row[1]))));
  assert.ok(surface.rows.some(row => row[0] === "Beta" && /^7\b/.test(String(row[1]))));
  const card = page.locator('[data-generated-surface="table"]').last();
  await card.waitFor();
  assert.equal(await card.locator(".intelligent-answer-heading strong").textContent(), surface.title);
  assert.deepEqual(await card.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent))), surface.rows);
  assert.ok(await card.getByRole("button", { name: /Sort by/ }).count() >= 2);
  const sort = card.getByRole("button", {name: "Sort by Setup minutes"});
  await sort.click();
  assert.equal(await card.locator("tbody tr").first().locator("td").first().textContent(), "Beta");
  await sort.click();
  assert.equal(await card.locator("tbody tr").first().locator("td").first().textContent(), "Alpha");
  const filter = card.getByRole("searchbox"); await filter.fill("Alpha");
  assert.equal(await card.locator("tbody tr").count(), 1);
  assert.equal(await card.locator("tbody td").first().textContent(), "Alpha");
  await filter.fill("");
  report.checks.generatedSurface = { kind: surface.kind, title: surface.title, columns: surface.columns, rows: surface.rows, persisted: true, localInteraction: true, sorted: true, filtered: true };
  await page.screenshot({ path: path.join(evidence, "generated-surface.png"), fullPage: true });
  conversationTitle = (await page.evaluate(async id => (await window.workspace.chat("get", { id })).title, conversationId));
  await desktop.close(); await launch();
  await poll(async () => page.locator('[data-generated-surface="table"]').count(), "The persisted generated surface did not re-render after restart.");
  const restored = (await messages()).find(item => item.role === "assistant" && item.generatedSurface);
  assert.deepEqual(restored.generatedSurface, surface);
  assert.deepEqual(rendererErrors, []);
  report.checks.persistedAfterRestart = true; report.rendererErrors = rendererErrors; report.launches = 2;
  fs.writeFileSync(path.join(evidence, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: true, report: path.join(evidence, "report.json"), version: report.version, kind: surface.kind }));
})().catch(async error => {
  report.error = String(error.stack || error); report.rendererErrors = rendererErrors;
  fs.writeFileSync(path.join(evidence, "failure.json"), JSON.stringify(report, null, 2));
  console.error(error.stack || error); process.exitCode = 1;
}).finally(async () => { if (desktop) await desktop.close().catch(() => {}); });
