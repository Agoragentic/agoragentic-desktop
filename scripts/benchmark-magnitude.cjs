"use strict";
// Run only on a dedicated local Magnitude instance with this one benchmark model.
// Both engines use the same GGUF and the real Desktop streaming reader.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");
const { createEngine } = require("../src/engine.cjs");
const { createDesktopRuntimes } = require("../src/desktop-runtimes.cjs");
const { isCompletionStream, readCompletionStream } = require("../src/inference-stream.cjs");

const digest = "bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517";
const server = { id: "magnitude", label: "Magnitude", endpoint: "http://127.0.0.1:10100/inference/v1" };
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

async function infer(config, [prompt, expected]) {
  const signal = AbortSignal.timeout(120000);
  const started = performance.now();
  const response = await fetch(config.endpoint + "/chat/completions", {
    method: "POST", redirect: "error", signal,
    headers: { "content-type": "application/json", ...(config.token ? { Authorization: "Bearer " + config.token } : {}) },
    body: JSON.stringify({ model: config.model, messages: [{ role: "user", content: prompt }], temperature: 0,
      max_tokens: 512, stream: true, stream_options: { include_usage: true },
      ...(config.backend ? { chat_template_kwargs: { enable_thinking: false } } : { reasoning_effort: "none" }) }),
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
  const first = await infer(config, cases[0]);
  const coldMs = round(performance.now() - start);
  const warm = [];
  for (const task of cases.slice(1)) warm.push(await infer(config, task));
  return { coldMs, first, warm, ...summarize(warm) };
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
  let selection;
  const rpc = createDesktopRuntimes({ resources, loopbackEndpoints: [server], selectServer: value => { selection = value; } });
  let found;
  for (let i = 0; i < 60; i++) {
    [found] = await rpc("discoverServers");
    if (found.models.length) break;
    await sleep(1000);
  }
  assert.equal(found.models.length, 1, "Expected one isolated Magnitude model");
  const [model] = found.models;
  assert.match(model, /qwen/i);
  const engine = createEngine(resources);
  try {
    const start = performance.now();
    const config = await engine.connect({ modelPath, modelId: model, backend, device });
    assert.equal(config.backend, backend);
    report.desktop = { backend, device, offload: config.offload, loadMs: config.loadMs, ...await measure(config, start) };
    console.log("Desktop", summarize(report.desktop.warm));
    save();
    await engine.unload();
  } finally { engine.stop(); }

  await sleep(1000);
  report.magnitude = { model, ...await measure({ endpoint: server.endpoint, model }, performance.now()) };
  console.log("Magnitude", summarize(report.magnitude.warm));
  save();
  const proof = await rpc("testServer", { id: server.id, model });
  assert.ok(proof.runnable, proof.reason);
  await rpc("selectServer", proof);
  assert.deepEqual(selection, { endpoint: server.endpoint, model });
  report.discoveryTestAndSelection = true;
  save();
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
