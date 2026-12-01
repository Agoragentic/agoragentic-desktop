"use strict";
// Real packaged main process and native Menu/Tray; only model replies, file-picker
// destination and Explorer launching are isolated. Never opens a customer's profile.
const { _electron: electron } = require("playwright-core");
const fs = require("node:fs"), path = require("node:path"), http = require("node:http");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const evidence = fs.mkdtempSync(path.join(root, ".smoke-tray-"));
const profile = path.join(evidence, "profile");
fs.mkdirSync(profile);
const executablePath = path.resolve(process.argv[2]);
const pending = [];
let holdReply = true;
const answer = res => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "The local tray test finished." } }] })); };
const server = http.createServer((req, res) => {
  req.resume();
  if (req.url === "/v1/models") { res.end(JSON.stringify({ data: [{ id: "tray-fixture" }] })); return; }
  if (holdReply) pending.push(res); else answer(res);
});
let desktop, page;
const errors = [];
async function until(fn, message) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) { if (await fn()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw Error("Timed out: " + message);
}
const status = () => page.evaluate(() => window.workspace.settings("get")).then(s => s.desktopAlerts);
const menu = () => desktop.evaluate(() => global.__trayMenu.items.map(i => ({ label: i.label, type: i.type, checked: i.checked, enabled: i.enabled })));
async function click(label) {
  await desktop.evaluate((_electron, label) => { const item = global.__trayMenu.items.find(i => i.label === label); if (!item) throw Error("Missing tray item: " + label); item.click(); }, label);
}
async function launch() {
  desktop = await electron.launch({ executablePath, timeout: 45000,
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, ELECTRON_RUN_AS_NODE: undefined } });
  page = await desktop.firstWindow();
  page.on("pageerror", e => errors.push(e.message));
  await page.waitForFunction(() => Boolean(window.workspace));
  await desktop.evaluate(({ Tray, powerSaveBlocker, shell, dialog }, savePath) => {
    const setMenu = Tray.prototype.setContextMenu;
    Tray.prototype.setContextMenu = function (menu) { global.__trayNative = this; global.__trayMenu = menu; return setMenu.call(this, menu); };
    global.__blockers = [];
    const start = powerSaveBlocker.start;
    powerSaveBlocker.start = function (type) { const id = start.call(this, type); global.__blockers.push(id); return id; };
    shell.openPath = async file => { global.__openedLogPath = file; return ""; };
    dialog.showSaveDialog = async (_parent, options) => { global.__diagnosticsDefault = options.defaultPath; return { canceled: false, filePath: savePath }; };
  }, path.join(evidence, "diagnostics.json"));
  const cfg = await page.evaluate(() => window.workspace.settings("get"));
  assert.equal(cfg.canRunInTray, true, "Use an installed build (installed.flag required on Windows)");
  await page.evaluate(on => window.workspace.settings("desktopAlerts", { keepAwake: on }), !cfg.desktopAlerts.keepAwake);
  await until(() => desktop.evaluate(() => !!global.__trayMenu), "native menu capture");
}
(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({ version: 1, conversations: [],
    settings: { provider: "server", endpoint, model: "tray-fixture" }, agentRuntime: "chat", setupComplete: true,
    desktopAlerts: { notify: false, keepAwake: true }, updates: { auto: false },
    autopilot: { running: true, everEnabled: true, nextRunAt: Date.now() + 3600000, current: null, receipts: [] },
    desktopProfile: { schema: 1, id: "tray-fixture", backgroundOnClose: false } }));
  await launch();
  assert.match((await menu())[0].label, /Running locally · Idle/);
  await click("Prevent sleep until quit");
  assert.equal((await status()).preventSleep, true);
  assert.equal((await status()).awake, true);
  assert.equal(await desktop.evaluate(({ powerSaveBlocker }) => global.__blockers.some(id => powerSaveBlocker.isStarted(id))), true);
  await click("Keep awake while agents work");
  await click("Prevent sleep until quit");
  assert.equal((await status()).awake, false);
  const conversation = await page.evaluate(() => window.workspace.chat("new"));
  await page.evaluate(id => { window.__trayReply = window.workspace.chat("send", { id, text: "Reply with a short greeting." }); }, conversation.id);
  await until(() => pending.length > 0, "loopback model request");
  await until(async () => (await status()).active > 0, "working status");
  assert.match((await menu())[0].label, /Working/);
  assert.equal((await status()).awake, true);
  holdReply = false; for (const res of pending.splice(0)) answer(res);
  await page.evaluate(() => window.__trayReply);
  await until(async () => (await status()).active === 0, "idle after reply");
  assert.equal((await status()).awake, false);
  await click("Keep working when window closes");
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("workspace:" )).close());
  assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false);
  await click("Open Agoragentic Desktop");
  assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), true);
  await click("Connections…");
  await until(() => page.locator('nav button[data-page="connections"]').getAttribute("class").then(c => /active/.test(c || "")), "Connections navigation");
  await click("Show Logs");
  assert.equal(await desktop.evaluate(() => global.__openedLogPath), path.join(profile, "logs"));
  assert.ok(fs.existsSync(path.join(profile, "logs", "desktop.jsonl")));
  fs.writeFileSync(path.join(profile, "startup-error.log"), "PRIVATE_SECRET_DO_NOT_EXPORT");
  await click("Save Diagnostics…");
  await until(() => fs.existsSync(path.join(evidence, "diagnostics.json")), "diagnostics export");
  const diagnostics = fs.readFileSync(path.join(evidence, "diagnostics.json"), "utf8");
  assert.doesNotMatch(diagnostics, /PRIVATE_SECRET|short greeting/);
  assert.equal(JSON.parse(diagnostics).startupErrorPresent, true);
  assert.equal(await desktop.evaluate((_electron, folder) => global.__diagnosticsDefault.startsWith(folder), profile), true);
  await click("Prevent sleep until quit");
  const beforeRestart = await menu();
  const closed = desktop.waitForEvent("close");
  await click("Quit Agoragentic Desktop").catch(() => {});
  await closed; desktop = null;
  await launch();
  assert.equal((await status()).preventSleep, false);
  assert.equal((await status()).awake, false);
  assert.equal((await menu()).find(i => i.label === "Keep working when window closes").checked, true);
  // launch() toggles auto-awake to force a native refresh; its value was persisted before that toggle.
  assert.equal((await status()).keepAwake, false);
  const result = { ok: true, version: JSON.parse(diagnostics).app.version, executablePath, evidence,
    nativeMenu: beforeRestart, liveChatStatus: true, nativeSleepBlocker: true, hideReopen: true,
    connections: true, diagnosticsRedacted: true, diagnosticsDefaultOnProfileDrive: true,
    logs: true, restartPreference: true, manualOverrideCleared: true, rendererErrors: errors };
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  if (process.env.AGORA_TRAY_SMOKE_HOLD === "1") {
    await desktop.evaluate(() => global.__trayNative.popUpContextMenu());
    await new Promise(resolve => process.on("SIGINT", resolve));
  }
})().catch(error => { console.error(error.stack); console.error("Evidence:", evidence); process.exitCode = 1; })
  .finally(async () => { holdReply = false; for (const res of pending) answer(res); await desktop?.close().catch(() => {}); server.close(); server.closeAllConnections(); });
