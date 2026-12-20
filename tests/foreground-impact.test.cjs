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

function runsFor(row, index, platform) {
  if (["baseline", "idle"].includes(row.scenario)) return [];
  const model = row.scenario === "vision" ? "vision-2b" : "text-2b";
  const trialId = platform + "-" + index;
  return row.queueMs.map((queueMs, i) => {
    const runId = trialId + "-job-" + i;
    return {
      trialId, runId, queueMs, recoveryMs: row.recoveryMs[i],
      synthetic: false, cloudReroutes: 0,
      inputKind: row.scenario === "vision" ? "image" : "text",
      pinned: row.scenario === "pinned",
      receipt: {
        runId, result: "unverified", model,
        localExecution: { requested: model, model, backend: "cpu", gameMode: true, fallback: "cpu" },
      },
    };
  });
}

function recorded(platform = "win32") {
  // These fabricated declarations exercise the parser only. No hardware was measured.
  const context = {
    captureId: platform + "-run1", platform, arch: platform === "win32" ? "x64" : "arm64",
    appVersion: "0.19.32", sourceCommit: "c".repeat(40), packageSha256: (platform === "win32" ? "1" : "2").repeat(64),
    machineId: platform + "-host1", workloadId: "scene1",
    units: { frameDurationsMs:"ms", ramMb:"MiB", gpuMb:"MiB", cpuPercent:"percent-of-machine", queueMs:"ms", recoveryMs:"ms" },
  };
  return {
    evidence: { kind: "hardware", synthetic: false, source: "installed-packaged-runtime", ...context },
    cloudReroutes: 0,
    samples: samples().map((row, index) => ({
      ...structuredClone(context), ...row, synthetic:false, runs:runsFor(row,index,platform), trialId:platform + "-" + index,
      execution: ["baseline", "idle"].includes(row.scenario) ? "none" : "local",
      cloudReroutes: 0, cpuPercent: [0, 1, 2, 3, 4], gpuMb: [10, 10, 15, 10, 12],
    })),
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

test("CPU is measured in percent of the machine, including zero, and reported per pair", () => {
  const input = recorded();
  input.samples[5].cpuPercent = [0, 4, 8, 3, 4];
  const report = compare(input);
  assert.equal(report.ok, true);
  assert.deepEqual(report.comparisons.text.metrics.cpuPercent, {
    withoutAvatars:{ p95:4, samples:5 }, withAvatars:{ p95:8, samples:5 }, deltaPercent:100,
  });
  for (const bad of [null, undefined, [0,1], [0,1,2,3,101], [0,1,2,3,-1], [0,1,2,3,"5"], Array(5)]) {
    input.samples[5].cpuPercent = bad;
    const invalid = compare(input);
    assert.equal(invalid.ok, false);
    assert(invalid.flags.some(flag => flag.metric === "cpuPercent" && flag.sample === "text:with"));
  }
});

test("a legacy capture stays readable but cannot qualify a missing machine or build", () => {
  const input = recorded();
  input.evidence = { kind:"hardware", synthetic:false, source:"installed-packaged-runtime", captureId:"old" };
  const report = compare(input);
  assert.equal(report.evidence.accepted, false);
  assert.equal(report.comparisons.vision.metrics.ramMb.withoutAvatars.p95, 102);
  assert(report.flags.some(flag => flag.code === "invalid_capture_context"));
});

test("no pair may silently mix machines, builds, workloads, captures or metric units", () => {
  for (const [field, value] of Object.entries({
    machineId:"another", arch:"arm64", platform:"darwin", workloadId:"other-scene", sourceCommit:"f".repeat(40),
    appVersion:"0.19.33", packageSha256:"f".repeat(64), captureId:"another-run",
  })) {
    const input = recorded();
    input.samples[1][field] = value;
    const result = compare(input);
    assert.equal(result.ok, false, field);
    assert(result.flags.some(f => f.code === "sample_context_mismatch" && f.field === field && f.sample === "baseline:with"), field);
  }
  for (const patch of [
    input => { input.evidence.units.gpuMb = "MB"; },
    input => { input.samples[0].units.cpuPercent = "per-core"; },
    input => { delete input.samples[2].units; },
    input => { input.samples[5].trialId = input.samples[6].trialId; },
    input => { input.samples[0].trialId = " "; },
    input => { for(const c of [input.evidence,...input.samples]) c.packageSha256 = "bad"; },
    input => { for(const c of [input.evidence,...input.samples]) c.machineId = ""; },
    input => { for(const c of [input.evidence,...input.samples]) c.platform = "darwin"; },
  ]) {
    const input = recorded();
    patch(input);
    assert.equal(compare(input).ok, false);
  }
});

test("a zero total cannot override rerouted, missing, or unexecuted local work", () => {
  for (const patch of [
    row => { row.cloudReroutes = 1; },
    row => { delete row.cloudReroutes; },
    row => { row.cloudReroutes = "0"; },
    row => { row.execution = "hosted"; },
    row => { row.execution = "none"; },
    row => { delete row.execution; },
  ]) {
    const input = recorded();
    patch(input.samples[8]);
    const report = compare(input);
    assert.equal(report.evidence.accepted, false);
    assert(report.flags.some(flag => flag.sample === "pinned:without"));
  }
  const input = recorded();
  input.samples[0].execution = "local";
  assert.equal(compare(input).ok, false);
});

test("a taskless baseline needs no invented queue or recovery time", () => {
  const input = recorded();
  for (const row of input.samples.slice(0,4)) {
    row.queueMs = null;
    row.recoveryMs = null;
  }
  const report = compare(input);
  assert.equal(report.ok, true);
  assert.equal(report.comparisons.idle.metrics.queueMs.withAvatars, null);
  assert.equal(report.comparisons.idle.metrics.queueMs.deltaPercent, null);
  for(const field of ["queueMs","recoveryMs","gpuMb"]) {
    const bad = structuredClone(input);
    bad.samples[4][field] = null;
    assert.equal(compare(bad).ok, false);
  }
});

function pairCli(t) {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "foreground-pair-"));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  return (first, second) => {
    const args = [first, second].map((input,i) => {
      const name = path.join(dir,i+".json");
      fs.writeFileSync(name,JSON.stringify(input));
      return name;
    });
    const result = spawnSync(process.execPath, [path.join(__dirname,"..","scripts","compare-foreground-impact.cjs"),"--pair",...args], {encoding:"utf8"});
    assert.notEqual(result.status,1,result.stderr);
    return {code:result.status, report:JSON.parse(result.stdout)};
  };
}

