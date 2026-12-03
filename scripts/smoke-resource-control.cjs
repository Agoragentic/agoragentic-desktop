"use strict";

// Resource-control qualification harness. Synthetic admission tests are
// labelled as such; only the native inference section launches owned llama
// processes. No desktop profile, connector, provider, or external service is
// touched. Run only with explicit owner approval.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const { createEngine } = require("../src/engine.cjs");
const { createLocalExecution } = require("../src/local-execution.cjs");
const { createResourcePlanCoordinator, ResourceWaitError } = require("../src/resource-plan.cjs");
const { createPrimeTurn } = require("../src/prime-turn.cjs");

const root = path.resolve(__dirname, "..");
const evidence = fs.mkdtempSync(path.join(root, ".build-cache", "smoke-resource-control-"));
const runtime = path.resolve(process.env.RESOURCE_RUNTIME_ROOT || path.join(root, "vendor", "starter"));
const modelRoot = path.resolve(process.env.LIQUID_MODEL_ROOT || "D:/Agoragentic/Models");
const starter = path.join(runtime, "starter.gguf");
const liquid = path.join(modelRoot, "Liquid-Fusion-VL-2B", "Liquid-Fusion-VL-2B-Q4_K_M.gguf");
const STARTER_SHA256 = "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db";
const LIQUID_SHA256 = "1e6ff29fd5e3748de091724ec6ff6ede22102668c10ce7cf45eefe014c44d670";
const receipt = { evidence, runtime, modelRoot, synthetic: [], native: [], prime: null };

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function digest(file) {
  const hash = crypto.createHash("sha256");
  for await (const block of fs.createReadStream(file, { highWaterMark: 2 * 1024 * 1024 })) hash.update(block);
  return hash.digest("hex");
}
async function requireFile(file, label, expectedSha256) {
  if (!fs.existsSync(file)) throw Error(`${label} is unavailable; no model was downloaded.`);
  const sha256 = await digest(file);
  if (sha256 !== expectedSha256) throw Error(`${label} failed its pinned SHA-256 check.`);
  return { path: file, bytes: fs.statSync(file).size, sha256 };
}
function snapshot({ ramMiB = 16000, availableRamMiB = 12000, gpuFreeMiB = 10000, gpuMiB = 12000, gpu = true } = {}) {
  const now = Date.now();
  return { capturedAt: now, ramCapturedAt: now, gpuCapturedAt: now, ramMiB, availableRamMiB,
    ...(gpu ? { vulkanDevices: [{ index: 0, name: "Synthetic GPU", memoryMiB: gpuMiB, freeMiB: gpuFreeMiB }] } : {}) };
}
function fakeEngine() {
  let current = null, active = 0;
  return { current: () => current, connect: async selection => { current = { model: selection.modelId, backend: selection.backend, device: selection.device || null, vision: !!selection.vision }; return { endpoint: "http://127.0.0.1:1/v1", model: selection.modelId }; }, unload: async () => { current = null; }, unloadIfIdle: async () => { current = null; return true; }, activeCount: () => active, _active: n => { active = n; } };
}
async function syntheticAdmission() {
  let sample = snapshot({ availableRamMiB: 2600, gpuFreeMiB: 300 });
  const coordinator = createResourcePlanCoordinator({ readSnapshot: async () => sample, policy: { recoveryDwellMs: 0, waitIntervalMs: 25 } });
  const engine = fakeEngine();
  const plans = { liquid: { modelId: "liquid", modelKey: "liquid", backend: "cpu", device: null, sizeMiB: 900, ramMiB: 900, gpuMiB: 0, reserveMiB: 100 }, starter: { modelId: "starter", modelKey: "starter", backend: "cpu", device: null, sizeMiB: 470, ramMiB: 500, gpuMiB: 0, reserveMiB: 100 } };
  const execution = createLocalExecution({ engine, coordinator, readSnapshot: async () => sample, library: { plan: async ({ id }) => plans[id] }, platform: process.platform });
  const cpu = await execution.begin({ provider: "library", model: "liquid" }, { kind: "foreground" });
  assert.equal(cpu.plan.backend, "cpu"); receipt.synthetic.push({ case: "gpu-unavailable-liquid-cpu", result: "admitted-cpu", label: "synthetic" }); cpu.release();

  const constrained = snapshot({ ramMiB: 16000, availableRamMiB: 1200, gpuFreeMiB: 300 });
  let constrainedSample = constrained;
  const priority = createResourcePlanCoordinator({ readSnapshot: async () => constrainedSample, policy: { recoveryDwellMs: 0, waitIntervalMs: 15 } });
  const bgPlan = priority.makePlan({ backend: "cpu", modelKey: "background", ramMiB: 500 });
  const bg = priority.acquire(bgPlan, { kind: "background" });
  await sleep(35);
  let foregroundFinished = false;
  const fg = await priority.acquire(priority.makePlan({ backend: "cpu", modelKey: "foreground", ramMiB: 700 }), { kind: "foreground" });
  foregroundFinished = true; fg.release(); assert.equal(foregroundFinished, true);
  constrainedSample = snapshot({ ramMiB: 16000, availableRamMiB: 12000, gpuFreeMiB: 9000 });
  const bgLease = await bg; bgLease.release(); receipt.synthetic.push({ case: "foreground-priority-background-wait", foregroundFinished, resumed: true, label: "synthetic" });
  constrainedSample = snapshot({ ramMiB: 16000, availableRamMiB: 1200, gpuFreeMiB: 300 });
  const cancelController = new AbortController();
  const cancelled = priority.acquire(bgPlan, { kind: "background", signal: cancelController.signal });
  cancelController.abort(); await assert.rejects(cancelled, /cancelled/i);
  receipt.synthetic.push({ case: "background-cancel", cancelled: true, label: "synthetic" });

  const fallbackCoordinator = createResourcePlanCoordinator({ readSnapshot: async () => snapshot({ ramMiB: 16000, availableRamMiB: 3000, gpuFreeMiB: 100 }), policy: { waitIntervalMs: 15 } });
  const fallbackEngine = fakeEngine();
  const fallbackExec = createLocalExecution({ engine: fallbackEngine, coordinator: fallbackCoordinator, readSnapshot: async () => snapshot({ ramMiB: 16000, availableRamMiB: 3000, gpuFreeMiB: 100 }), library: { plan: async ({ id }) => { if (id === "liquid") throw new ResourceWaitError("Available memory is below the estimated model requirement."); return plans.starter; } } });
  const fallback = await fallbackExec.begin({ provider: "library", model: "liquid" }, { kind: "foreground" });
  assert.equal(fallback.resourceFallback.model, "starter"); assert.equal(fallback.config.model, "agoragentic-starter"); fallback.release();
  receipt.synthetic.push({ case: "liquid-to-starter-fallback", fallback: fallback.resourceFallback, label: "synthetic" });
}
function trackedSpawn(records) {
  return (file, args, options) => { const child = spawn(file, args, options); const item = { child, file, args: args.slice(), pid: child.pid }; records.push(item); child.once("exit", (code, signal) => { item.exit = { code, signal }; }); return child; };
}
async function waitForOwnedExit(item) {
  if (item?.exit || item?.child?.exitCode !== null || item?.child?.signalCode) return;
  await new Promise((resolve,reject) => {
    const timer=setTimeout(()=>{item.child.removeListener("exit",done);reject(Error("Owned model did not exit within 10 seconds: "+item.pid));},10000);
    function done(){clearTimeout(timer);resolve();}
    item.child.once("exit",done);
  });
}
async function requestText(config, text) {
  const response = await fetch(config.endpoint + "/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + config.token }, body: JSON.stringify({ model: config.model, messages: [{ role: "user", content: text }], max_tokens: 80, temperature: 0, stream: false }), signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw Error("native loopback inference returned HTTP " + response.status);
  return (await response.json()).choices?.[0]?.message?.content || "";
}
async function nativeInference() {
  const starterInfo = await requireFile(starter, "Starter model", STARTER_SHA256);
  const liquidInfo = await requireFile(liquid, "Liquid model", LIQUID_SHA256);
  const children = [];
  const engine = createEngine(runtime, { platform: process.platform, arch: process.arch, spawnImpl: trackedSpawn(children) });
  try {
  let sample = snapshot({ ramMiB: 16000, availableRamMiB: 8000, gpuFreeMiB: 0, gpu: false });
  const coordinator = createResourcePlanCoordinator({ readSnapshot: async () => sample, policy: { readTimeoutMs: 5000 } });
  const library = { plan: async ({ id, preferCpu }) => {
    if (id === "liquid-fusion-vl-2b-q4km") {
      // Only telemetry is synthetic. The real coordinator must reject the
      // planned GPU allocation and, later, insufficient RAM for the CPU plan.
      return { modelPath: liquidInfo.path, modelId: id, modelKey: id, backend: preferCpu ? "cpu" : "vulkan", device: preferCpu ? null : "Vulkan0", sizeMiB: 1048 };
    }
    return { modelPath: starterInfo.path, modelId: "agoragentic-starter", modelKey: "starter", backend: "cpu", device: null, sizeMiB: 470, ramMiB: 1200, gpuMiB: 0, reserveMiB: 1024 };
  } };
  const execution = createLocalExecution({ engine, library, coordinator, readSnapshot: async () => sample, platform: process.platform });
  const liquidSession = await execution.begin({ provider: "library", model: "liquid-fusion-vl-2b-q4km" }, { kind: "foreground" });
  assert.equal(liquidSession.plan.backend, "cpu", "GPU-unavailable Liquid path must select CPU before engine load.");
  assert.equal(liquidSession.resourceFallback?.model,"cpu");
  const liquidText = await requestText(liquidSession.config, "Reply with exactly the word READY."); assert.match(liquidText, /READY/i);
  const liquidProcess = children.at(-1); liquidSession.release(); await engine.unload(); assert.equal(engine.current(), null);
  await waitForOwnedExit(liquidProcess);
  receipt.native.push({ case: "liquid-cpu-local-execution-and-unload", model: liquidSession.config.model, backend: liquidSession.plan.backend, reply: liquidText.slice(0, 120), pid: liquidProcess.pid, exited: liquidProcess.exit !== undefined, label: "actual native process + synthetic telemetry" });

  sample = snapshot({ ramMiB: 16000, availableRamMiB: 2500, gpuFreeMiB: 0, gpu: false });
  const qwenSession = await execution.begin({ provider: "library", model: "liquid-fusion-vl-2b-q4km" }, { kind: "foreground" });
  assert.equal(qwenSession.resourceFallback?.model, "starter"); assert.equal(qwenSession.config.model, "agoragentic-starter");
  const qwenText = await requestText(qwenSession.config, "Reply with exactly the word READY."); assert.match(qwenText, /READY/i);
  const qwenProcess = children.at(-1); qwenSession.release(); await engine.unload(); assert.equal(engine.current(), null);
  await waitForOwnedExit(qwenProcess);
  receipt.native.push({ case: "liquid-to-qwen-fallback-and-unload", requested: "liquid-fusion-vl-2b-q4km", fallback: qwenSession.resourceFallback, model: qwenSession.config.model, reply: qwenText.slice(0, 120), pid: qwenProcess.pid, exited: qwenProcess.exit !== undefined, label: "actual native process + synthetic telemetry" });

  // The real Prime executable receives the Liquid loopback endpoint. Only its
  // read-only web.search callback is mocked, and it is deliberately failed.
  sample = snapshot({ ramMiB: 16000, availableRamMiB: 8000, gpuFreeMiB: 0, gpu: false });
  const primeSession = await execution.begin({ provider: "library", model: "liquid-fusion-vl-2b-q4km" }, { kind: "foreground" });
  await primeFailure(primeSession.config); const primeProcess = children.at(-1);
  primeSession.release(); await engine.unload(); assert.equal(engine.current(), null);
  await waitForOwnedExit(primeProcess);
  } finally {
    try { await engine.unload(); } catch {}
    engine.stop();
    for (const item of children) {
      if (!item.exit && item.child.exitCode === null && !item.child.signalCode) item.child.kill();
      await waitForOwnedExit(item);
    }
  }
}
async function primeFailure(config) {
  const turn = createPrimeTurn(process.env.RESOURCE_VENDOR_ROOT || path.join(root, "vendor"));
  const result = await turn({ ...config, messages: [{ role: "user", content: "Use the read-only web.search tool for the synthetic fixture, then report the search failure explicitly. Do not invent a result." }], assistantTools: { catalog: () => [{ name: "web.search", description: "Read-only search", parameters: {} }], execute: async () => { throw Object.assign(Error("Synthetic loopback search unavailable"), { category: "network" }); } } });
  const failed = result.receipts.find(row => row.name === "web.search"); assert.equal(failed.status, "failed"); assert.match(result.text, /failed|could not fetch/i); receipt.prime = { case: "read-only-web-search-failure", receipt: failed, explicitReply: result.text.slice(0, 240), label: "actual native Prime + synthetic failing tool" };
}
async function main() {
  await syntheticAdmission();
  if (!process.argv.includes("--skip-native")) await nativeInference();
  receipt.ok = true; fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2)); console.log(JSON.stringify({ ok: true, evidence, synthetic: receipt.synthetic.map(x => x.case), native: receipt.native.map(x => x.case), prime: receipt.prime?.case }));
}
main().catch(error => { receipt.ok = false; receipt.error = String(error.stack || error); fs.writeFileSync(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2)); console.error(receipt.error); console.error("Evidence:", evidence); process.exitCode = 1; });
