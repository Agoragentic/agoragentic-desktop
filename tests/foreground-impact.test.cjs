"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { compare } = require("../scripts/compare-foreground-impact.cjs");

const metrics = (frame = 10) => ({
  frameDurationsMs: [frame, frame, frame, frame, frame],
  ramMb: [100, 101, 100, 102, 100],
  gpuMb: null,
  queueMs: [1, 1, 2, 1, 1],
  recoveryMs: [4, 4, 5, 4, 4],
});
const samples = () => ["baseline", "idle", "text", "vision", "pinned"].flatMap(scenario => [
  { scenario, avatars: false, ...metrics(10) },
  { scenario, avatars: true, ...metrics(10.4) },
]);

test("synthetic evidence never qualifies as hardware evidence", () => {
  const result = compare({ evidence: { kind: "synthetic", synthetic: true }, cloudReroutes: 0, samples: samples() });
  assert.equal(result.ok, false);
  assert.equal(result.hardwareQualified, false);
  assert.ok(result.flags.some(flag => flag.code === "synthetic_or_missing_hardware_evidence"));
});

test("complete declared capture is proposal-only and reports unsupported GPU", () => {
  const result = compare({
    evidence: { kind: "hardware", synthetic: false, source: "installed-packaged-runtime", captureId: "capture-test" },
    cloudReroutes: 0,
    samples: samples(),
  });
  assert.equal(result.ok, false);
  assert.equal(result.hardwareQualified, false);
  assert.equal(result.proposal.decision, "proposal_only");
  assert.ok(result.flags.some(flag => flag.code === "unsupported_metric" && flag.metric === "gpuMb"));
  assert.equal(result.comparisons.baseline.withinFivePercentProposal, true);
});

test("missing pair, short samples and cloud reroute are explicit failures", () => {
  const bad = samples().filter(sample => !(sample.scenario === "vision" && sample.avatars === true));
  bad[0].frameDurationsMs = [1];
  const result = compare({
    evidence: { kind: "hardware", synthetic: false, source: "installed-packaged-runtime", captureId: "capture-test" },
    cloudReroutes: 1,
    samples: bad,
  });
  assert.equal(result.ok, false);
  assert.ok(result.flags.some(flag => flag.code === "missing_avatar_pair" && flag.scenario === "vision"));
  assert.ok(result.flags.some(flag => flag.code === "invalid_or_incomplete_metric"));
  assert.ok(result.flags.some(flag => flag.code === "cloud_reroute_detected"));
});

function recorded() {
  return {
    evidence: { kind: "hardware", synthetic: false, source: "installed-packaged-runtime", captureId: "trial" },
    cloudReroutes: 0,
    samples: samples().map(row => ({ ...row, gpuMb: [10, 10, 15, 10, 12] })),
  };
}

test("a shared slowdown cannot hide behind a small difference between avatar modes", () => {
  const input = recorded();
  for (const row of input.samples) {
    if (row.scenario === "pinned") row.frameDurationsMs.fill(20);
  }
  const report = compare(input);
  assert.equal(report.evidence.accepted, true);
  const pinned = report.comparisons.pinned;
  assert.equal(pinned.metrics.frameDurationsMs.deltaPercent, 0);
  assert.equal(pinned.frameVsBaseline.withoutAvatarsPercent, 100);
  assert.ok(pinned.frameVsBaseline.withAvatarsPercent > 90);
  assert.equal(pinned.withinFivePercentProposal, false);
  assert.equal(report.hardwareQualified, false);
  assert.equal(report.ok, false);
});

test("the threshold uses unrounded p95 and excludes missing evidence", () => {
  const input = recorded();
  assert.equal(compare(input).ok, true);
  input.samples[2].frameDurationsMs.fill(10.5);
  assert.equal(compare(input).comparisons.idle.withinFivePercentProposal, true);
  input.samples[2].frameDurationsMs.fill(10.5001);
  assert.equal(compare(input).comparisons.idle.withinFivePercentProposal, false);
  for (const breakIt of [
    v => { delete v.samples[2].recoveryMs; },
    v => { delete v.evidence.synthetic; },
    v => { v.samples.push(v.samples[0]); },
    v => { v.samples = {}; },
    v => { v.samples[0].avatars = undefined; },
    v => { v.samples[1].ramMb[0] = Infinity; },
  ]) {
    const invalid = recorded();
    breakIt(invalid);
    assert.equal(compare(invalid).evidence.accepted, false);
  }
});

test("CLI emits machine-readable failure evidence for a generated fixture", () => {
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "foreground-impact-"));
  try {
    const input = path.join(root, "synthetic.json");
    fs.writeFileSync(input, JSON.stringify({
      evidence: { kind: "synthetic", synthetic: true },
      cloudReroutes: 0,
      samples: samples(),
    }));
    const run = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "compare-foreground-impact.cjs"), input], { encoding: "utf8" });
    assert.equal(run.status, 2, run.stderr);
    const output = JSON.parse(run.stdout);
    assert.equal(output.ok, false);
    assert.equal(output.hardwareQualified, false);
    assert.ok(output.flags.some(flag => flag.code === "synthetic_or_missing_hardware_evidence"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
