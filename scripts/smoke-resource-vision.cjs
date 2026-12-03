"use strict";

// Opt-in native room-vision smoke. It uses only a pinned local model pair and
// synthetic receipt imagery; it never contacts connectors or paid services.
const { _electron: electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const executablePath = process.argv.slice(2).find(value => /\.exe$/i.test(value)) || require("electron");
const sourceLaunch = !process.argv.slice(2).some(value => /\.exe$/i.test(value));
const evidence = fs.mkdtempSync(path.join(root, ".build-cache", "smoke-resource-vision-"));
const profile = path.join(evidence, "profile");
const modelRoot = path.resolve(process.env.LIQUID_MODEL_ROOT || "D:/Agoragentic/Models/Liquid-Fusion-VL-2B");
const visionId = "liquid-fusion-vl-2b-q4km";
const catalog = require(path.join(root, "src", "catalog.json"));
const visionSpec = catalog.find(item => item.id === visionId);
const fixtureCandidates = [
  path.join("D:/Agoragentic/worktrees/desktop-liquid-evaluation", ".build-cache", "vision-A.png"),
  path.join(root, ".build-cache", "vision-A.png"),
];
const fixture = fixtureCandidates.find(file => fs.existsSync(file));
const receipt = { evidence, executablePath, profile, modelRoot, visionId, fixture, sourceLaunch, checks: [] };

async function hash(file) {
  const digest = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}
async function requirePinnedFile(file, expected, label) {
  if (!file || !fs.existsSync(file)) throw Error(`${label} is unavailable; this smoke will not download it.`);
  const actual = await hash(file);
  if (actual !== expected) throw Error(`${label} failed its pinned SHA-256 check.`);
  return { path: file, sha256: actual, bytes: fs.statSync(file).size };
}
async function writeProfile() {
  if (!visionSpec?.projector) throw Error("The catalog has no pinned vision projector entry.");
  const model = await requirePinnedFile(path.join(modelRoot, visionSpec.file), visionSpec.sha256, "Liquid model");
  const projector = await requirePinnedFile(path.join(modelRoot, visionSpec.projector.file), visionSpec.projector.sha256, "Liquid projector");
  receipt.models = { model, projector };
  fs.mkdirSync(profile, { recursive: true });
  const installed = { ...visionSpec, path: model.path, projectorPath: projector.path, verifiedAt: new Date().toISOString() };
  const agentId = "vision-room-agent", roomId = "vision-room", conversationId = "vision-room-chat";
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
    version: 1,
    setupComplete: true,
    uiTheme: "light",
    settings: { provider: "library", model: visionId, theme: "light" },
    modelLibrary: { directory: modelRoot, selected: visionId, models: { [visionId]: installed } },
    agentRuntime: "prime",
    workspace: { agents: [{ id: agentId, name: "Vision reviewer", goal: "Read synthetic receipts.", model: { provider: "library", model: visionId } }] },
    roomLibrary: { rooms: [{ id: roomId, name: "Vision QA", ownerAgentId: agentId, memberAgentIds: [agentId], conversationIds: [conversationId] }], folders: [], pages: [], activity: [] },
    conversations: [{ id: conversationId, roomId, title: "Vision QA", messages: [], updated: new Date().toISOString() }],
    roomGoals: [], roomSkills: [], roomSkillRuns: [],
    usageReporting: { consent: false },
    autopilot: { enabled: false, running: false, paused: true, everEnabled: true, steps: [], receipts: [], events: [] },
    connections: { sources: [], records: [], activity: [] },
  }, null, 2));
  receipt.roomId = roomId; receipt.conversationId = conversationId; receipt.agentId = agentId;
}
async function launch() {
  const app = await electron.launch({ executablePath, args: sourceLaunch ? [root] : [], timeout: 60000,
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1", ELECTRON_RUN_AS_NODE: undefined } });
  const page = await app.firstWindow(); page.setDefaultTimeout(30000);
  await page.waitForFunction(() => Boolean(window.workspace));
  return { app, page };
}
async function stageAndSend(page, label) {
  const bytes = fs.readFileSync(fixture);
  return page.evaluate(async ({ conversationId, bytes, label }) => {
    const staged = await window.workspace.roomAttachments("stage", { conversationId, name: label, mime: "image/png", bytes: new Uint8Array(bytes) });
    const result = await window.workspace.chat("send", { id: conversationId, text: "Read the attached receipt image. What are its reference code and total amount? Return just those two fields. Do not use tools or claim any external action.", attachmentIds: [staged.id] });
    return { staged, result, persisted: await window.workspace.chat("get", { id: conversationId }) };
  }, { conversationId: receipt.conversationId, bytes: [...bytes], label });
}
function assertVisionReply(chat) {
  const reply = [...(chat.messages || [])].reverse().find(message => message.role === "assistant" && message.kind === "room-agent-reply");
  assert.ok(reply, "The room did not produce an agent reply.");
  assert.equal(reply.model, visionId, "The room reply did not use the pinned vision model.");
  assert.match(reply.content, /K7M4-29/);
  assert.match(reply.content, /\$42\.60/);
  assert.equal(JSON.stringify(chat).includes("data:image"), false);
  assert.equal(JSON.stringify(chat).includes(fs.readFileSync(fixture).toString("base64")), false);
  return reply;
}
async function main() {
  if (!fixture) throw Error("Synthetic vision-A.png fixture is unavailable; no smoke result was claimed.");
  await writeProfile();
  let session = await launch();
  try {
    const first = await stageAndSend(session.page, "vision-A.png");
    const reply = assertVisionReply(first.persisted);
    const attachment = first.persisted.messages.find(message => message.role === "user")?.attachments?.[0];
    assert.ok(attachment && attachment.size < 4 * 1024 * 1024, "The persisted room message must contain bounded metadata only.");
    receipt.checks.push({ case: "liquid-room-image", model: reply.model, attachment: { id: attachment.id, name: attachment.name, mime: attachment.mime, size: attachment.size }, persistedMetadataOnly: true });
    await session.page.evaluate(() => { window.agoragenticTheme.set("dark"); return window.workspace.settings("theme", {theme:"dark"}); });
    await session.page.reload();
    await session.page.locator("#history").getByRole("button", {name:"Vision QA",exact:true}).click();
    await session.page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await session.page.screenshot({ path: path.join(evidence, "vision-dark.png"), animations: "disabled" });
    await session.page.evaluate(() => { window.agoragenticTheme.set("light"); return window.workspace.settings("theme", {theme:"light"}); });
    await session.page.reload();
    await session.page.locator("#history").getByRole("button", {name:"Vision QA",exact:true}).click();
    await session.page.waitForFunction(() => document.documentElement.dataset.theme === "light");
    await session.page.screenshot({ path: path.join(evidence, "vision-light.png"), animations: "disabled" });
    receipt.checks.push({case:"theme-appearance",light:true,dark:true});
    await session.app.close(); session = null;
    session = await launch();
    const restored = await session.page.evaluate(id => window.workspace.chat("get", { id }), receipt.conversationId);
    assertVisionReply(restored);
    await session.page.locator("#history").getByRole("button", {name:"Vision QA",exact:true}).click();
    await session.page.screenshot({ path: path.join(evidence, "vision-restart.png"), animations: "disabled" });
    receipt.checks.push({ case: "restart", persisted: true });
    await session.app.close(); session = null;

    // A non-vision Qwen assignment must fail closed. It must not silently use
    // the Liquid pair or append a fabricated assistant message.
    const statePath = path.join(profile, "workspace.json");
    const changed = JSON.parse(fs.readFileSync(statePath));
    changed.workspace.agents.find(a => a.id === receipt.agentId).model = { provider: "starter" };
    fs.writeFileSync(statePath, JSON.stringify(changed, null, 2));
    session = await launch();
    const before = await session.page.evaluate(id => window.workspace.chat("get", { id }), receipt.conversationId);
    let rejected = false, rejection = "";
    try { await stageAndSend(session.page, "vision-qwen-refusal.png"); }
    catch (error) { rejected = true; rejection = String(error.message || error).slice(0, 240); }
    const after = await session.page.evaluate(id => window.workspace.chat("get", { id }), receipt.conversationId);
    assert.equal(rejected, true, "A non-vision room model must reject image inference.");
    assert.equal(after.messages.length, before.messages.length, "A failed vision request must not publish a fabricated reply.");
    receipt.checks.push({ case: "qwen-image-fail-closed", rejected, error: rejection, noFabricatedReply: true });
    receipt.ok = true;
  } finally { await session?.app.close().catch(() => {}); }
  fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ ok: true, evidence, checks: receipt.checks.map(item => item.case) }));
}
main().catch(error => { receipt.ok = false; receipt.error = String(error.stack || error); fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2)); console.error(receipt.error); console.error("Evidence:", evidence); process.exitCode = 1; });
