"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { _electron } = require("playwright-core");

const root = path.resolve(__dirname, "..");
const output = process.env.AG_GOOGLE_SMOKE_DIR;
if (!output || !path.isAbsolute(output)) throw Error("Set an absolute isolated AG_GOOGLE_SMOKE_DIR.");
const out = path.resolve(output);
if (fs.existsSync(out)) throw Error("Use a fresh Google Workspace smoke directory.");
fs.mkdirSync(out, { recursive: true });
const profile = path.join(out, "profile");
fs.mkdirSync(profile);
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
  version: 1,
  setupComplete: true,
  settings: { provider: "starter", model: "" },
  updates: { auto: false },
  usageReporting: { enabled: false },
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false },
  conversations: [{ id: "synthetic-support", title: "SYNTHETIC CHAT CANARY",
    messages: [{ role: "user", content: "SYNTHETIC CHAT CANARY" }] }],
}));

const packaged = Boolean(process.argv[2]);
const executablePath = packaged ? path.resolve(process.argv[2]) : require("electron");
const receipt = {
  schema: "agoragentic.google-workspace-native-smoke.v1", platform: process.platform,
  status: "failed", providerCalls: false, realMail: false,
  supportMode: "actual-main-preload-with-synthetic-shell",
  googleMode: "native-renderer-with-synthetic-controller", checks: [], errors: [],
};
let desktop, evidencePage;

function fixtureFiles() {
  const moduleUrl = pathToFileURL(path.join(root, "ui/google-workspace.js")).href;
  const fixtureModule = [
    "import { mountGoogleWorkspace } from " + JSON.stringify(moduleUrl) + ";",
    "const host = document.querySelector('main');",
    "const calls = [], sessions = new Set();",
    "let nextSession = 0, approvalAsked = false, deferredResult = null, closedHandler = null, driveReadAccess = false;",
    "const app = {",
    "  async accounts(action, input) { calls.push({action: 'accounts:' + action,input}); driveReadAccess = input.driveReadAccess === true; return {status:'pending'}; },",
    "  onGoogleWorkspaceClosed(handler) { closedHandler = handler; return () => { closedHandler = null; }; },",
    "  async googleWorkspace(action, input = {}) {",
    "    calls.push({ action, input });",
    "    if (action === 'start') {",
    "      const id = 'viewer-' + ++nextSession;",
    "      sessions.add(id);",
    "      return { id, driveReadAccess, expiresAt: new Date(Date.now() + (nextSession === 3 ? 1200 : 300_000)).toISOString() };",
    "    }",
    "    if (action === 'close') { sessions.delete(input.id); return true; }",
    "    if (!sessions.has(input.id)) throw Error('Unknown synthetic viewer session.');",
    "    if (action === 'decide' && input.approvalId === 'synthetic-approval' && input.choice === 'allow')",
    "      return { kind: 'complete', data: { threads: [{ id: 'fixture-thread', messageCount: 1, messages: [{ subject: 'Approved fixture thread' }] }] } };",
    "    if (action !== 'call') throw Error('Unexpected synthetic controller action.');",
    "    if (input.operation === 'gmail.thread' && input.input.threadId === 'fixture-thread')",
    "      return { kind: 'complete', data: { messages: [{ subject: 'Approved fixture thread', body: 'SYNTHETIC EPHEMERAL BODY' }] } };",
    "    if (input.operation !== 'gmail.search') throw Error('Unexpected synthetic operation.');",
    "    if (input.input.query === 'wait for reply') return new Promise(resolve => { deferredResult = resolve; });",
    "    if (!approvalAsked) {",
    "      approvalAsked = true;",
    "      return { kind: 'approval', id: 'synthetic-approval', title: 'Review synthetic Google access', message: 'The synthetic request needs a decision.',",
    "        choices: [{ value: 'ALLOW_ONCE', label: 'Allow once' }, { value: 'DENY_ONCE', label: 'Don’t allow' }] };",
    "    }",
    "    return { kind: 'complete', data: { threads: [{ id: 'ephemeral-row', messages: [{ subject: 'EPHEMERAL SESSION RESULT' }] }] } };",
    "  },",
    "};",
    "function mount() { mountGoogleWorkspace(host, app); }",
    "window.fixture = { calls, mount,",
    "  get waiting() { return Boolean(deferredResult); },",
    "  releaseLate() { deferredResult?.({ kind: 'complete', data: { threads: [{ messages: [{subject: 'LATE RESULT MUST NOT DISPLAY'}] }] } }); deferredResult = null; },",
    "  closeFromHost() { const id = 'viewer-' + nextSession; sessions.delete(id); closedHandler?.({ id }); },",
    "};",
    "mount();",
  ].join("\n");
  fs.writeFileSync(path.join(out, "viewer-fixture.mjs"), fixtureModule);
  const filename = path.join(out, "viewer-fixture.html");
  const styles = ["style.css", "account-onboarding.css", "connected-apps.css", "design-system.css", "theme-light.css", "theme-light-tuning.css"]
    .map(name => '<link rel="stylesheet" href="' + pathToFileURL(path.join(root, "ui", name)).href + '">').join("");
  fs.writeFileSync(filename, '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\' file:; style-src \'self\' file:; font-src \'self\' file:; img-src \'self\' file:"><title>Google Workspace synthetic renderer smoke</title>' + styles + '</head><body><main class="page"></main><script type="module" src="viewer-fixture.mjs"></script></body></html>');
  return filename;
}