test("paired CLI retains separate Windows and Apple Silicon comparisons and fails either regression", t => {
  const run = pairCli(t);
  const windows=recorded(), mac=recorded("darwin");
  const good=run(windows,mac);
  assert.equal(good.code,0);
  assert.equal(good.report.hardwareQualified,false);
  assert.equal(good.report.windows.evidence.accepted,true);
  assert.equal(good.report.appleSilicon.evidence.accepted,true);
  assert.equal(good.report.proposal.decision,"proposal_only");
  mac.samples[6].frameDurationsMs.fill(10.5001);
  const failed=run(windows,mac);
  assert.equal(failed.code,2);
  assert.equal(failed.report.windows.ok,true);
  assert.equal(failed.report.appleSilicon.comparisons.vision.withinFivePercentProposal,false);
  assert.equal(failed.report.ok,false);
});

test("a second Windows file, a mismatched release, repeated trial or synthetic data cannot satisfy the pair", t => {
  const run=pairCli(t), windows=recorded();
  assert.equal(run(windows,recorded()).code,2);
  for (const [key,val] of [["appVersion","1.2.3"],["sourceCommit","b".repeat(40)],["packageSha256",windows.evidence.packageSha256],["captureId",windows.evidence.captureId]]) {
    const mac=recorded("darwin");
    for (const c of [mac.evidence,...mac.samples]) c[key]=val;
    assert.equal(compare(mac).ok,true);
    assert.equal(run(windows,mac).code,2,key);
  }
  const reused=recorded("darwin");
  reused.samples[4].trialId=windows.samples[2].trialId;
  assert.equal(run(windows,reused).code,2);
  const mock=recorded("darwin");
  mock.evidence.synthetic=true;
  const report=run(windows,mock);
  assert.equal(report.code,2);
  assert.equal(report.report.hardwareQualified,false);
});

test("a different scene cannot stand in for the matching platform workload", () => {
  const win = recorded(), mac = recorded("darwin");
  for (const row of [mac.evidence, ...mac.samples]) row.workloadId = "quiet-menu";
  const { comparePlatforms } = require("../scripts/compare-foreground-impact.cjs");
  const result = comparePlatforms(win, mac);
  assert.equal(result.ok,false);
  assert(result.flags.some(f => f.code === "workload_mismatch"));
});

test("an explicitly synthetic trial cannot pass under a hardware header", () => {
  const input = recorded();
  input.samples[1].synthetic = true;
  assert.equal(compare(input).ok, false);
});

