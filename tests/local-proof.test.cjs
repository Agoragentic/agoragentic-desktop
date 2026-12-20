"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { runProof, checkGoldenLoopVersion } = require("../scripts/prove-local.cjs");

test("the local proof refuses a stale or unresolved Golden Loop dependency", () => {
  assert.throws(() => checkGoldenLoopVersion("0.1.7", "0.1.8"), /resolved 0.1.7.*requires 0.1.8/);
  assert.throws(() => checkGoldenLoopVersion(undefined, undefined), /version mismatch/);
  assert.equal(checkGoldenLoopVersion("0.1.8", "0.1.8"), "0.1.8");
});

test("the discovery contract points to the shipped Desktop code and documented workflows", () => {
  const descriptor = require("../agent.json");
  const pkg = require("../package.json");
  assert.equal(descriptor.name, pkg.name);
  assert.equal(descriptor.entrypoint, pkg.main);
  assert.equal(descriptor.license, pkg.license);
  assert.equal(descriptor.local_proof.network, false);
  assert.equal(descriptor.local_proof.paid_execution, false);
  assert.equal(descriptor.local_proof.credentials_required, false);
  assert.equal(descriptor.local_proof.command, "npm run proof:local");
  assert.deepEqual(descriptor.workflows.map(x => x.id), ["plan.premortem", "runReleaseAudit"]);
  for (const file of [descriptor.entrypoint, descriptor.local_proof.fixture, ...Object.values(descriptor.documentation)]) {
    assert.ok(fs.statSync(path.join(__dirname, "..", file)).isFile(), file);
  }
});

test("the local proof exercises both Desktop tools without a fetch or a real account", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw Error("unexpected request"); });
  const receipt = await runProof();
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(receipt.version, require("../package.json").version);
  assert.equal(receipt.goldenLoopVersion, require("../package-lock.json").packages["node_modules/agoragentic-premortem-golden-loop"].version);
  assert.equal(receipt.schema, "desktop.local-proof.v1");
  assert.equal(receipt.plan.missingContext, "needs_context");
  assert.equal(receipt.plan.status, "complete");
  assert.ok(receipt.plan.lenses.includes(receipt.exampleReview.lens));
  assert.ok(receipt.exampleReview.change.length > 20);
  assert.equal(receipt.sampleFolder.before, "needs_fixes");
  assert.equal(receipt.sampleFolder.after, "ready");
  assert.equal(receipt.sampleFolder.stages["declared-tests"], "skip");
  assert.ok(!JSON.stringify(receipt).includes(JSON.stringify(os.tmpdir()).slice(1, -1)));
});

test("a rerun cannot overwrite an existing receipt", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "proof-output-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, "local proof.json");
  const run = () => spawnSync(process.execPath, [require.resolve("../scripts/prove-local.cjs"), "--out", out], {
    cwd: dir, encoding: "utf8", timeout: 60000,
  });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.readFileSync(out, "utf8"), first.stdout);
  assert.equal(JSON.parse(first.stdout).schema, "desktop.local-proof.v1");
  const again = run();
  assert.equal(again.status, 1);
  assert.match(again.stderr, /EEXIST/);
  assert.equal(fs.readFileSync(out, "utf8"), first.stdout);
});

test("version agreement requires real version strings", () => {
  for (const bad of [true, 10, " ", "0.1.10 "]) {
    assert.throws(() => checkGoldenLoopVersion(bad, bad), /version mismatch/);
  }
});

test("the proof identifies the resolved core even for builds with an identical version", async () => {
  const entry = require.resolve("agoragentic-premortem-golden-loop/src/core.mjs", {
    paths: [path.dirname(require.resolve("../src/premortem.cjs"))],
  });
  const expected = require("node:crypto").createHash("sha256").update(fs.readFileSync(entry)).digest("hex");
  const receipt = await runProof();
  assert.equal(receipt.goldenLoopCoreSha256, expected);
  assert.equal(JSON.stringify(receipt).includes(JSON.stringify(entry).slice(1, -1)), false);
});

test("the proof distinguishes a reference from a new payment requirement", async () => {
  const { referenceScoring } = await runProof();
  assert.ok(Number.isFinite(referenceScoring.plain));
  assert.equal(referenceScoring.reference, referenceScoring.plain);
  assert.notEqual(referenceScoring.requirement, referenceScoring.plain);
});

test("the proof rejects dependency drift in either component list", () => {
  const { verifyGoldenLoopRecords } = require("../scripts/prove-local.cjs");
  const name = "agoragentic-premortem-golden-loop";
  const lock = require("../package-lock.json").packages;
  const declared = require("../package.json").dependencies[name];
  const original = require("../src/component-manifest.json");
  const check = inventory => verifyGoldenLoopRecords(name, declared, declared, lock, inventory);
  check(original);
  for (const list of ["directDependencies", "productionPackages"]) {
    for (const field of ["version", "integrity", "name", "duplicate", "absent"]) {
      const inventory = structuredClone(original);
      const row = inventory[list].find(item => item.name === name);
      if (field === "duplicate") inventory[list].push({ ...row });
      else if (field === "absent") inventory[list].splice(inventory[list].indexOf(row), 1);
      else row[field] = "changed";
      assert.throws(() => check(inventory), /dependency records disagree/);
    }
  }
});
