"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { prepareLiquidModel } = require("../scripts/prepare-liquid-smoke.cjs");

const blob = Buffer.from("liquid-model-fixture");
const projectorBlob = Buffer.from("liquid-projector-fixture");
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const spec = {
  id: "liquid-fusion-vl-2b-q4km", preferredStarter: true, label: "Liquid Fusion fixture",
  repo: "adriandj3/Liquid-Fusion-VL-2B", revision: "a".repeat(40), file: "Liquid-Fusion-VL-2B-Q4_K_M.gguf",
  sha256: hash(blob), bytes: blob.length, license: "lfm-1.0",
  projector: { file: "mmproj-Liquid-Fusion-VL-2B-F16.gguf", sha256: hash(projectorBlob), bytes: projectorBlob.length },
};
async function fixture(t, existing = false) {
  const root = await fs.mkdtemp(path.join(__dirname, ".liquid-smoke-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "Liquid-Fusion-VL-2B");
  if (existing) { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(dir, spec.file), blob); await fs.writeFile(path.join(dir, spec.projector.file), projectorBlob); }
  return { root, dir };
}
const noNetwork = async () => { throw Error("network must not be used when pinned files are present"); };

test("reuses only the exact pinned pair and writes a license notice", async (t) => {
  const f = await fixture(t, true);
  const result = await prepareLiquidModel({ modelRoot: f.root, catalog: [spec], fetchImpl: noNetwork });
  assert.equal(result.verified, true); assert.equal(result.reused, true); assert.equal(result.license, "lfm-1.0");
  assert.equal(result.modelPath, path.join(f.dir, spec.file));
  const notice = JSON.parse(await fs.readFile(result.noticePath, "utf8"));
  assert.equal(notice.license, spec.license); assert.equal(notice.files.length, 2); assert.equal(notice.verified, true);
});

test("clean opt-in directory downloads and verifies the pinned pair", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(calls === 1 ? blob : projectorBlob); };
  const result = await prepareLiquidModel({ modelRoot: f.root, catalog: [spec], fetchImpl });
  assert.equal(result.verified, true); assert.equal(result.reused, false); assert.equal(calls, 2);
  assert.equal(result.modelPath, path.join(f.root, spec.file));
  assert.equal(result.projectorPath, path.join(f.root, spec.projector.file));
  assert.equal(JSON.parse(await fs.readFile(result.noticePath, "utf8")).license, "lfm-1.0");
});

test("refuses a corrupt existing pair instead of overwriting it", async (t) => {
  const f = await fixture(t, true);
  await fs.writeFile(path.join(f.dir, spec.file), "corrupt");
  let calls = 0;
  await assert.rejects(() => prepareLiquidModel({ modelRoot: f.root, catalog: [spec], fetchImpl: async () => { calls++; throw Error("unexpected network"); } }), /model file size has changed|SHA-256 verification failed/);
  assert.equal(calls, 0); assert.equal(await fs.readFile(path.join(f.dir, spec.file), "utf8"), "corrupt");
});

test("requires an absolute model directory", async () => {
  await assert.rejects(() => prepareLiquidModel({ modelRoot: "relative", catalog: [spec] }), /absolute/);
});

test("cancels a hanging pinned download at the finite deadline", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const hangingFetch = async (_url, options) => {
    calls++;
    await new Promise((resolve) => options.signal.addEventListener("abort", resolve, { once: true }));
    throw Error("aborted");
  };
  await assert.rejects(() => prepareLiquidModel({ modelRoot: f.root, catalog: [spec], fetchImpl: hangingFetch, timeoutMs: 20 }), /timed out and was cancelled/);
  assert.equal(calls, 1);
});
