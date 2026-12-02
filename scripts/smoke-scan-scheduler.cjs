"use strict";
// Real renderer/main IPC and a public page read; isolated workspace on D:.
const { _electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const root = path.resolve(__dirname, "..");
const run = fs.mkdtempSync(path.join(root, ".smoke-scan-ui-"));
const profile = path.join(run, "profile");
fs.mkdirSync(profile);
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
  version: 1, setupComplete: true, settings: { provider: "starter", model: "" },
  conversations: [{ id: "scan-chat", agentId: "scan-agent", title: "Prime", messages: [], updated: new Date().toISOString() }],
  personalAgents: { webTools: true, premortemTool: true, agents: [{ id: "scan-agent", name: "Prime", role: "Your primary agent", primary: true, avatarSeed: 123, tools: ["web.search", "web.open"], conversationId: "scan-chat" }], checkIn: { enabled: false } },
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false },
}));
let desktop, page;
let modelServer;
const report = { profile, checks: {}, errors: [] };
async function launch() {
  desktop = await _electron.launch({ executablePath: require("electron"), args: [root], timeout: 60000,
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1", ELECTRON_RUN_AS_NODE: undefined } });
  page = await desktop.firstWindow(); page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => report.errors.push(e.message));
  await page.locator('nav button[data-page="chat"]').waitFor();
  await page.getByRole("button", { name: /^Prime/ }).first().click();
}
(async () => {
  modelServer = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ data: [{ id: "fixture" }] })); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const done = input.messages.some((m) => m.role === "tool");
    if (done) await new Promise((resolve) => setTimeout(resolve, 2500));
    const delta = done ? { role: "assistant", content: "The workspace tool returned its snapshot." } : { role: "assistant", tool_calls: [{ index: 0, id: "ui-tool-call", type: "function", function: { name: "workspace__dot__snapshot", arguments: "{}" } }] };
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [{ id: "fixture", choices: [{ index: 0, delta, finish_reason: null }] }, { id: "fixture", choices: [{ index: 0, delta: {}, finish_reason: done ? "stop" : "tool_calls" }] }]) res.write("data: " + JSON.stringify(event) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise(resolve => modelServer.listen(0, "127.0.0.1", resolve));
  const initial = JSON.parse(fs.readFileSync(path.join(profile, "workspace.json"), "utf8"));
  initial.agentRuntime = "pi";
  initial.settings = { provider: "server", model: "fixture", endpoint: `http://127.0.0.1:${modelServer.address().port}/v1` };
  initial.personalAgents.agents[0].tools.push("workspace.snapshot");
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(initial));
  await launch();
  const result = await page.evaluate(() => window.workspace.chat("send", { id: "scan-chat", text: "Monitor science news 24/7 and alert me" }));
  assert.equal(result.messages.at(-1).kind, "scan-offer");
  assert.equal((await page.evaluate(() => window.workspace.scans("list"))).scans.length, 0);
  await page.reload();
  await page.getByRole("button", { name: /^Prime/ }).first().click();
  const sources = page.getByLabel("Scan sources and queries");
  await sources.fill("https://example.com");
  await page.getByLabel("Scan interval in minutes").fill("15");
  await page.getByRole("button", { name: "Save & start", exact: true }).click();
  const deadline = Date.now() + 50000;
  let observed;
  do {
    observed = await page.evaluate(() => window.workspace.scans("list"));
    if (observed.scans[0]?.lastRun) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  assert.equal(observed.scans[0]?.lastRun?.status, "baseline", JSON.stringify(observed.scans[0]?.lastRun || observed.runtime));
  const saved = await page.evaluate(() => window.workspace.scans("list"));
  const scan = saved.scans[0];
  assert.equal(scan.sources[0].url, "https://example.com/");
  assert.equal(scan.lastRun.sources[0].status, "checked");
  assert.match(scan.lastRun.sources[0].results[0].title, /Example Domain/i);
  report.checks.sourceConfirmedAndRealPublicPageRead = true;
  await page.getByRole("group", { name: "Source scan result" }).waitFor();
  await page.screenshot({ path: path.join(run, "scan-chat.png"), fullPage: true, animations: "disabled" });
  await page.evaluate((id) => window.workspace.scans("runNow", { id }), scan.id);
  await page.getByRole("group", { name: "Source scan result" }).nth(1).waitFor();
  assert.equal(await page.getByRole("group", { name: "Source scan result" }).count(), 2);
  report.checks.historicalScanReceiptsRemainVisible = true;
  const composer = page.getByPlaceholder("Message Prime…");
  await composer.fill("Keep this unsent draft");
  const work = page.evaluate(() => window.workspace.chat("send", { id: "scan-chat", text: "Use your available workspace tools to describe this workspace." })).catch(error => { report.errors.push(error.message); return null; });
  const activity = page.getByRole("region", { name: "Live agent activity" });
  await activity.locator("summary").click();
  await activity.getByText("workspace.snapshot", { exact: true }).waitFor();
  assert.equal(await composer.inputValue(), "Keep this unsent draft");
  assert.ok(await work, "the isolated tool turn must complete");
  const trail = (await page.evaluate(() => window.workspace.chat("get", { id: "scan-chat" }))).activityTrail;
  assert.equal(trail.at(-1).status, "completed");
  assert.equal(trail.at(-1).name, "workspace.snapshot");
  assert.equal(await activity.locator("details").evaluate(el => el.open), true);
  await page.screenshot({ path: path.join(run, "tool-activity.png"), fullPage: true, animations: "disabled" });
  report.checks.actualPiToolTrailWithSyntheticModelAndComposerPreserved = true;
  const status = await page.evaluate(() => window.workspace.chat("send", { id: "scan-chat", text: "are you doing anything right now" }));
  assert.match(status.messages.at(-1).content, /Last completed check:/);
  assert.match(status.messages.at(-1).content, /https:\/\/example.com/);
  await page.evaluate((id) => window.workspace.scans("setEnabled", { id, enabled: false }), scan.id);
  await desktop.close(); desktop = null;
  // Seed a full retained window only after model/tool tests; the Pi input-size
  // bound is independent of the chat's 200-message scan retention policy.
  const retainedProfile = JSON.parse(fs.readFileSync(path.join(profile, "workspace.json"), "utf8"));
  const retainedChat = retainedProfile.conversations.find(chat => chat.id === "scan-chat");
  retainedChat.messages = [...Array.from({ length: 200 - retainedChat.messages.length }, (_, i) => ({ role: "assistant", created: new Date(1700000000000 + i * 1000).toISOString(), content: "Retained fixture message " + i })), ...retainedChat.messages];
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(retainedProfile));
  await launch();
  const restored = await page.evaluate(() => window.workspace.scans("list"));
  assert.equal(restored.scans[0].id, scan.id);
  assert.equal(restored.scans[0].enabled, false);
  assert.notEqual(restored.scans[0].lastRun.runId, scan.lastRun.runId);
  assert.equal(restored.scans[0].lastRun.sources[0].results[0].url, scan.lastRun.sources[0].results[0].url);
  report.checks.receiptSourcesAndPauseSurviveActualRestart = true;
  await page.getByPlaceholder("Message Prime…").fill("Preserve this retention draft");
  await page.evaluate(id => window.workspace.scans("setEnabled", { id, enabled: true }), scan.id);
  await page.evaluate(id => window.workspace.scans("runNow", { id }), scan.id);
  await page.getByRole("group", { name: "Source scan result" }).nth(2).waitFor();
  assert.equal((await page.evaluate(() => window.workspace.chat("get", { id: "scan-chat" }))).messages.length, 200);
  assert.equal(await page.getByPlaceholder("Message Prime…").inputValue(), "Preserve this retention draft");
  await page.evaluate(id => window.workspace.scans("setEnabled", { id, enabled: false }), scan.id);
  report.checks.scanReceiptsVisibleAtRetentionLimit = true;
  await page.locator('[data-page="settings"]').click();
  await page.getByRole("button", { name: "Schedules", exact: true }).click();
  await page.getByRole("heading", { name: "Source scans", exact: true }).waitFor();
  await page.getByRole("heading", { name: "Agent heartbeats", exact: true }).waitFor();
  await page.getByText(/Runtime · running · last tick/).waitFor();
  assert.equal((await page.evaluate(() => window.workspace.chat("get", { id: "scan-chat" }))).activityTrail.at(-1).name, "workspace.snapshot");
  await page.screenshot({ path: path.join(run, "scan-settings.png"), fullPage: true, animations: "disabled" });
  report.checks.settingsShowsScheduleAndHeartbeats = true;
  assert.deepEqual(report.errors, []);
  report.ok = true;
})().catch((e) => { report.error = e.stack || String(e); process.exitCode = 1; }).finally(async () => {
  if (desktop) await desktop.close().catch(() => {});
  if (modelServer) await new Promise(resolve => modelServer.close(resolve));
  fs.writeFileSync(path.join(run, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: report.ok === true, report: path.join(run, "report.json"), error: report.error }));
});
