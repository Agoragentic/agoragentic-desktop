"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { recommendModel } = require("../src/hardware.cjs");
const load = () => import(pathToFileURL(path.join(__dirname, "..", "ui", "library.js")).href);

const gpu = { backend: "vulkan", vulkanDevice: { name: "GPU", freeMiB: 11264, memoryMiB: 12288 }, ramMiB: 32768, availableRamMiB: 4096 };
const cpu = { backend: "cpu", vulkanDevice: null, ramMiB: 16384, availableRamMiB: 8192 };

test("memory budget matches the hardware recommender", async () => {
  const { memoryBudget, fitFor } = await load();
  assert.equal(memoryBudget(gpu), Math.min(11264 * 0.82, 11264 - 1600));
  assert.equal(memoryBudget(cpu), 8192 - Math.max(1600, 8192 * 0.33));
  const catalog = [{ id: "a", sizeMiB: 2000 }, { id: "b", sizeMiB: 9000 }, { id: "c", sizeMiB: 12000 }];
  const rec = recommendModel(gpu, catalog);
  assert.equal(rec.id, "b");
  for (const s of catalog) assert.equal(fitFor(s, gpu).ok, s.sizeMiB <= memoryBudget(gpu));
});

test("a model that does not fit reports how much more memory it needs", async () => {
  const { fitFor } = await load();
  const f = fitFor({ bytes: 12 * 1073741824 }, gpu);
  assert.equal(f.ok, false);
  assert.ok(f.headroomMiB < 0);
  assert.equal(fitFor(null, gpu), null);
  assert.equal(fitFor({ bytes: 1 }, null), null);
});

test("quantization is read from labels and file names", async () => {
  const { quantOf } = await load();
  assert.equal(quantOf({ label: "Qwen3 8B · Q4_K_M" }), "Q4_K_M");
  assert.equal(quantOf({ file: "model-iq2_xs.gguf" }), "IQ2_XS");
  assert.equal(quantOf({ file: "weights-f16.gguf" }), "F16");
  assert.equal(quantOf({ label: "No quant here" }), "");
});
