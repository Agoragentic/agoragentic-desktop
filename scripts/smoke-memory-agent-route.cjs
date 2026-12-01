"use strict";
// Positive, disposable Memory Agent smoke: only a local fake gh is used.
const { _electron } = require("playwright-core");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const run = fs.mkdtempSync(path.join(root, ".smoke-memory-agent-"));
const profile = path.join(run, "profile"), staged = path.join(run, "desktop"), vendor = path.join(staged, "vendor", "github-cli"), tmp = path.join(run, "tmp");
for (const d of [profile, vendor, tmp]) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(path.join(staged, "vendor"), { recursive: true });
function linkTree(from, to) { fs.mkdirSync(to, { recursive: true }); for (const entry of fs.readdirSync(from, { withFileTypes: true })) { const a = path.join(from, entry.name), b = path.join(to, entry.name); if (entry.isDirectory()) linkTree(a, b); else if (entry.isFile()) fs.linkSync(a, b); } }
for (const name of ["src", "ui"]) linkTree(path.join(root, name), path.join(staged, name));
fs.copyFileSync(path.join(root, "package.json"), path.join(staged, "package.json"));
for (const name of fs.readdirSync(path.join(root, "vendor"))) if (name !== "github-cli") fs.symlinkSync(path.join(root, "vendor", name), path.join(staged, "vendor", name), "junction");
const fullName = "fixture-owner/launch-notes", repoUrl = "https://github.com/" + fullName;
const repoRoute = "repos/" + fullName;
const repo = { id: 4242, full_name: fullName, html_url: repoUrl, private: false, default_branch: "main", pushed_at: "2026-12-01T12:00:00Z" };
const issue = (number, title) => ({ id: 5000 + number, number, title, state: "open", updated_at: "2026-12-01T12:00:00Z", comments: 1, html_url: repoUrl + "/issues/" + number });
const json = value => '"' + JSON.stringify(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
const fixture = String.raw`using System; using System.IO; using System.Linq; class Fixture { static int Main(string[] a) { var d=Environment.GetEnvironmentVariable("AGORA_FIXTURE"); var r=a.LastOrDefault()??""; if(a.Length>=2&&a[0]=="auth"&&a[1]=="login"){File.WriteAllText(Path.Combine(d,"authorized"),"ok"); Console.Error.WriteLine("ABCD-1234"); return 0;} if(a.Length>=2&&a[0]=="auth"&&a[1]=="status")return File.Exists(Path.Combine(d,"authorized"))?0:3; if(!File.Exists(Path.Combine(d,"authorized")))return 3; if(r=="user")Console.Write(__USER__); else if(r.StartsWith("user/repos?"))Console.Write(__REPOS__); else if(r=="__REPOROUTE__")Console.Write(__REPO__); else if(r=="__ACTIVITYROUTE__"){var two=File.Exists(Path.Combine(d,"generation2")); Console.Write(two?__ISSUES2__:__ISSUES1__);} else return 4; return 0; } }`
  .replace(/\\"/g, '"').replace("__USER__", json({ id: 1313, login: "fixture-owner" }))
  .replace("__REPOS__", json([repo])).replace("__REPO__", json(repo))
  .replace("__REPOROUTE__", repoRoute).replace("__ACTIVITYROUTE__", repoRoute + "/issues?state=all&sort=updated&direction=desc&per_page=30")
  .replace("__ISSUES2__", json([issue(9, "Updated launch review"), issue(7, "Review launch brief")])).replace("__ISSUES1__", json([issue(7, "Review launch brief")]));
const cs = path.join(tmp, "Fixture.cs"); fs.writeFileSync(cs, fixture);
execFileSync(path.join(process.env.WINDIR, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), ["/nologo", "/target:exe", "/out:" + path.join(vendor, "gh.exe"), cs], { windowsHide: true, stdio: "pipe" });
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({ version: 1, setupComplete: true, conversations: [], settings: { provider: "starter", model: "" }, workspace: { projects: [], tasks: [], handoffs: [], agents: [] } }));
fs.writeFileSync(path.join(run, "authorized"), "fixture pre-authorized");
const env = { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, AGORA_FIXTURE: run, ProgramFiles: path.join(run, "program-files"), "ProgramFiles(x86)": path.join(run, "program-files"), LOCALAPPDATA: tmp, GH_CONFIG_DIR: path.join(run, "gh-config"), TEMP: tmp, TMP: tmp, ELECTRON_RUN_AS_NODE: undefined };
fs.mkdirSync(env.GH_CONFIG_DIR, { recursive: true });
const exe = process.env.AGORA_ELECTRON || require("electron");
const errors = [], pids = [];
let activeApp;
async function launch() { const app = await _electron.launch({ executablePath: exe, args: [staged], env, timeout: 45000 }); activeApp = app; pids.push(await app.evaluate(() => process.pid)); const page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on("pageerror", e => errors.push(e.message)); return { app, page }; }
async function openMemory(page) { await page.getByRole("button", { name: "Wiki", exact: true }).click(); await page.getByRole("tab", { name: "Memory", exact: true }).click(); }
async function waitMemory(page, predicate) { for (let i = 0; i < 80; i++) { const value = await page.evaluate(() => window.workspace.memoryAgent("snapshot")); if (predicate(value)) return value; await new Promise(resolve => setTimeout(resolve, 250)); } throw Error("Memory Agent snapshot did not reach the expected state."); }
async function waitChats(page, predicate) { for (let i = 0; i < 80; i++) { const value = await page.evaluate(() => window.workspace.chat("list")); if (predicate(value)) return value; await new Promise(resolve => setTimeout(resolve, 250)); } throw Error("Memory Agent chat did not appear."); }
(async () => {
  let { app, page } = await launch();
  console.log("launched");
  await page.getByRole("button", { name: "Connectors", exact: true }).click();
  console.log("connections");
  console.log("fixture-provider-ready");
  await page.evaluate(() => window.workspace.accounts("connect", { provider: "github" }));
  for (let i = 0; i < 40; i++) { const status = await page.evaluate(() => window.workspace.githubRepo("status")); if (status.account) break; if (status.authMessage && !status.authPending) throw Error(status.authMessage); await new Promise(resolve => setTimeout(resolve, 250)); }
  console.log("github-status", await page.evaluate(() => window.workspace.githubRepo("status")));
  await openMemory(page); console.log("memory"); await page.getByRole("button", { name: "Choose GitHub repositories", exact: true }).click();
  const repoText = page.getByText(fullName, { exact: false }).first(); try { await repoText.waitFor(); } catch (error) { console.error("memory-body", await page.locator("body").innerText()); throw error; }
  const checkbox = repoText.locator("xpath=ancestor::label[1]").locator("input[type=checkbox]"); await checkbox.check();
  await page.getByRole("button", { name: "Save selected repositories", exact: true }).click();
  const configured = await waitMemory(page, value => value.account?.login === "fixture-owner" && value.repositories?.length === 1); console.log("memory-configured", configured); assert.equal(configured.account.login, "fixture-owner"); assert.equal(configured.repositories[0].fullName, fullName);
  const agents = await page.evaluate(() => window.workspace.personalAgents("snapshot")); console.log("memory-agents", agents.agents.map(agent => ({ name: agent.name, conversationId: agent.conversationId })));
  const chats = await waitChats(page, value => value.some(chat => chat.title === "GitHub Memory Agent")); const id = chats.find(chat => chat.title === "GitHub Memory Agent").id;
  let chat = await page.evaluate(id => window.workspace.chat("get", { id }), id); const baseline = chat.messages.find(m => m.kind === "memory-agent-briefing"); assert.ok(baseline, "baseline briefing was not written to the Memory Agent chat"); assert.match(baseline.content, /Review launch brief/); assert.match(baseline.content, /https:\/\/github.com\/fixture-owner\/launch-notes\/issues\/7/);
  fs.writeFileSync(path.join(run, "generation2"), "yes"); await openMemory(page); await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await waitMemory(page, value => value.changes?.some((change) => change.items?.some((item) => item.title === "Updated launch review")));
  chat = await page.evaluate(id => window.workspace.chat("get", { id }), id); const changed = chat.messages.find(m => m.kind === "memory-agent-briefing" && /Updated launch review/.test(m.content));
  assert.ok(changed, "changed item citation was not written to the Memory Agent chat"); assert.match(changed.content, /Updated launch review/); assert.match(changed.content, /https:\/\/github.com\/fixture-owner\/launch-notes\/issues\/9/);
  await app.close(); ({ app, page } = await launch()); const restored = await page.evaluate(() => window.workspace.memoryAgent("snapshot")); assert.equal(restored.repositories[0].fullName, fullName);
  chat = await page.evaluate(id => window.workspace.chat("get", { id }), id); assert.ok(chat.messages.some(m => /Updated launch review/.test(m.content)), "receipt did not survive restart");
  await openMemory(page); await page.getByRole("button", { name: "Forget repositories", exact: true }).click(); const forgotten = await page.evaluate(() => window.workspace.memoryAgent("snapshot")); assert.equal(forgotten.status, "empty"); chat = await page.evaluate(id => window.workspace.chat("get", { id }), id); assert.equal(chat.messages.some(m => m.kind === "memory-agent-briefing"), false, "forget left the prior briefing in chat");
  await app.close(); ({ app, page } = await launch()); const afterRestart = await page.evaluate(() => window.workspace.memoryAgent("snapshot")); assert.equal(afterRestart.status, "empty"); await app.close();
  assert.deepEqual(errors, []); console.log(JSON.stringify({ ok: true, run, conversationId: id, changedCitation: true, forgetPersisted: true, pids })); fs.rmSync(run, { recursive: true, force: true });
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; }).finally(async () => { try { await activeApp?.close(); } catch {} });
