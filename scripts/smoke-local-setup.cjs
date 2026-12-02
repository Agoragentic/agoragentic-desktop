"use strict";

// Isolated native setup/model smoke. It never downloads a catalog model and
// never uses the user's normal Desktop data directory.
const { _electron: electron } = require("playwright-core");
const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const executablePath = path.resolve(process.argv[2] || require("electron"));
const sourceLaunch = !process.argv[2];
const evidence = fs.mkdtempSync(path.join(root, ".smoke-local-setup-"));
const profile = path.join(evidence, "profile");
fs.mkdirSync(profile, { recursive: true });
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
  version: 1,
  setupComplete: false,
  settings: { provider: "starter", model: "", theme: "light" },
  conversations: [],
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false, steps: [], receipts: [], events: [] },
  usageReporting: { enabled: false },
}));

const receipt = { platform: process.platform, arch: process.arch, executablePath, profile, evidence };
let desktop, page;
function execBounded(file, args, timeoutMs, cwd) {
  const began = Date.now();
  return new Promise((resolve) => {
    execFile(file, args, { cwd, timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true, maxBuffer: 256 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error && typeof error.code === "number" ? error.code : error ? -1 : 0,
        errorCode: error?.code || null, errorMessage: String(error?.message || "").slice(-4000), signal: error?.signal || null,
        killed: error?.killed === true, elapsedMs: Date.now() - began, stdout: String(stdout || "").slice(-12000), stderr: String(stderr || "").slice(-12000) });
    });
  });
}
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}
async function probeMacMetal() {
  if (process.platform !== "darwin" || process.arch !== "arm64") return { status: "not-applicable" };
  const resources = sourceLaunch ? path.join(root, "vendor", "starter") : path.resolve(path.dirname(executablePath), "..", "Resources", "starter");
  const binary = path.join(resources, "llama-server"), model = path.join(resources, "starter.gguf");
  assert.ok(fs.existsSync(binary) && fs.existsSync(model), "the packaged native engine and starter must exist");
  // The fresh macOS runner measured 24 seconds for its first native device
  // discovery (127 ms warm). Allow bounded cold initialization, retaining the
  // actual exit/timeout diagnostics rather than flattening them into -1.
  const devices = await execBounded(binary, ["--list-devices"], 60000, resources);
  receipt.metalDiscovery = devices;
  assert.equal(devices.code, 0, "the packaged engine must complete GPU discovery");
  const advertised = (devices.stdout + "\n" + devices.stderr).split(/\r?\n/).find(line => /^\s*(?:MTL|Metal)\d*:\s*\S/i.test(line));
  if (!advertised) return { status: "unavailable", reason: "No Metal device advertised by the packaged engine on this host." };
  const port = await freePort(), token = require("node:crypto").randomBytes(24).toString("hex");
  const child = spawn(binary, ["--model", model, "--host", "127.0.0.1", "--port", String(port), "--alias", "agoragentic-metal-smoke", "--ctx-size", "2048", "--parallel", "1", "--no-webui", "--gpu-layers", "all", "--verbosity", "4"], { cwd: resources, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, LLAMA_API_KEY: token } });
  let stderr = "", failure, closed = false;
  child.on("error", error => { failure = error; });
  const ended = new Promise(resolve => child.once("close", () => { closed = true; resolve(); }));
  child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString()).slice(-12000); });
  const base = "http://127.0.0.1:" + port + "/v1";
  try {
    let ready = false;
    for (let i = 0; i < 120; i++) {
      if (failure) throw failure;
      if (closed) throw Error("The Metal engine exited during startup.");
      try { const response = await fetch(base + "/models", { headers: { authorization: "Bearer " + token }, signal: AbortSignal.timeout(500) }); if (response.ok && (await response.json()).data?.some(item => item.id === "agoragentic-metal-smoke")) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(ready, "the advertised Metal device must load the starter");
    const response = await fetch(base + "/chat/completions", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ model: "agoragentic-metal-smoke", messages: [{ role: "user", content: "Reply with only hello." }], max_tokens: 16, stream: false }), signal: AbortSignal.timeout(30000) });
    const json = await response.json(), reply = String(json.choices?.[0]?.message?.content || "").trim(), offload = stderr.match(/offloaded\s+(\d+)\/(\d+)\s+layers/i);
    assert.ok(response.ok && reply, "Metal inference must return a real reply");
    assert.ok(offload && Number(offload[1]) > 0, "Metal inference must actually offload layers");
    return { status: "tested", backend: "metal", device: advertised.trim(), offload: offload[0] };
  } finally {
    if (!closed) child.kill();
    let timer;
    await Promise.race([ended, new Promise(resolve => { timer = setTimeout(resolve, 3000); })]);
    clearTimeout(timer);
    if (!closed) {
      child.kill("SIGKILL");
      await Promise.race([ended, new Promise(resolve => { timer = setTimeout(resolve, 3000); })]);
      clearTimeout(timer);
      if (!closed) { child.unref(); child.stderr.destroy(); throw Error("Metal smoke cleanup could not confirm process exit."); }
    }
  }
}
async function launch() {
  desktop = await electron.launch({ executablePath, args: sourceLaunch ? [root] : [], timeout: 60000,
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1", ELECTRON_RUN_AS_NODE: undefined } });
  page = await desktop.firstWindow();
  page.setDefaultTimeout(30000);
  await page.waitForFunction(() => !!window.workspace);
}
async function goChat() {
  const nav = page.locator('nav button[data-page="chat"]');
  if (await nav.count()) await nav.click();
  await page.locator("textarea").waitFor();
}

(async () => {
  await launch();
  receipt.hardware = await page.evaluate(() => window.workspace.setup("inspect"));
  receipt.recommendation = await page.evaluate(() => window.workspace.library("recommend"));
  receipt.library = await page.evaluate(() => window.workspace.library("list"));
  assert.ok(receipt.hardware && Number.isFinite(receipt.hardware.freeDiskGiB), "hardware inspection did not return a bounded result");
  assert.ok(receipt.library && Array.isArray(receipt.library.catalog), "model-library inspection did not return a catalog");

  const proof = await page.evaluate(() => window.workspace.setup("verify", { provider: "starter" }));
  assert.ok(proof && proof.model, "starter verification returned no model");
  receipt.backend = proof.backend || null;
  receipt.replyMs = proof.replyMs;
  receipt.setupProof = { provider: proof.provider, model: proof.model, backend: proof.backend || null, replyMs: proof.replyMs };
  assert.equal(proof.backend, "cpu", "starter setup verification should use the explicit CPU starter path");
  receipt.metal = await probeMacMetal();
  await page.evaluate(({ model }) => window.workspace.setup("finish", { provider: "starter", model }), { model: proof.model });
  // setup.finish commits through the main process; reload to exercise the same
  // renderer boot path a packaged user sees after completing setup.
  await page.reload();
  await page.waitForFunction(() => !!window.workspace);
  await goChat();

  const chat = await page.evaluate(() => window.workspace.chat("new"));
  await page.getByRole("button", { name: "Choose a chat model", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Model for replies" });
  await picker.getByRole("combobox", { name: "Runtime", exact: true }).selectOption("local");
  await picker.getByRole("combobox", { name: "Model", exact: true }).selectOption("starter");
  await picker.getByRole("button", { name: "Save", exact: true }).click();
  const settingsAfterPicker = await page.evaluate(() => window.workspace.settings("get"));
  assert.equal(settingsAfterPicker.provider, "starter");
  receipt.picker = { visible: true, selected: "starter" };
  await page.screenshot({ path: path.join(evidence, "setup-model-picker.png"), animations: "disabled" });

  const sent = await page.evaluate(({ id }) => window.workspace.chat("send", { id, text: "Reply with just hello." }), { id: chat.id });
  const reply = sent.messages?.find(message => message.role === "assistant") || sent.messages?.at(-1);
  assert.ok(reply?.content?.trim(), "simple local Prime chat returned no text");
  receipt.reply = { model: reply.model || null, runtime: reply.runtime || null, text: String(reply.content).slice(0, 240) };
  assert.equal(reply.runtime, "prime", "simple smoke reply did not use Prime");
  await page.screenshot({ path: path.join(evidence, "setup-simple-prime.png"), animations: "disabled" });

  await desktop.close(); desktop = null;
  await launch();
  const restored = await page.evaluate(id => window.workspace.chat("get", { id }), chat.id);
  const restoredSettings = await page.evaluate(() => window.workspace.settings("get"));
  assert.ok(restored?.messages?.some(message => message.role === "assistant" && message.content === reply.content), "chat reply did not survive restart");
  assert.equal(restoredSettings.provider, "starter");
  receipt.restart = { chatPreserved: true, provider: restoredSettings.provider, setupComplete: restoredSettings.setupComplete === true };
  receipt.ok = true;
  fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ ok: true, platform: receipt.platform, backend: receipt.backend, metal: receipt.metal, reply: receipt.reply, recommendation: receipt.recommendation?.id || null, restart: receipt.restart, evidence }, null, 2));
})().catch(async error => {
  receipt.error = error.stack || error.message;
  fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.error(receipt.error);
  console.error(JSON.stringify({ ok: false, evidence }));
  process.exitCode = 1;
}).finally(async () => { await desktop?.close().catch(() => {}); });
