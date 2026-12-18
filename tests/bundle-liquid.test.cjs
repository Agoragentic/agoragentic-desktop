"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { MODEL, PROJECTOR, bundleLiquid } = require("../scripts/bundle-liquid.cjs");

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ag-liquid-"));
  const source = path.join(root, "source");
  const destination = path.join(root, "destination");
  await fs.mkdir(source, { recursive: true });
  return { root, source, destination };
}

test("rejects missing absolute source and destination", async () => {
  await assert.rejects(() => bundleLiquid({ source: "relative", destination: path.resolve("out") }), /absolute path/);
  await assert.rejects(() => bundleLiquid({ source: path.resolve("missing"), destination: path.resolve("out") }), /missing or has unexpected size/);
});

test("pinned manifest constants remain immutable and require the prepared pair", async () => {
  assert.equal(MODEL.file, "Liquid-Fusion-VL-2B-Q4_K_M.gguf");
  assert.equal(PROJECTOR.file, "mmproj-Liquid-Fusion-VL-2B-F16.gguf");
  assert.equal(MODEL.bytes, 1099628224);
  assert.equal(PROJECTOR.bytes, 378996320);
  const f = await fixture();
  await assert.rejects(() => bundleLiquid({ source: f.source, destination: f.destination }), /unexpected size/);
  await fs.rm(f.root, { recursive: true, force: true });
});

test("copies a verified synthetic pair and notices without network access", async () => {
  const f = await fixture();
  const modelBytes = Buffer.from("synthetic-liquid-model");
  const projectorBytes = Buffer.from("synthetic-liquid-projector");
  const digest = bytes => require("node:crypto").createHash("sha256").update(bytes).digest("hex");
  const manifest = {
    model: { file: MODEL.file, bytes: modelBytes.length, sha256: digest(modelBytes) },
    projector: { file: PROJECTOR.file, bytes: projectorBytes.length, sha256: digest(projectorBytes) },
  };
  await fs.writeFile(path.join(f.source, MODEL.file), modelBytes);
  await fs.writeFile(path.join(f.source, PROJECTOR.file), projectorBytes);
  await fs.writeFile(path.join(f.source, "LICENSE"), "LFM Open License v1.0\n");
  await fs.writeFile(path.join(f.source, "AGORAGENTIC-MODEL-NOTICE.json"), "{}\n");
  const result = await bundleLiquid({ source: f.source, destination: f.destination, manifest });
  assert.deepEqual(result.files, [MODEL.file, PROJECTOR.file, "licenses/LICENSE.Liquid-Fusion-VL-2B.txt", "AGORAGENTIC-MODEL-NOTICE.json"]);
  assert.deepEqual(await fs.readFile(path.join(f.destination, MODEL.file)), modelBytes);
  assert.deepEqual(await fs.readFile(path.join(f.destination, PROJECTOR.file)), projectorBytes);
  await fs.rm(f.root, { recursive: true, force: true });
});
