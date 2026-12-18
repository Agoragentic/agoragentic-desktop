"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CATALOG } = require("./model-library.cjs");
const { inspectHardware, recommendationDetails } = require("./hardware.cjs");

// On macOS raw free pages omit reclaimable cache. Use the same bounded
// vm_stat/Metal assessment as Model setup on the first launch only.
async function initializeBundledStarter(store, resources, {
  platform = process.platform, inspect = inspectHardware, ...options
} = {}) {
  if (store.freshWorkspace && platform === "darwin") {
    try { options.hardware = await inspect(); }
    catch { /* keep the conservative free-memory estimate */ }
  }
  return registerBundledStarter(store, resources, options);
}

// The package carries a read-only library entry. Recompute absolute paths
// after a move or restore. The library verifies both digests before loading.
function registerBundledStarter(store, resources, {
  catalog = CATALOG, freeBytes = os.freemem(), hardware,
} = {}) {
  const spec = catalog.find(item => item.preferredStarter && item.projector);
  if (!spec) return false;
  const directory = path.join(resources, "liquid");
  const model = path.join(directory, spec.file);
  const projector = path.join(directory, spec.projector.file);
  const matches = (file, bytes) => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    return stat?.isFile() && stat.size === bytes;
  };
  if (!matches(model, spec.bytes) || !matches(projector, spec.projector.bytes)) return false;
  const prior = store.getState(s => s.modelLibrary?.models?.[spec.id]);
  // A separately installed copy belongs to the user, including its drive
  // preference, test receipt and routing. Never take over that entry.
  if (prior && !prior.bundled) return false;
  const samePair = prior?.sha256 === spec.sha256 && prior?.projector?.sha256 === spec.projector.sha256;
  if (samePair && prior.path === model && prior.projectorPath === projector &&
      prior.revision === spec.revision && prior.label === spec.label) return true;

  // Other platforms avoid GPU discovery on startup. Every turn still
  // goes through live admission.
  const fits = recommendationDetails(
    hardware ?? { backend: "cpu", availableRamMiB: freeBytes / 1048576 },
    [{ ...spec, installed: true }], 0, { preferStarter: true },
  ).model;
  store.updateState(s => {
    s.modelLibrary ??= {};
    const library = s.modelLibrary;
    library.models ??= {};
    library.models[spec.id] = {
      ...spec, bundled: true, path: model, projectorPath: projector,
      ...(samePair && prior.testReceipt ? { testReceipt: prior.testReceipt } : {}),
    };
    if (store.freshWorkspace && fits && s.settings.provider === "starter" &&
        !s.settings.model && !library.selected && !s.setupComplete) {
      s.settings.provider = "library";
      library.selected = s.settings.model = spec.id;
    }
  });
  return true;
}

module.exports = { initializeBundledStarter, registerBundledStarter };