test("every trial must explicitly distinguish a measurement from a simulation", () => {
  const input = recorded();
  delete input.samples[0].synthetic;
  const result = compare(input);
  assert.equal(result.ok, false);
  assert(result.flags.some(f => f.code === "missing_sample_authenticity" && f.sample === "baseline:without"));
});

function rejected(index, code, patch) {
  const input = recorded();
  const row = input.samples[index];
  patch(row, row.runs[0], input);
  const result = compare(input);
  assert.equal(result.ok, false, code);
  assert.equal(result.evidence.accepted, false, code);
  assert(result.flags.some(flag => flag.code === code), JSON.stringify(result.flags));
  assert.equal(result.comparisons.text.metrics.ramMb.withAvatars.p95, 102);
}

test("a local label is no substitute for completed, measured tasks", () => {
  rejected(4, "missing_tasks", row => { delete row.runs; });
  rejected(4, "missing_tasks", row => { row.runs = []; });
  rejected(0, "unexpected_tasks", (row, _, input) => { row.runs = input.samples[4].runs; });
  rejected(4, "task_count_mismatch", row => { row.runs.pop(); });
  rejected(4, "task_time_mismatch", (_, job) => { job.queueMs += 1; });
  rejected(4, "task_time_mismatch", (_, job) => { delete job.recoveryMs; });
  rejected(4, "task_identity_mismatch", (_, job) => { job.receipt.runId = "other"; });
  rejected(4, "task_identity_mismatch", (_, job) => { job.trialId = "other"; });
  rejected(4, "task_identity_mismatch", (_, job) => { delete job.receipt; });
  rejected(4, "task_identity_mismatch", row => { row.runs[0] = null; });
  rejected(4, "duplicate_task", (row, job) => { job.runId = job.receipt.runId = row.runs[1].runId; });
  rejected(5, "duplicate_task", (_, job, input) => { job.runId = job.receipt.runId = input.samples[4].runs[2].runId; });
  rejected(4, "invalid_task_declaration", (_, job) => { job.synthetic = true; });
  rejected(4, "invalid_task_declaration", (_, job) => { delete job.synthetic; });
  rejected(4, "invalid_task_declaration", (_, job) => { job.receipt.synthetic = true; });
  rejected(6, "task_routing_unknown_or_cloud", (_, job) => { job.cloudReroutes = 1; });
  rejected(6, "task_routing_unknown_or_cloud", (_, job) => { delete job.cloudReroutes; });
  rejected(6, "task_routing_unknown_or_cloud", (_, job) => { job.receipt.cloudReroutes = 1; });
  for (const result of ["running", "waiting-memory", "waiting-approval", "unconfirmed", "failed", "cancelled", undefined]) {
    rejected(6, "incomplete_task", (_, job) => { job.receipt.result = result; });
  }
  for (const key of ["resourceWait", "error", "stopRequested"]) {
    rejected(6, "incomplete_task", (_, job) => { job.receipt[key] = true; });
  }
});

test("pinned and vision trials cannot silently substitute another workload", () => {
  rejected(8, "task_workload_mismatch", (_, job) => { job.pinned = false; });
  rejected(6, "task_workload_mismatch", (_, job) => { job.inputKind = "text"; });
  rejected(4, "task_workload_mismatch", (_, job) => { job.inputKind = "image"; });
  rejected(4, "missing_local_execution", (_, job) => { delete job.receipt.localExecution; });
  for (const patch of [{ model:"other" },{ requested:"other" },{ backend:"remote" },{ backend:"metal" },
    { backend:"vulkan", fallback:"cpu" },{ gameMode:0 },{ fallback:"silent" }]) {
    rejected(4, "invalid_task_route", (_, job) => Object.assign(job.receipt.localExecution, patch));
  }
  const smaller = job => {
    job.receipt.model = job.receipt.localExecution.model = "agoragentic-starter";
    job.receipt.localExecution.fallback = "starter";
  };
  for (const index of [6, 8]) rejected(index, "invalid_task_route", (_, job) => smaller(job));
  rejected(6, "invalid_task_route", (_, job) => {
    const route = job.receipt.localExecution;
    route.requested = route.model = job.receipt.model = "agoragentic-starter";
  });
  rejected(8, "task_model_mismatch", (_, job) => {
    job.receipt.model = job.receipt.localExecution.requested = job.receipt.localExecution.model = "another";
  });
  const input = recorded();
  const jobs = input.samples[5].runs;
  smaller(jobs[0]);
  Object.assign(jobs[1].receipt.localExecution, { fallback:null, backend:"vulkan", gameMode:false });
  jobs[2].receipt.result = "responded";
  jobs[3].receipt.result = "verified";
  const result = compare(input);
  assert.equal(result.ok, true);
  assert.equal(result.hardwareQualified, false);
  assert.deepEqual(result.comparisons.text.tasks.withAvatars, {
    checked:5, gameModeOn:4, cpu:4, vulkan:1, metal:0, starterFallbacks:1, cpuFallbacks:3,
  });
  assert.equal(result.comparisons.idle.tasks.withAvatars, null);
  assert.equal(JSON.stringify(result).includes("text-2b"), false);
});

