"use strict";
// Start an isolated Magnitude CLI with the same installer used by Desktop.
// Both engines use the same GGUF and the real Desktop streaming reader.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const { createEngine } = require("../src/engine.cjs");
const { createDesktopRuntimes } = require("../src/desktop-runtimes.cjs");
const { isCompletionStream, readCompletionStream } = require("../src/inference-stream.cjs");

const digest = "bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517";
const { createMagnitudeRuntime, VERSION } = require("../src/magnitude-runtime.cjs");
const cases = [
  ["Reply with exactly the word READY.", "READY"],
  ["Copy this text exactly, without quotes or explanation: The agent checked the calendar and found a meeting at noon.", "The agent checked the calendar and found a meeting at noon."],
  ["Return only the city from this record: owner=Jamie, city=Boston, day=Tuesday.", "Boston"],
  ["Calculate 21 + 16. Reply with only the integer.", "37"],
  ["Return only the color from this record: type=desk, color=blue, quantity=2.", "blue"],
  ["Copy this text exactly, without quotes or explanation: Please review the draft before the team sends it tomorrow.", "Please review the draft before the team sends it tomorrow."],
];
const round = value => Math.round(value * 10) / 10;
function summarize(samples) {
  const median = key => [...samples].map(row => row[key]).sort((a, b) => a - b)[Math.floor(samples.length / 2)];
  const tokens = samples.map(row => row.completionTokens);
  return {
    samples: samples.length, exact: samples.filter(row => row.exact).length,
    medianFirstTextMs: median("firstTextMs"), medianTotalMs: median("totalMs"),
    // Includes prompt processing, model reasoning and transfer. Do not infer decode speed.
    endToEndTokensPerSecond: tokens.every(t => t > 0)
      ? round(1000 * tokens.reduce((a, b) => a + b) / samples.reduce((sum, row) => sum + row.totalMs, 0)) : null,
  };
}

async function infer(config, [prompt, expected], cold = false) {
  const signal = AbortSignal.timeout(cold && !config.backend ? 300000 : 120000);
  const started = performance.now();
  const response = await fetch(config.endpoint + "/chat/completions", {
    method: "POST", redirect: "error", signal,
    headers: { "content-type": "application/json", ...(config.token ? { Authorization: "Bearer " + config.token } : {}) },
    body: JSON.stringify({ model: config.model, messages: [{ role: "user", content: prompt }], temperature: 0,
      max_tokens: 128, stream: true, stream_options: { include_usage: true },
      ...(config.backend ? { chat_template_kwargs: { enable_thinking: false } } : config.noReasoning ? { reasoning_effort: "none" } : {}) }),
  });
  assert.ok(response.ok, "Chat returned HTTP " + response.status);
  assert.ok(isCompletionStream(response), "Expected a streaming response");
  let first;
  const result = await readCompletionStream(response, { signal, onText: () => { first ??= performance.now(); } });
  const text = result.choices[0].message.content.trim();
  assert.ok(first && text, "The model returned no visible reply");
  return { firstTextMs: round(first - started), totalMs: round(performance.now() - started),
    completionTokens: result.usage?.completion_tokens ?? null, characters: text.length, exact: text === expected };
}

async function measure(config, start) {
  const first = await infer(config, cases[0], true);
  console.log("First reply", config.backend || "magnitude", first.totalMs, "ms", { exact: first.exact });
  const coldMs = round(performance.now() - start);
  const warm = [];
  for (const task of cases.slice(1)) warm.push(await infer(config, task));
  return { coldMs, first, warm, ...summarize(warm) };
}

