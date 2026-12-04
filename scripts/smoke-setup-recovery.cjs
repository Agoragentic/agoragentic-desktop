"use strict";
// Real setup renderer with synthetic IPC replies. No model download or inference.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const root = path.resolve(__dirname, "..");
const out = process.env.AG_SETUP_RECOVERY_SMOKE_DIR;
if (!out || !path.isAbsolute(out)) throw Error("Set an absolute isolated AG_SETUP_RECOVERY_SMOKE_DIR.");

if (process.versions.electron) {
  const { app, BrowserWindow } = require("electron");
  app.setPath("userData", path.join(out, "profile"));
  app.whenReady().then(async () => {
    const moduleUrl = pathToFileURL(path.join(root, "ui/setup.js")).href;
    fs.copyFileSync(path.join(root, "ui/brand.png"), path.join(out, "brand.png"));
    const css = ["style.css", "setup.css", "design-system.css", "theme-light.css", "theme-light-tuning.css"]
      .map(name => `<link rel="stylesheet" href="${pathToFileURL(path.join(root, "ui", name)).href}">`).join("");
    fs.writeFileSync(path.join(out, "fixture.mjs"), `
import { mountSetup } from ${JSON.stringify(moduleUrl)};
const fixture = window.fixture = {
  failure: "Error invoking remote method 'setup': Error: RAM headroom is below the immutable model plan",
  calls: [], finished: 0,
  model: { id: "chosen-model", label: "Recommended local model", bytes: 2147483648, installed: true, path: "D:/Synthetic models/chosen.gguf" },
  async library(action, input) {
    this.calls.push({ service: "library", action, input });
    if (action === "hardware") return { backend: "cpu", ramMiB: 32768 };
    if (action === "recommend") return this.model;
    if (action === "list") return { directory: "D:/Synthetic models", models: [] };
    if (action === "status") return { active: false };
    if (action === "download") return { id: input.id };
    throw Error("Unexpected library action: " + action);
  },
  async setup(action, input) {
    this.calls.push({ service: "setup", action, input });
    if (action === "verify") {
      if (this.failure) throw Error(this.failure);
      return { model: input.id || "starter", backend: "cpu" };
    }
    if (action === "finish" || action === "skip") return {};
    throw Error("Unexpected setup action");
  },
  async settings() { return { enabled: false, preview: {}, suppressionReason: "non-production" }; },
  async desktopInference(action) {
    this.calls.push({ service: "desktopInference", action });
    if (action !== "snapshot") throw Error("Saving inference settings is not part of this fixture");
    return { provider: "codex", model: "", endpoint: "", detected: {}, authenticated: {}, hasApiKey: false };
  },
  onFinish() { fixture.finished++; },
};
mountSetup(document.querySelector("main"), fixture);
`);
    fs.writeFileSync(path.join(out, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' file:; style-src 'self' file:; img-src 'self' file:; font-src 'self' file:"><title>Setup recovery test</title>${css}</head><body><main class="setup-view"></main><script type="module" src="fixture.mjs"></script></body></html>`);
    const win = new BrowserWindow({ width: 1120, height: 1000, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
    win.webContents.session.webRequest.onBeforeRequest((request, done) => done({ cancel: !request.url.startsWith("file:") }));
    await win.loadFile(path.join(out, "index.html"));
  }).catch(error => { console.error(error); app.exit(1); });
} else {
  let desktop;
  (async () => {
    if (fs.existsSync(path.join(out, "profile"))) throw Error("Use a fresh test directory.");
    fs.mkdirSync(out, { recursive: true });
    desktop = await require("playwright-core")._electron.launch({ executablePath: require("electron"), args: [__filename],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }, timeout: 30000 });
    const page = await desktop.firstWindow(), errors = [];
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => errors.push(error.message));
    const recovery = page.getByRole("region", { name: "Model setup recovery" });
    const quick = page.getByRole("button", { name: "Test & use Recommended local model", exact: true });
    await quick.click();
    await page.getByRole("heading", { name: "Could not confirm enough free RAM", exact: true }).waitFor();
    assert.match(await recovery.innerText(), /model file is saved/);
    assert.equal(await quick.isVisible(), false, "recovery should offer one primary retry action");
    assert.equal(await page.evaluate(() => fixture.finished), 0);
    assert.equal(await page.evaluate(() => fixture.calls.filter(c => c.service === "setup" && c.input?.provider === "starter").length), 0);
    await page.screenshot({ path: path.join(out, "memory-recovery-light.png"), fullPage: true, animations: "disabled" });

    await page.evaluate(() => { fixture.failure = ""; fixture.model = { ...fixture.model, id: "new-recommendation" }; });
    await page.getByRole("button", { name: "Retry model test", exact: true }).click();
    await page.waitForFunction(() => fixture.finished === 1);
    const firstCalls = await page.evaluate(() => fixture.calls);
    assert.equal(firstCalls.filter(c => c.action === "download").length, 1, "retry must not redownload");
    assert.deepEqual(firstCalls.filter(c => c.action === "verify").map(c => c.input),
      [{ provider: "library", id: "chosen-model" }, { provider: "library", id: "chosen-model" }], "retry retains the tested model");
    assert.equal(await recovery.isVisible(), false);

    await page.evaluate(() => { fixture.failure = "selected GPU headroom is below the immutable model plan"; });
    await quick.click();
    await page.getByRole("heading", { name: "Could not confirm enough free GPU memory", exact: true }).waitFor();
    const verifies = await page.evaluate(() => fixture.calls.filter(c => c.action === "verify").length);
    assert.equal(await page.evaluate(() => fixture.finished), 1);
    await page.evaluate(() => { fixture.failure = "RAM headroom is below the immutable model plan"; });
    await page.getByRole("button", { name: "Try included starter", exact: true }).click();
    await page.getByRole("heading", { name: "Could not confirm enough free RAM", exact: true }).waitFor();
    const beforeBack = await page.evaluate(() => fixture.calls.length);
    await page.getByRole("button", { name: "Back to recommended model", exact: true }).click();
    assert.equal(await recovery.isVisible(), false);
    assert.equal(await quick.isVisible(), true);
    assert.equal(await page.evaluate(() => fixture.calls.length), beforeBack, "returning to the recommendation is UI-only");
    await page.locator(".setup-customize > summary").click();
    const starter = page.getByRole("button", { name: "Use included offline starter", exact: true });
    await page.evaluate(() => { fixture.failure = ""; });
    await starter.click();
    await page.waitForFunction(() => fixture.finished === 2);
    assert.equal(await page.evaluate(() => fixture.calls.filter(c => c.action === "verify").at(-1).input.provider), "starter");
    assert.equal(await page.evaluate(() => fixture.calls.filter(c => c.action === "verify").length), verifies + 2);

    await page.evaluate(() => { fixture.failure = "fresh RAM evidence is unavailable"; });
    await starter.click();
    await page.getByRole("heading", { name: "Could not check available memory", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Try included starter", exact: true }).isVisible(), false);
    await page.setViewportSize({ width: 620, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(out, "memory-check-narrow.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("button", { name: "Use Codex, Claude or an API", exact: true }).click();
    await page.getByRole("heading", { name: "Inference providers", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => fixture.calls.some(c => c.service === "desktopInference" && c.action !== "snapshot")), false);
    assert.equal(await page.evaluate(() => fixture.finished), 2, "opening alternatives must not change the model");

    await page.evaluate(() => { fixture.failure = "The model file could not be read"; });
    await starter.click();
    await page.getByText("The model file could not be read", { exact: true }).waitFor();
    assert.equal(await recovery.isVisible(), false, "unrelated errors must not be called memory pressure");
    assert.equal(await page.evaluate(() => fixture.finished), 2);
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(out, "receipt.json"), JSON.stringify({ passed: true, platform: process.platform,
      mode: "actual-renderer-synthetic-IPC", network: false, modelDownloads: false, localInference: false,
      checks: ["RAM guidance", "same-model retry without transfer", "no automatic fallback", "GPU guidance", "explicit starter choice", "failed starter can return to recommendation without effects", "unknown telemetry differs from memory-fit failure", "alternatives require explicit setup", "generic errors retained", "narrow layout"], errors }, null, 2));
    console.log("Setup recovery UI passed: " + out);
  })().catch(async error => {
    console.error(error); process.exitCode = 1;
    try { const page = await desktop.firstWindow(); fs.writeFileSync(path.join(out, "failure.txt"), await page.locator("body").innerText()); } catch {}
  }).finally(async () => { await desktop?.close().catch(() => {}); });
}
