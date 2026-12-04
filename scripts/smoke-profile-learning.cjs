"use strict";
const { readSmokeWorkspace } = require("./smoke-workspace-storage.cjs");
const { _electron } = require("playwright-core");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const exe = path.resolve(process.argv[2] || path.join(root, "release/win-unpacked/Agoragentic Desktop.exe"));
const sourceArg = process.argv.indexOf("--source");
const sourcePath = sourceArg >= 0 ? path.resolve(process.argv[sourceArg + 1]) : null;
const data = fs.mkdtempSync(path.join(root, ".smoke-profile-learning-"));
const fixture = path.join(data, "authored.txt");
fs.writeFileSync(fixture, "Fixture authored workspace context\n");
const ref = "connection:fixture-local";
fs.writeFileSync(path.join(data, "workspace.json"), JSON.stringify({
  version: 1, setupComplete: true, conversations: [],
  settings: { provider: "server", endpoint: "http://127.0.0.1:0/v1", model: "fixture" }, agentRuntime: "desktop",
  connections: { sources: [], records: [{ id: "fixture-local", kind: "local-documents", title: "Fixture authored workspace", data: { excerpt: "Fixture authored workspace context" }, provenance: { type: "local-file", path: fixture, provider: "local" }, observedAt: new Date().toISOString() }], activity: [] },
  userProfile: { revision: 1, consent: true, approvedSources: [{ ref, title: "Fixture authored workspace", provider: "local", stamp: "fixture" }], facts: [{ id: "fixture-fact", text: "Works on the fixture authored workspace", sourceRefs: [ref], confidence: "high", updated: new Date().toISOString() }], suppressed: [], mutedSources: [], status: "ready", updated: new Date().toISOString() },
  workspace: { projects: [], tasks: [], handoffs: [], agents: [] },
  autopilot: { enabled: true, everEnabled: true, running: false, paused: true, goal: "fixture", cadenceMs: 1800000, steps: [], receipts: [], events: [] },
}));
const logPath = path.join(data, "profile-learning.json");
(async () => {
  const modelBodies = [];
  const server = http.createServer(async (req, res) => { let body = ""; for await (const chunk of req) body += chunk; modelBodies.push(body); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ message: { content: body.includes("Works on the fixture authored workspace") ? "PROFILE_CONTEXT_SEEN" : "PROFILE_CONTEXT_ABSENT" } }] })); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  const app = await _electron.launch({ executablePath: exe, args: sourcePath ? [sourcePath] : [], env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: data, ELECTRON_RUN_AS_NODE: undefined, COMPOSIO_API_KEY: undefined } });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(15000);
    const rendererErrors = []; page.on("pageerror", e => rendererErrors.push(e.message)); page.on("console", m => { if (m.type() === "error") rendererErrors.push(m.text()); });
    const saved = await page.evaluate(endpointValue => window.workspace.settings("save", { provider: "server", endpoint: endpointValue, model: "fixture" }), endpoint); assert.equal(saved.provider, "server");
    const first = await page.evaluate(async () => { const c = await window.workspace.chat("new"); return window.workspace.chat("send", { id: c.id, text: "What do I work on?" }); }); assert.equal(first.messages.at(-1).content, "PROFILE_CONTEXT_SEEN");
    const profile = await page.evaluate(() => window.workspace.userProfile("snapshot")); assert.equal(profile.consent, true); assert.equal(profile.facts[0].sourceRefs[0], ref);
    const revision = await page.evaluate(() => window.workspace.userProfile("snapshot").then(s => window.workspace.userProfile("configure", { consent: false, expectedRevision: s.revision, sources: [] }))); assert.equal(revision.consent, false);
    const second = await page.evaluate(async () => { const c = await window.workspace.chat("new"); return window.workspace.chat("send", { id: c.id, text: "What do I work on now?" }); }); assert.equal(second.messages.at(-1).content, "PROFILE_CONTEXT_ABSENT");
    const room = await page.evaluate(() => window.workspace.roomLibrary("createRoom", { name: "Profile isolation" })); const roomChat = await page.evaluate(async id => window.workspace.chat("send", { id, text: "What do I work on in this room?" }), room.conversationIds[0]); assert.equal(roomChat.messages.at(-1).content, "PROFILE_CONTEXT_ABSENT");
    const savedState = readSmokeWorkspace(data); assert.equal(savedState.userProfile.consent, false); assert.ok(savedState.connections.records.some(r => r.id === "fixture-local"));
    fs.writeFileSync(logPath, JSON.stringify({ ok: true, data, source: sourcePath, endpoint, modelRequests: modelBodies.length, rendererErrors, sourceRef: ref, attribution: "seen_with_consent_absent_after_consent_off_room_absent" }, null, 2)); console.log(JSON.stringify({ ok: true, data, logPath }, null, 2));
  } finally { await app.close(); server.close(); }
})().catch(error => { fs.writeFileSync(logPath, JSON.stringify({ ok: false, data, source: sourcePath, error: String(error.stack || error) }, null, 2)); console.error(error); console.error(`Profile smoke log: ${logPath}`); process.exitCode = 1; });