// Force the Game Mode signal, not a specific backend. Measure a real agent
// turn through the work queue and the normal CPU resource plan on this host.
async function gamingRun(engine, modelPath, modelId) {
  const { createResourcePlanCoordinator } = require("../src/resource-plan.cjs");
  const { createLocalExecution } = require("../src/local-execution.cjs");
  const { createInferenceManager } = require("../src/inference-manager.cjs");
  const { readSnapshot } = require("../src/resource-telemetry.cjs").createResourceTelemetry();
  const coordinator = createResourcePlanCoordinator({ readSnapshot });
  const manager = createInferenceManager({ engine, runtime: { current: () => null },
    gameMode: () => true, getState: () => ({ settings: { magnitudeEnabled: true } }), level: () => "normal" });
  const library = { plan: async ({ preferCpu }) => {
    assert.equal(preferCpu, true);
    return { modelPath, modelId, sha256: digest, sizeMiB: fs.statSync(modelPath).size / 2**20, backend: "cpu" };
  } };
  const local = createLocalExecution({ engine, library, coordinator, readSnapshot, gameMode: manager.gaming, inference: manager });
  const started = performance.now();
  let session;
  try {
    session = await local.begin({ provider: "library", model: modelId, resourceFallback: false },
      { kind: "background", deferIfWaiting: true, signal: AbortSignal.timeout(180000) });
    const config = session.config;
    assert.equal(config.backend, "cpu");
    assert.equal(config.gameMode, true);
    const measured = await measure(config, started);
    console.log("Game Mode", summarize(measured.warm));
    return { ...measured, backend: config.backend, forcedGameSignal: true, loadMs: config.loadMs };
  } finally { session?.release(); local.stop(); coordinator.stop(); }
}

// Reopen the installed archives in a second session and exercise the Settings
// comparison itself. Only preference storage and the library index are fixtures.
async function compareInManager({ resources, directory, modelPath, model, backend, device }) {
  const { createResourcePlanCoordinator } = require("../src/resource-plan.cjs");
  const { createLocalExecution } = require("../src/local-execution.cjs");
  const { createInferenceManager } = require("../src/inference-manager.cjs");
  const { readSnapshot } = require("../src/resource-telemetry.cjs").createResourceTelemetry();
  const coordinator = createResourcePlanCoordinator({ readSnapshot });
  const engine = createEngine(resources);
  const runtime = createMagnitudeRuntime({ directory });
  const settings = { provider: "library", model, resourceFallback: false };
  const state = { settings, modelLibrary: { selected: model, models: { [model]: { name: model, sha256: digest } } } };
  const library = { plan: async ({ id, preferCpu }) => {
    assert.equal(id, model);
    return { modelPath, modelId: id, sha256: digest, sizeMiB: fs.statSync(modelPath).size / 2**20,
      backend: preferCpu ? "cpu" : backend, device: preferCpu ? undefined : device };
  } };
  const manager = createInferenceManager({ runtime, engine, getState: () => state, updateState: fn => fn(state),
    version: "benchmark/" + VERSION, level: () => "normal", gameMode: () => false,
    begin: (...args) => local.begin(...args), busy: () => local.snapshot().active });
  const local = createLocalExecution({ engine, library, coordinator, readSnapshot, gameMode: manager.gaming, inference: manager });
  try {
    const initial = await manager.rpc("inferenceStatus");
    assert.ok(initial.installed && !initial.enabled);
    console.log("Comparing engines from Settings");
    const compared = await manager.rpc("compareInference");
    assert.equal(compared.enabled, true);
    assert.equal(state.settings.inferenceScores.length, 1);
    assert.ok(compared.comparison.desktop.coldMs && compared.comparison.magnitude.coldMs);
    assert.ok(runtime.current());
    console.log("Settings comparison passed", compared.comparison);
    await manager.rpc("inferenceMode", { mode: "gaming" });
    assert.equal(runtime.current(), null);
    const turn = await local.begin(settings, { kind: "background", deferIfWaiting: true, signal: AbortSignal.timeout(180000) });
    try {
      assert.equal(turn.config.backend, "cpu");
      assert.equal(turn.config.gameMode, true);
      const reply = await infer(turn.config, cases[0]);
      assert.equal(reply.exact, true);
      return { ...compared.comparison, answersPerEngine: 4, gameSwitch: true, afterSwitch: reply };
    } finally { turn.release(); }
  } finally {
    local.stop();
    coordinator.stop();
    engine.stop();
    await runtime.dispose();
  }
}

