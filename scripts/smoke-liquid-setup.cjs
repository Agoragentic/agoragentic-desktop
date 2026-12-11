"use strict";
// Opt-in packaged test: isolated profile, existing verified model files, no
// accounts or live tools. The native memory admission and inference are real.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const { _electron } = require("playwright-core");
const output = process.env.AG_LIQUID_SMOKE_DIR;
const modelDirectory = process.env.AG_LIQUID_MODEL_DIR;
if (!output || !path.isAbsolute(output) || fs.existsSync(output)) throw Error("Set AG_LIQUID_SMOKE_DIR to a new absolute directory.");
if (!modelDirectory || !path.isAbsolute(modelDirectory)) throw Error("Set AG_LIQUID_MODEL_DIR to the existing model directory.");
const spec = require("../src/catalog.json").find(x => x.preferredStarter);
const preparedDirectory = [modelDirectory, path.join(modelDirectory, "Liquid-Fusion-VL-2B")]
  .find(directory => [spec.file, spec.projector.file].every(file => fs.existsSync(path.join(directory, file))));
assert.ok(preparedDirectory, "This test reuses an existing complete pair in the model folder or its publisher subfolder; it must not download a model.");
const profile = path.join(output, "profile"); fs.mkdirSync(profile, { recursive: true });
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({ version: 1, conversations: [],
  settings: { provider: "starter", model: "", theme: "light", uiScale: 1.1 },
  modelLibrary: { directory: modelDirectory, models: {} },
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false } }));
const report = { ok: false, platform: process.platform, arch: process.arch, preparedDirectory, checks: [], pageErrors: [], output, profile, startedAt: new Date().toISOString() };
let desktop, page;
const save = () => fs.writeFileSync(path.join(output, "receipt.json"), JSON.stringify(report, null, 2));
const launch = () => _electron.launch({ executablePath: path.resolve(process.argv[2]), args: [], timeout: 45000,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1" } });
async function ready() { page = await desktop.firstWindow(); page.setDefaultTimeout(20000); await page.waitForFunction(() => !!window.workspace?.library); page.on("pageerror", e => report.pageErrors.push(e.message)); }
(async () => {
  try {
    desktop = await launch(); await ready();
    report.version = await desktop.evaluate(({ app }) => app.getVersion());
    report.hardware = await page.evaluate(() => window.workspace.library("hardware", { refresh: true }));
    await page.getByRole("button", { name: "Set up a local model", exact: true }).click();
    const quick = page.locator('[data-action="quick"]');
    await quick.filter({ hasText: "Liquid Fusion" }).waitFor();
    assert.equal(await page.locator(".setup-license").isVisible(), true);
    assert.equal(await page.getByRole("button", { name: "Review Liquid Fusion license" }).isVisible(), true);
    report.recommendation = await page.evaluate(() => window.workspace.library("recommend"));
    assert.equal(report.recommendation.id, spec.id);
    report.reuse = await page.evaluate(id => window.workspace.library("download", { id }), spec.id);
    assert.equal(report.reuse.verified, true); assert.equal(report.reuse.reused, true);
    report.checks.push("Pinned Liquid model and projector reused from the verified model directory without a model download");
    await page.screenshot({ path: path.join(output, "setup.png") });
    // Real UI transfer -> checksum reuse -> managed reply test -> activation.
    await quick.click();
    let settings;
    const deadline = Date.now() + 120000;
    do {
      settings = await page.evaluate(() => window.workspace.settings("get"));
      if (settings.setupComplete && settings.provider === "library" && settings.model === spec.id) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    } while (Date.now() < deadline);
    assert.equal(settings.setupComplete, true, await page.locator(".setup-progress").textContent().catch(() => "Setup did not finish"));
    assert.equal(settings.provider, "library"); assert.equal(settings.model, spec.id);
    assert.equal(settings.uiScale, 1.1);
    report.library = await page.evaluate(() => window.workspace.library("list"));
    report.liquid = report.library.catalog.find(item => item.id === spec.id).testReceipt;
    assert.ok(report.liquid?.testedAt, "Liquid setup did not retain its real reply receipt");
    if (process.platform === "darwin" && process.arch === "arm64")
      assert.equal(report.liquid.backend, "metal", "Apple Silicon must qualify Liquid on the native Metal path");
    report.routing = await page.evaluate(() => window.workspace.settings("workRouting"));
    assert.equal(report.routing.target.model, spec.id);
    report.checks.push("Quick Setup selected Liquid only after verified local instruction test; unrelated settings preserved");
    const conversation = await page.evaluate(() => window.workspace.chat("new"));
    const marker = "LIQUID-DESKTOP-READY-7319";
    await page.evaluate(({ id, marker }) => window.workspace.chat("send", { id, text: "Reply with only " + marker + "." }), { id: conversation.id, marker });
    report.chat = await page.evaluate(id => window.workspace.chat("get", { id }), conversation.id);
    const answer = report.chat.messages.filter(m => m.role === "assistant").at(-1);
    assert.equal(answer.model, spec.id);
    assert.equal(answer.content.trim(), marker);
    report.checks.push("Packaged Desktop chat returned exact requested marker using Liquid");
    save(); await desktop.close(); desktop = null;
    desktop = await launch(); await ready();
    const restored = await page.evaluate(() => window.workspace.settings("get"));
    assert.equal(restored.provider, "library"); assert.equal(restored.model, spec.id);
    const after = await page.evaluate(id => window.workspace.chat("get", { id }), conversation.id);
    assert.equal(after.messages.at(-1).content, answer.content);
    report.checks.push("Restart preserved Liquid selection and chat receipt");
    const fallback = await page.evaluate(() => window.workspace.settings("chatModel", { kind: "starter" }));
    assert.equal(fallback.provider, "starter");
    const qwenProof = await page.evaluate(() => window.workspace.setup("verify", { provider: "starter" }));
    assert.equal(qwenProof.model, "agoragentic-starter");
    report.qwen = { reply: qwenProof.reply, backend: qwenProof.backend, replyMs: qwenProof.replyMs };
    await page.evaluate(id => window.workspace.settings("chatModel", { kind: "library", id }), spec.id);
    report.checks.push("Included Qwen still loads and replies; Liquid restored afterward");
    assert.deepEqual(report.pageErrors, []);
    report.ok = true;
  } catch (error) { report.error = error.stack || error.message; process.exitCode = 1; }
  finally {
    if (desktop) await desktop.close().catch(error => { report.closeError = error.message; report.ok = false; process.exitCode = 1; });
    report.finishedAt = new Date().toISOString(); save();
    console.log(JSON.stringify({ ok: report.ok, checks: report.checks, error: report.error, output }, null, 2));
  }
})();