test("paired command rejects reused work and a changed pinned model across platforms", t => {
  const run = pairCli(t);
  const win = recorded(), mac = recorded("darwin");
  const macJob = mac.samples[4].runs[0];
  macJob.runId = macJob.receipt.runId = win.samples[4].runs[0].runId;
  assert.equal(compare(mac).ok, true);
  const reused = run(win,mac);
  assert.equal(reused.code,2);
  assert(reused.report.flags.some(f => f.code === "reused_platform_task"));
  const changed = recorded("darwin");
  for (const row of changed.samples.filter(r => r.scenario === "pinned")) {
    for (const {receipt} of row.runs) receipt.model = receipt.localExecution.model = receipt.localExecution.requested = "another";
  }
  assert.equal(compare(changed).ok, true);
  const mismatch = run(win,changed);
  assert.equal(mismatch.code,2);
  assert(mismatch.report.flags.some(f => f.code === "platform_model_mismatch"));
  const missing = recorded("darwin");
  delete missing.samples[6].runs;
  const absent = run(win,missing);
  assert.equal(absent.code,2);
  assert.equal(absent.report.windows.ok,true);
  assert.equal(absent.report.appleSilicon.evidence.accepted,false);
});

test("the reduced task record contains no account, answer, path or model configuration", () => {
  const { captureTask } = require("../scripts/compare-foreground-impact.cjs");
  const job = recorded().samples[4].runs[0];
  const { receipt, ...observation } = job;
  const run = { ...receipt, content:"private", conversationId:"private", localExecution:{...receipt.localExecution, path:"private"} };
  const projected = captureTask({ ...observation, prompt:"private" }, run);
  assert.deepEqual(projected, job);
  run.localExecution.model = "changed";
  assert.equal(projected.receipt.localExecution.model, "text-2b");
  for (const bad of [{runId:"other"}, {result:"waiting-memory"}, {error:"private"}, {cloudReroutes:1}, {synthetic:true}, {localExecution:null}]) {
    assert.throws(() => captureTask(observation, {...receipt,...bad}));
  }
  assert.throws(() => captureTask({...observation, runId:"other"},receipt));
  assert.throws(() => captureTask({...observation, queueMs:-1},receipt));
});

test("an otherwise consistent trial with one job explains the five-job minimum", () => {
  rejected(4, "insufficient_completed_tasks", row => {
    for (const k of ["queueMs","recoveryMs","runs"]) row[k].length = 1;
  });
});

test("route counts keep Metal distinct from CPU on an Apple Silicon declaration", () => {
  const mac = recorded("darwin");
  const route = mac.samples[6].runs[0].receipt.localExecution;
  Object.assign(route, {backend:"metal", gameMode:false, fallback:null});
  const first = compare(mac);
  assert.equal(first.ok,true);
  const result = first.comparisons.vision.tasks.withoutAvatars;
  assert.equal(result.metal, 1);
  assert.equal(result.cpu, 4);
  assert.equal(result.gameModeOn, 4);
  route.backend = "vulkan";
  assert.equal(compare(mac).ok, false);
});

test("copied receipts retain independent execution IDs and cannot override a reroute", () => {
  const { captureTask } = require("../scripts/compare-foreground-impact.cjs");
  const input = recorded();
  const row = input.samples[8];
  const {receipt, ...timing} = row.runs[2];
  const observed = captureTask(timing, receipt);
  row.runs[2] = observed;
  assert.equal(compare(input).ok,true);
  assert.throws(() => captureTask({...timing, cloudReroutes:1}, receipt), /task_routing_unknown_or_cloud/);
  assert.throws(() => captureTask(timing, {...receipt, result:"unconfirmed"}), /incomplete_task/);
  observed.receipt.runId = "different-run";
  assert.equal(compare(input).ok,false);
});
