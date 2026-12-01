"use strict";
const { _electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const exe = path.resolve(process.argv[2] || path.join(root, "release", "win-unpacked", "Agoragentic Desktop.exe"));
const run = fs.mkdtempSync(path.join(root, ".smoke-room-agents-"));
const profile = path.join(run, "profile"); fs.mkdirSync(profile, { recursive: true });
const state = { version: 1, setupComplete: true, settings: { provider: "server", endpoint: "http://127.0.0.1:0/v1", model: "fixture-room" }, conversations: [], workspace: { agents: [] }, roomLibrary: { rooms: [], folders: [], pages: [], activity: [] }, connections: { sources: [], records: [], activity: [] }, autopilot: { enabled: false, everEnabled: true, running: false, paused: true, cadenceMs: 900000, steps: [], receipts: [], events: [] } };
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(state));
const realModel=process.argv.includes("--real-model");
let completions = 0; const requests = [];
const server = http.createServer(async (req, res) => {
  let body = ""; for await (const chunk of req) body += chunk; requests.push({ method: req.method, url: req.url, body });
  res.setHeader("content-type", "application/json");
  if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "fixture-room" }] }));
  if (req.url === "/v1/chat/completions") { await new Promise(resolve => setTimeout(resolve, 650)); completions++; return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: `Room fixture contribution ${completions}` } }] })); }
  res.statusCode = 404; res.end(JSON.stringify({ error: "not found" }));
});
async function launch() { return _electron.launch({ executablePath: exe, args: process.argv.includes("--source") ? [root] : [], env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, ELECTRON_RUN_AS_NODE: undefined }, timeout: 45000 }); }
async function poll(check, message, timeout = 30000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 150)); } throw Error(message); }

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  if(realModel){state.settings.provider="starter";state.agentRuntime="prime";}
  state.settings.endpoint = `http://127.0.0.1:${server.address().port}/v1`; fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(state));
  let desktop = await launch(); let page = await desktop.firstWindow(); page.setDefaultTimeout(20000);
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.locator("#add-chat").click();
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  await page.getByPlaceholder("Agent name").fill("Researcher"); await page.getByPlaceholder("What should this agent own?").fill("Investigate the request"); await page.getByRole("button", { name: "Create agent", exact: true }).last().click();
  await page.locator("#add-chat").click();
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  await page.getByPlaceholder("Agent name").fill("Planner"); await page.getByPlaceholder("What should this agent own?").fill("Turn findings into an actionable plan"); await page.getByRole("button", { name: "Create agent", exact: true }).last().click();
  const roster=await page.evaluate(()=>window.workspace.roomLibrary("snapshot"));
  assert.equal(new Set(roster.agents.map(a=>a.avatarSerial)).size,2);
  assert.equal(new Set(roster.agents.map(a=>a.portrait)).size,2);
  await page.locator("#add-chat").click();
  await page.getByRole("button", { name: "Create room", exact: true }).click(); await page.getByPlaceholder("Room name").fill("Launch room");
  await page.locator('.room-member-picker input[type="checkbox"]').nth(0).check(); await page.locator('.room-member-picker input[type="checkbox"]').nth(1).check(); await page.getByRole("button", { name: "Create room", exact: true }).last().click();
  await poll(async () => (await page.getByRole("heading", { name: "Launch room", exact: true }).count()) > 0, "Room was not opened from Messages.");
  const box = page.getByRole("textbox", { name: "Message your local model" }); await box.fill("Coordinate the launch plan."); await page.getByRole("button", { name: "Send ↑", exact: true }).click();
  await poll(async () => (await page.locator(".room-working:not(:empty)").count()) > 0, "No active room worker status appeared during generation.");
  const activeStatus = await page.locator(".room-working").textContent(); assert.match(activeStatus, /Working/);
  const activePortrait=page.locator(".room-working .agent-portrait");
  await activePortrait.waitFor();
  assert.equal(await activePortrait.evaluate(n=>getComputedStyle(n).animationName),"avatar-ponder");
  await poll(async () => (await page.locator("article.room-agent-turn").count()) === 2, "Both room agents did not reply.", 180000);
  const labels = await page.locator("article.room-agent-turn .turn-label").allTextContents(); assert.deepEqual(labels, ["Researcher", "Planner"]);
  assert.equal(await page.locator("article.room-agent-turn .agent-portrait").count(), 2); if(!realModel)assert.equal(completions,2); assert.equal(errors.length, 0, errors.join("; "));
  const roomTitle = await page.locator("h1").first().textContent();
  const avatars=page.locator("article.room-agent-turn .agent-avatar");
  await avatars.first().hover();
  assert.equal(await avatars.first().locator(".agent-portrait").evaluate(node=>getComputedStyle(node).animationName),"avatar-head-bob");
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await avatars.first().locator(".agent-portrait").evaluate(node=>getComputedStyle(node).animationName),"none");
  const crests=await avatars.locator("canvas").evaluateAll(nodes=>nodes.map(n=>n.toDataURL()));
  assert.notEqual(crests[0],crests[1]);
  await page.screenshot({path:path.join(run,"room.png")});
  await desktop.close();
  desktop = await launch(); page = await desktop.firstWindow(); page.setDefaultTimeout(20000); await page.getByRole("button", { name: roomTitle, exact: true }).click();
  await poll(async () => (await page.locator("article.room-agent-turn").count()) === 2, "Room replies did not persist after restart.");
  assert.deepEqual(await page.locator("article.room-agent-turn .turn-label").allTextContents(), ["Researcher", "Planner"]); assert.equal(errors.length, 0, errors.join("; "));
  const evidence = path.join(run, "room-agents.json"); fs.writeFileSync(evidence, JSON.stringify({ ok: true, realModel, roomTitle, replies: labels, activeStatus, completions, requests: requests.length, persisted: true, hoverMotion:true, workingMotion:true, reducedMotion:true, distinctCrests:true, distinctAutomaticPortraits:true, rendererErrors: errors }, null, 2));
  console.log(JSON.stringify({ ok: true, evidence, roomTitle, replies: labels, activeStatus, persisted: true })); await desktop.close(); server.close();
})().catch(error => { const evidence = path.join(run, "room-agents.json"); fs.writeFileSync(evidence, JSON.stringify({ ok: false, error: String(error.stack || error), requests }, null, 2)); console.error(error.stack || error); process.exitCode = 1; server.close(); });