async function main() {
  const [resources, modelPath, backend, reportPath, device] = process.argv.slice(2);
  assert.ok(reportPath && ["metal", "vulkan", "cpu"].includes(backend), "Provide starter directory, GGUF, backend, report path and optional Vulkan device");
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(modelPath)) hash.update(chunk);
  assert.equal(hash.digest("hex"), digest);
  const report = { platform: process.platform, architecture: process.arch, cpu: os.cpus()[0].model,
    memoryGiB: round(os.totalmem() / 2 ** 30), model: "Qwen3.5-0.8B-Q4_K_M", digest };
  const save = () => fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  const model = report.model;
  const engine = createEngine(resources);
  try {
    const start = performance.now();
    const config = await engine.connect({ modelPath, modelId: model, backend, device });
    assert.equal(config.backend, backend);
    report.desktop = { backend, device, offload: config.offload, loadMs: config.loadMs, ...await measure(config, start) };
    console.log("Desktop", summarize(report.desktop.warm));
    save();
    await engine.unload();
    report.gameMode = await gamingRun(engine, modelPath, model);
    save();
    await engine.unload();
  } finally { engine.stop(); }

  const directory = fs.mkdtempSync(require("node:path").join(os.tmpdir(), "desktop-mag-"));
  const runtime = createMagnitudeRuntime({ directory, onDiagnostic: data => {
    // Synthetic clean runner only. Print bounded categories, never raw logs.
    const line = String(data);
    const words = line.match(/\b(?:socket|installation|argument|address|unsupported|launcher|application|permission|denied|directory|state|control|service|already|data|long|invalid|path|failed|lock|port|version|installed|missing|error|exited|runtime|resolve|connect|available|refused|owner|loopback|require|running|profile|timeout|server|startup|standalone|folder|incomplete|ENOENT|EACCES)\b/ig);
    if (words) console.log("CLI status", words.slice(0, 20).join(" "));
  } });
  const signal = AbortSignal.timeout(8 * 60000);
  let phase = "download";
  try {
    await runtime.install({ signal });
    phase = "start";
    console.log("Magnitude downloads verified");
    const launch = performance.now();
    const config = await runtime.connect({ modelPath, sha256: digest }, { signal });
    const server = { id: "magnitude", label: "Magnitude", endpoint: config.endpoint };
    const startupMs = round(performance.now() - launch);
    phase = "discovery";
    console.log("Magnitude model listed", { startupMs, noReasoning: config.noReasoning });
    let selection;
    const rpc = createDesktopRuntimes({ resources, loopbackEndpoints: [server], selectServer: value => { selection = value; } });
    const [found] = await rpc("discoverServers");
    assert.deepEqual(found.models, [config.model]);
    phase = "generation";
    console.log("Magnitude discovery passed");
    report.magnitude = { version: VERSION, model: config.model, startupMs, ...await measure(config, performance.now()) };
    report.magnitude.coldMs = round(report.magnitude.coldMs + startupMs);
    console.log("Magnitude", summarize(report.magnitude.warm));
    save();
    const { chooseEngine } = require("../src/inference-manager.cjs");
    const comparison = {
      desktop: { coldMs: report.desktop.coldMs, medianTotalMs: report.desktop.medianTotalMs },
      magnitude: { coldMs: report.magnitude.coldMs, medianTotalMs: report.magnitude.medianTotalMs },
    };
    const gaming = chooseEngine({ mode: "gaming", game: true, pressure: false, background: false, vision: false, warm: true, comparison });
    assert.equal(gaming.engine, "desktop", "Game Mode must keep foreground inference on the Desktop engine");
    const balanced = chooseEngine({ mode: "balanced", game: false, pressure: false, background: false, vision: false, warm: true, comparison });
    report.routing = { comparison, gaming, balanced, automatic: chooseEngine({ comparison }), performance: chooseEngine({ mode: "performance", comparison }) };
    save();
    phase = "testServer";
    const proof = await rpc("testServer", { id: server.id, model: config.model });
    assert.ok(proof.runnable, proof.reason);
    await rpc("selectServer", proof);
    assert.deepEqual(selection, { endpoint: server.endpoint, model: config.model });
    report.discoveryTestAndSelection = true;
    save();
  } catch (error) {
    console.error("Magnitude phase failed", phase, error.name);
    throw error;
  } finally { await runtime.dispose(); }
  report.manager = await compareInManager({ resources, directory, modelPath, model, backend, device });
  save();
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
