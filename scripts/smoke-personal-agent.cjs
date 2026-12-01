"use strict";
const { _electron: electron } = require("playwright-core");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const assert = require("node:assert/strict");
const root = path.join(__dirname, "..");
const evidence = fs.mkdtempSync(path.join(root, ".smoke-personal-agent-"));
const profile = path.join(evidence, "profile");
const executable = process.argv[2] ? path.resolve(process.argv[2]) : require("electron");
const args = process.argv[2] ? [] : [root];
(async () => {
  let desktop;
  try {
    desktop = await electron.launch({ executablePath: executable, args, timeout: 45000, env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, ELECTRON_RUN_AS_NODE: undefined } });
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(20000);
    const settings = await page.evaluate(() => window.workspace.settings("get"));
    if (!settings.setupComplete) {
      await page.getByRole("button", { name: "Sign in to GitHub",exact:true }).waitFor();
      await page.getByRole("button", { name: "Set up a local model",exact:true }).click();
      await page.getByRole("button", { name: "Open workspace without setup" }).click();
      await page.locator('nav button[data-page="chat"]').waitFor();
    }
    const profileState = await page.evaluate(() => window.workspace.userProfile("snapshot"));
    const configured = await page.evaluate((revision) => window.workspace.userProfile("configure", { consent: true, expectedRevision: revision }), profileState.revision);
    const noted = await page.evaluate((revision) => window.workspace.userProfile("refresh", { expectedRevision: revision, note: "Prefers concise, evidence-linked updates." }), configured.revision);
    assert.equal(noted.facts[0].text, "Prefers concise, evidence-linked updates.");
    const corrected = await page.evaluate((state) => window.workspace.userProfile("correct", { expectedRevision: state.revision, factId: state.facts[0].id, text: "Prefers concise updates with source links." }), noted);
    const forgotten = await page.evaluate((state) => window.workspace.userProfile("forget", { expectedRevision: state.revision, factId: state.facts[0].id }), corrected);
    assert.equal(forgotten.facts.length, 0);
    const agent = await page.evaluate(() => window.workspace.projects("registerAgent", { name: "Smoke local agent" }));
    const room = await page.evaluate((agent) => window.workspace.roomLibrary("createRoom", { name: "Smoke room", ownerAgentId: agent.id }), agent);
    const created = await page.evaluate((room) => window.workspace.roomLibrary("createPage", { roomId: room.id, agentId: room.ownerAgentId, title: "Smoke page", body: "Local room evidence." }), room);
    const updated = await page.evaluate(({page,agent}) => window.workspace.roomLibrary("updatePage", { pageId: page.id, agentId: agent.id, expectedVersion: page.version, body: "Corrected room evidence." }), {page:created,agent});
    assert.equal(updated.version, 2);
    const runtime = await page.evaluate(() => window.workspace.desktopRuntimes("inventory"));
    assert.ok(Array.isArray(runtime.builtins));
    const brief = await page.evaluate(() => window.workspace.assistantTools("execute", { name: "knowledge.latest_brief" }));
    assert.ok(brief && typeof brief === "object");
    await page.screenshot({ path: path.join(evidence, "personal-agent.png") });
    console.log(JSON.stringify({ ok: true, setupSkipped: !settings.setupComplete, profileCorrectionForget: true, roomVersion: updated.version, runtimeInventory: true, assistantToolRoute: true, evidence }, null, 2));
  } finally { await desktop?.close().catch(() => {}); }
})().catch((error) => { console.error(error.stack || error.message); console.error("Evidence directory:", evidence); process.exitCode = 1; });
