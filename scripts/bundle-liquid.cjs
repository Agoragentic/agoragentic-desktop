"use strict";

// Copy the already prepared Liquid Fusion model pair into a package staging
// directory. With no cache supplied, the CLI prepares one. Downloads remain the
// responsibility of prepare-liquid-smoke.cjs and the normal model library.
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const { CATALOG } = require("../src/model-library.cjs");
const { prepareLiquidModel, modelNotice } = require("./prepare-liquid-smoke.cjs");
const MODEL = CATALOG.find(x => x.preferredStarter && x.projector);
const PROJECTOR = MODEL.projector;
const LICENSE_FILE = "LICENSE.Liquid-Fusion-VL-2B.txt";
const SOURCE = "https://huggingface.co/" + MODEL.repo + "/tree/" + MODEL.revision;

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file, { highWaterMark: 2 * 1024 * 1024 });
    stream.on("error", reject);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function verify(file, expected, label) {
  const stat = await fsp.lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.size !== expected.bytes)
    throw Error(`${label} is missing or has unexpected size`);
  const digest = await sha256(file);
  if (digest !== expected.sha256) throw Error(`${label} failed SHA-256 verification`);
}

function absolute(value, label) {
  if (typeof value !== "string" || !value || !path.isAbsolute(value))
    throw Error(`${label} must be an absolute path`);
  return path.resolve(value);
}

async function bundleLiquid({ source = process.env.AG_LIQUID_MODEL_DIR, destination, manifest } = {}) {
  let sourceRoot = absolute(source, "Liquid model source");
  // Model-library preparation stores files either directly in the selected
  // directory or below its catalog folder. Accept both layouts, but never
  // search outside the explicitly selected root.
  if (!fs.existsSync(path.join(sourceRoot, MODEL.file))) {
    const nested = path.join(sourceRoot, "Liquid-Fusion-VL-2B");
    if (fs.existsSync(nested)) sourceRoot = nested;
  }
  const outRoot = absolute(destination, "Liquid package destination");
  const expectedModel = manifest?.model || MODEL;
  const expectedProjector = manifest?.projector || PROJECTOR;
  const model = path.join(sourceRoot, expectedModel.file);
  const projector = path.join(sourceRoot, expectedProjector.file);
  await verify(model, expectedModel, "Liquid Fusion model");
  await verify(projector, expectedProjector, "Liquid Fusion projector");
  const license = path.resolve(__dirname, "..", LICENSE_FILE);
  await fsp.mkdir(path.join(outRoot, "licenses"), { recursive: true });
  for (const artifact of [expectedModel, expectedProjector]) {
    const output = path.join(outRoot, artifact.file);
    await fsp.copyFile(path.join(sourceRoot, artifact.file), output);
    await verify(output, artifact, "Packaged " + artifact.file);
  }
  await fsp.copyFile(license, path.join(outRoot, "licenses", LICENSE_FILE));
  const notice = modelNotice({ ...MODEL, ...expectedModel, projector: expectedProjector }, { verified: true, reused: true });
  await fsp.writeFile(path.join(outRoot, "AGORAGENTIC-MODEL-NOTICE.json"), JSON.stringify(notice, null, 2) + "\n");
  return {
    source: sourceRoot,
    destination: outRoot,
    files: [MODEL.file, PROJECTOR.file, "licenses/" + LICENSE_FILE, "AGORAGENTIC-MODEL-NOTICE.json"],
    model: expectedModel,
    projector: expectedProjector,
    license: "lfm-1.0",
    sourceRevision: MODEL.revision,
    sourceUrl: SOURCE,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const value = name => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  let source = value("--source") || process.env.AG_LIQUID_MODEL_DIR;
  if (!source) {
    const cache = path.resolve(__dirname, "..", ".build-cache", "liquid-models");
    source = path.dirname((await prepareLiquidModel({ modelRoot: cache })).modelPath);
  }
  const result = await bundleLiquid({ source, destination: value("--destination") });
  process.stdout.write(JSON.stringify({ ...result, source: "[redacted local path]" }, null, 2) + "\n");
}

module.exports = { MODEL, PROJECTOR, bundleLiquid };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
