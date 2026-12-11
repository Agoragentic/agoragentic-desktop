"use strict";

// Prepares the pinned Liquid Fusion pair for an opt-in native smoke run. The
// model library remains the only downloader/verifier: this helper never scans
// other drives and never accepts an unpinned file.
const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createModelLibrary, CATALOG } = require("../src/model-library.cjs");

const DEFAULT_MODEL_ID = "liquid-fusion-vl-2b-q4km";

function absoluteModelRoot(value = process.env.AG_LIQUID_MODEL_DIR) {
  if (typeof value !== "string" || !value.trim() || !path.isAbsolute(value))
    throw Error("Set AG_LIQUID_MODEL_DIR to an absolute model-library folder.");
  return path.resolve(value);
}

function preferredSpec(catalog, modelId = DEFAULT_MODEL_ID) {
  const spec = catalog.find((item) => item.id === modelId && item.preferredStarter === true) ||
    catalog.find((item) => item.id === modelId);
  if (!spec || !spec.projector || !spec.license || !spec.repo || !spec.revision)
    throw Error("The pinned Liquid Fusion model catalog entry is incomplete.");
  return spec;
}

function modelNotice(spec, result) {
  return {
    schema: "agoragentic-liquid-model-notice.v1",
    modelId: spec.id,
    model: spec.label,
    license: spec.license,
    source: `https://huggingface.co/${spec.repo}`,
    revision: spec.revision,
    files: [
      { file: spec.file, bytes: spec.bytes, sha256: spec.sha256 },
      { file: spec.projector.file, bytes: spec.projector.bytes, sha256: spec.projector.sha256 },
    ],
    verified: result.verified === true,
    reused: result.reused === true,
  };
}

async function prepareLiquidModel({ modelRoot = process.env.AG_LIQUID_MODEL_DIR, modelId = DEFAULT_MODEL_ID,
  catalog = CATALOG, fetchImpl = fetch, hardware, now, engine, timeoutMs = 10 * 60 * 1000 } = {}) {
  const root = absoluteModelRoot(modelRoot);
  const spec = preferredSpec(catalog, modelId);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15 * 60 * 1000)
    throw Error("Liquid model preparation timeout must be between 1ms and 15 minutes.");
  const state = { modelLibrary: { directory: root, models: {} } };
  const library = createModelLibrary({
    getState: () => state,
    updateState: (fn) => fn(state),
    defaultDirectory: root,
    catalog,
    fetchImpl,
    hardware: hardware || (async () => ({ backend: "cpu", ramMiB: 32768, availableRamMiB: 8192 })),
    now,
    engine: engine || { current: () => null },
  });
  const operationId = randomUUID();
  const download = library("download", { id: spec.id, operationId });
  let timer, timedOut = false;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(async () => {
      timedOut = true;
      try { await library("cancel", { operationId }); } catch { /* the download result remains authoritative */ }
      reject(Error("Liquid model preparation timed out and was cancelled."));
    }, timeoutMs);
  });
  let result;
  try {
    result = await Promise.race([download, timeout]);
  } catch (error) {
    if (timedOut) await download.catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (!result?.verified) throw Error("Liquid Fusion did not pass pinned verification.");
  const noticePath = path.join(path.dirname(result.path), "AGORAGENTIC-MODEL-NOTICE.json");
  await fsp.writeFile(noticePath, JSON.stringify(modelNotice(spec, result), null, 2) + "\n", "utf8");
  return { ...result, modelId: spec.id, modelPath: result.path, projectorPath: result.projectorPath,
    license: spec.license, noticePath, notice: modelNotice(spec, result), state };
}

async function main() {
  const result = await prepareLiquidModel();
  console.log(JSON.stringify({ id: result.modelId, verified: result.verified, reused: result.reused,
    modelPath: result.modelPath, projectorPath: result.projectorPath, license: result.license,
    noticePath: result.noticePath }, null, 2));
}

module.exports = { DEFAULT_MODEL_ID, absoluteModelRoot, preferredSpec, prepareLiquidModel, modelNotice };
if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