async function clickButton(page, name) {
  const button = page.getByRole("button", { name, exact: true });
  await button.waitFor({ state: "visible" });
  await button.focus();
  await button.press("Enter");
}

async function smokeSupport(page) {
  const runtime = await desktop.evaluate(({ app, shell }) => {
    globalThis.supportSmokeLinks = [];
    shell.openExternal = async url => { globalThis.supportSmokeLinks.push(url); };
    return { version: app.getVersion(), packaged: app.isPackaged };
  });
  receipt.version = runtime.version;
  receipt.packagedSupport = runtime.packaged;
  if (packaged) assert.equal(runtime.packaged, true);
  await clickButton(page, "Settings");
  await clickButton(page, "About");
  await clickButton(page, "Email support");
  await page.getByText("Email support@agoragentic.com using your email app.", { exact: true }).waitFor();
  const links = await desktop.evaluate(() => globalThis.supportSmokeLinks);
  assert.deepEqual(links, ["mailto:support@agoragentic.com?subject=" + encodeURIComponent("Agoragentic Desktop " + runtime.version + " support")]);
  receipt.checks.push("about-email-support-uses-only-address-and-version");
}

async function smokeViewer(page) {
  const start = () => clickButton(page, "Start read-only Workspace view");
  const search = async query => {
    await page.getByRole("searchbox", { name: "Search Gmail query", exact: true }).fill(query);
    await clickButton(page, "Search Gmail");
  };
  await start();
  await search("in:inbox");
  await page.getByRole("heading", { name: "Review synthetic Google access" }).waitFor();
  await clickButton(page, "Allow once");
  await page.getByRole("heading", { name: "Approved fixture thread" }).waitFor();
  const decision = await page.evaluate(() => window.fixture.calls.find(call => call.action === "decide"));
  assert.deepEqual(decision.input, { id: "viewer-1", approvalId: "synthetic-approval", choice: "allow" });
  await clickButton(page, "Open thread");
  await page.getByText(/SYNTHETIC EPHEMERAL BODY/).waitFor();
  await page.screenshot({ path: path.join(out, "workspace-viewer-light.png"), fullPage: true, animations: "disabled" });
  receipt.checks.push("viewer-start-search-approval-exact-decision-and-thread-read");

  await search("wait for reply");
  await page.waitForFunction(() => window.fixture.waiting);
  await clickButton(page, "Close viewer");
  await page.waitForFunction(() => document.querySelector("main").childElementCount === 0);
  assert.equal(await page.getByText(/SYNTHETIC EPHEMERAL BODY/).count(), 0);
  await page.evaluate(() => { window.fixture.mount(); window.fixture.releaseLate(); });
  await page.getByRole("button", { name: "Start read-only Workspace view" }).waitFor();
  assert.equal(await page.getByText(/LATE RESULT MUST NOT DISPLAY/).count(), 0);
  const close = await page.evaluate(() => window.fixture.calls.find(call => call.action === "close"));
  assert.deepEqual(close.input, { id: "viewer-1" });
  receipt.checks.push("viewer-close-clears-results-and-discards-late-response");

  await start();
  await search("temporary results");
  await page.getByRole("heading", { name: "EPHEMERAL SESSION RESULT" }).waitFor();
  await page.evaluate(() => window.fixture.closeFromHost());
  await page.getByText("The temporary Workspace view was closed.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "EPHEMERAL SESSION RESULT" }).count(), 0);
  receipt.checks.push("viewer-host-close-event-clears-results");

  await start();
  await page.getByText(/Workspace view expired/).waitFor();
  assert.equal(await page.getByRole("searchbox", { name: "Search Gmail query", exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.fixture.calls.some(call => call.action === "close" && call.input.id === "viewer-3")), true);
  receipt.checks.push("viewer-expiry-closes-session");

  await start();
  const enable = page.getByRole("button", { name: "Enable Drive search in Google", exact: true });
  assert.equal(await enable.isDisabled(), true);
  await page.getByText(/see and download your Drive files/).waitFor();
  assert.equal(await page.evaluate(() => window.fixture.calls.some(call => call.action === "accounts:connect")), false);
  await page.getByRole("checkbox", { name: "I understand the broader Drive read permission", exact: true }).check();
  await clickButton(page, "Enable Drive search in Google");
  await page.getByText(/Finish the optional Drive consent/).waitFor();
  const optIn = await page.evaluate(() => window.fixture.calls.filter(call => call.action === "accounts:connect"));
  assert.deepEqual(optIn, [{ action: "accounts:connect", input: { provider: "google", driveReadAccess: true } }]);
  assert.equal(await page.evaluate(() => window.fixture.calls.some(call => call.action === "close" && call.input.id === "viewer-4")), true);
  await start();
  assert.equal(await enable.count(), 0);
  receipt.checks.push("drive-broader-scope-requires-explicit-checkbox-and-connect-with-view-close");
}

(async () => {
  const filename = fixtureFiles();
  desktop = await _electron.launch({
    executablePath, args: packaged ? [] : [root], timeout: 45_000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined,
      AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1" },
  });
  const page = await desktop.firstWindow();
  evidencePage = page;
  page.setDefaultTimeout(15_000);
  page.on("pageerror", error => receipt.errors.push(error.message));
  await smokeSupport(page);

  const viewerWindow = desktop.waitForEvent("window");
  await desktop.evaluate(async ({ BrowserWindow }, fixturePath) => {
    const fixture = new BrowserWindow({ width: 1000, height: 820, show: false,
      webPreferences: { partition: "google-workspace-synthetic-smoke", sandbox: true,
        contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    fixture.webContents.session.webRequest.onBeforeRequest((request, done) => done({ cancel: !request.url.startsWith("file:") }));
    await fixture.loadFile(fixturePath);
  }, filename);
  const viewer = await viewerWindow;
  evidencePage = viewer;
  viewer.setDefaultTimeout(15_000);
  viewer.on("pageerror", error => receipt.errors.push(error.message));
  await smokeViewer(viewer);
  assert.deepEqual(receipt.errors, []);
  receipt.status = "passed";
})().catch(async error => {
  receipt.error = error.message;
  process.exitCode = 1;
  console.error(error);
  await evidencePage?.screenshot({ path: path.join(out, "failure.png"), fullPage: true,
    animations: "disabled", timeout: 5000 }).catch(() => {});
}).finally(async () => {
  await desktop?.close().catch(() => {});
  fs.writeFileSync(path.join(out, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log("Google Workspace and support smoke " + receipt.status + ": " + out);
});
