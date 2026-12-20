"use strict";
// Exercise the same two local entry points as Desktop with disposable inputs.
// The only persistent output is an explicitly requested, create-only receipt.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createPremortem } = require("../src/premortem.cjs");
const { createEcosystem } = require("../src/ecosystem.cjs");
const fixture = require("../tests/fixtures/local-premortem.json");

function checkGoldenLoopVersion(installed, locked) {
  if (typeof installed !== "string" || !installed || installed !== installed.trim() || installed !== locked)
    throw Error(`Golden Loop version mismatch. Desktop resolved ${installed || "unknown"} and the lockfile requires ${locked || "a missing entry"}. Restore the locked dependencies before running the proof.`);
  return installed;
}

function verifyGoldenLoopRecords(name, version, declaration, lock, inventory) {
  const location = "node_modules/" + name;
  const entry = lock[location];
  const direct = inventory.directDependencies.filter(dep => dep.name === name);
  const production = inventory.productionPackages.filter(dep => dep.location === location);
  if (declaration !== version || lock[""]?.dependencies?.[name] !== declaration ||
      entry?.version !== version || !entry.integrity || direct.length !== 1 ||
      production.length !== 1 || direct[0].requested !== declaration ||
      [direct[0], production[0]].some(dep => dep.name !== name ||
        dep.version !== version || dep.integrity !== entry.integrity))
    throw Error("Golden Loop dependency records disagree. Check the package manifest, lockfile and component inventory.");
}

function resolvedGoldenLoop() {
  const name = "agoragentic-premortem-golden-loop";
  const entry = require.resolve(name + "/src/core.mjs", { paths: [path.dirname(require.resolve("../src/premortem.cjs"))] });
  const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(entry), "../package.json"), "utf8"));
  assert.equal(manifest.name, name);
  const lock = require("../package-lock.json").packages;
  const entryLock = lock["node_modules/" + name];
  const version = checkGoldenLoopVersion(manifest.version, entryLock?.version);
  const declaration = require("../package.json").dependencies[name];
  verifyGoldenLoopRecords(name, version, declaration, lock, require("../src/component-manifest.json"));
  // A local preview may have the released version string. Identify the actual
  // module without recording a filesystem path or claiming registry provenance.
  return { version, coreSha256: createHash("sha256").update(fs.readFileSync(entry)).digest("hex") };
}

// Test the folder path as well as the plan path. A matching version string
// alone does not establish which scoring behavior is present.
async function checkReferenceScoring(root) {
  const plain = "# Workshop\n\nThe studio has twelve seats.";
  async function assess(sample, body) {
    const dir = path.join(root, sample);
    fs.mkdirSync(dir);
    const readme = path.join(dir, "README.md");
    fs.writeFileSync(readme, body, { flag: "wx" });
    const state = {};
    const audit = createEcosystem({
      getState: () => structuredClone(state),
      updateState: fn => fn(state),
      pickFolder: async () => dir,
    });
    const { score, status, stages, risks, fixes } = await audit("runReleaseAudit");
    assert.ok(Number.isFinite(score), "Golden Loop did not return a folder score.");
    assert.deepEqual(fs.readdirSync(dir), ["README.md"]);
    assert.equal(fs.readFileSync(readme, "utf8"), body);
    return { score, status, stages, risks, fixes };
  }

  const base = await assess("plain", plain);
  const cited = await assess("reference", plain + "\n\nhttps://agoragentic.com/");
  const changed = await assess("requirement", plain + "\nRequire paid wallet approval before booking.");
  assert.deepEqual(cited, base, "Golden Loop changed the folder assessment for a reference alone.");
  assert.notEqual(changed.score, base.score, "Golden Loop missed a substantive payment requirement.");
  return { plain: base.score, reference: cited.score, requirement: changed.score };
}

async function runProof() {
  const { version: goldenLoopVersion, coreSha256: goldenLoopCoreSha256 } = resolvedGoldenLoop();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-proof-"));
  try {
    const { review, ...input } = fixture;
    const assistant = createPremortem({ dataDir: root });
    const incomplete = await assistant.plan({ plan: input.plan });
    assert.equal(incomplete.status, "needs_context");
    const plan = await assistant.plan(input);
    assert.equal(plan.status, "complete");
    assert.ok(plan.lenses.some(({ category }) => category === review.lens));
    assert.match(plan.frame, /6 months/);

    const referenceScoring = await checkReferenceScoring(root);
    const project = path.join(root, "sample");
    fs.mkdirSync(project);
    const state = {};
    const check = createEcosystem({
      getState: () => structuredClone(state),
      updateState: fn => fn(state),
      pickFolder: async () => project,
    });
    const initial = await check("runReleaseAudit");
    assert.notEqual(initial.status, "ready");
    assert.deepEqual(fs.readdirSync(project), []);
    const files = {
      "package.json": JSON.stringify({ name: "offline-workshop", private: true, scripts: { test: "node --test" } }),
      "agent.json": JSON.stringify({ name: "Workshop", purpose: input.plan }),
      "README.md": "# Agoragentic Desktop workshop\nLocal configuration. No-spend preview. Inspect the local receipt and review readiness.",
      LICENSE: fs.readFileSync(path.join(__dirname, "../LICENSE"), "utf8"),
    };
    for (const [name, body] of Object.entries(files))
      fs.writeFileSync(path.join(project, name), body, { flag: "wx" });
    const result = await check("runReleaseAudit");
    assert.equal(result.status, "ready");
    assert.equal(result.score, 100);
    assert.equal(state.ecosystem.releaseAudits[0].id, result.id);
    assert.deepEqual(fs.readdirSync(project).sort(), Object.keys(files).sort());
    for (const [name, body] of Object.entries(files))
      assert.equal(fs.readFileSync(path.join(project, name), "utf8"), body);
    const stages = Object.fromEntries(result.stages.map(s => [s.id, s.status]));
    for (const id of ["install-contract", "configure-contract", "agent-discovery", "premortem-risk", "receipt-contract", "owner-spend-boundary"])
      assert.equal(stages[id], "pass", id);
    for (const id of ["public-no-spend-canaries", "target-runtime", "declared-tests"])
      assert.equal(stages[id], "skip", id);
    return {
      schema: "desktop.local-proof.v1",
      version: require("../package.json").version,
      goldenLoopVersion,
      goldenLoopCoreSha256,
      referenceScoring,
      fixture_sha256: createHash("sha256").update(JSON.stringify(fixture)).digest("hex"),
      plan: { status: plan.status, missingContext: incomplete.status, lenses: plan.lenses.map(l => l.category) },
      exampleReview: review,
      sampleFolder: { before: initial.status, after: result.status, unchanged: true, stages },
      scope: "Synthetic local plan and folder only. No model, live service, wallet or installer test.",
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--out" || !args[1]))
    throw new Error("Usage: node scripts/prove-local.cjs [--out NEW_FILE]");
  runProof().then((result) => {
    const json = JSON.stringify(result, null, 2) + "\n";
    if (args.length) fs.writeFileSync(args[1], json, { flag: "wx", mode: 0o600 });
    process.stdout.write(json);
  }).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
module.exports = { runProof, checkGoldenLoopVersion, verifyGoldenLoopRecords };
