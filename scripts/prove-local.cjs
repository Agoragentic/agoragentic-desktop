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
  if (!installed || !locked || installed !== locked)
    throw Error(`Golden Loop version mismatch. Desktop resolved ${installed || "unknown"} and the lockfile requires ${locked || "a missing entry"}. Restore the locked dependencies before running the proof.`);
  return installed;
}

function resolvedGoldenLoop() {
  const name = "agoragentic-premortem-golden-loop";
  const entry = require.resolve(name + "/src/core.mjs", { paths: [path.dirname(require.resolve("../src/premortem.cjs"))] });
  const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(entry), "../package.json"), "utf8"));
  assert.equal(manifest.name, name);
  return checkGoldenLoopVersion(manifest.version, require("../package-lock.json").packages["node_modules/" + name]?.version);
}

async function runProof() {
  const goldenLoopVersion = resolvedGoldenLoop();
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
module.exports = { runProof, checkGoldenLoopVersion };
