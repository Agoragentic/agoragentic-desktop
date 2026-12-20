#!/usr/bin/env node
"use strict";

const fs = require("node:fs");

const SCENARIOS = ["baseline", "idle", "text", "vision", "pinned"];
const MIN_SAMPLES = 5;
const UNITS = Object.freeze({
  frameDurationsMs: "ms", ramMb: "MiB", gpuMb: "MiB",
  cpuPercent: "percent-of-machine", queueMs: "ms", recoveryMs: "ms",
});
const METRICS = Object.keys(UNITS);
const CONTEXT = ["captureId", "platform", "arch", "machineId", "workloadId", "appVersion", "sourceCommit", "packageSha256"];
const PROPOSAL = Object.freeze({ thresholdPercent: 5, appliesTo: "foreground frame p95 only", decision: "proposal_only" });

const taskless = scenario => scenario === "baseline" || scenario === "idle";
const isLabel = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value);
const correctUnits = units => METRICS.every(metric => units?.[metric] === UNITS[metric]);

function validContext(evidence) {
  return CONTEXT.every(key => isLabel(evidence?.[key]))
    && ((evidence.platform === "win32" && ["x64", "arm64"].includes(evidence.arch))
      || (evidence.platform === "darwin" && evidence.arch === "arm64"))
    && /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(evidence.appVersion)
    && /^[a-f0-9]{40}$/.test(evidence.sourceCommit)
    && /^[a-f0-9]{64}$/.test(evidence.packageSha256)
    && correctUnits(evidence.units);
}

// Capture only the local execution fields. A response can be unverified for
// accuracy even though inference finished. A wait or an uncertain outcome cannot.
function receiptProblem(job) {
  const receipt = job?.receipt;
  if (!isLabel(job?.runId) || job.runId !== receipt?.runId) return "task_identity_mismatch";
  if (typeof job.synthetic !== "boolean" ||
      (receipt.synthetic !== undefined && receipt.synthetic !== job.synthetic)) return "invalid_task_declaration";
  if (job.cloudReroutes !== 0 || (receipt.cloudReroutes !== undefined && receipt.cloudReroutes !== 0)) {
    return "task_routing_unknown_or_cloud";
  }
  if (!["responded", "verified", "unverified"].includes(receipt.result) ||
      receipt.resourceWait || receipt.error || receipt.stopRequested) return "incomplete_task";
  const route = receipt.localExecution;
  if (!route) return "missing_local_execution";
  if (!isLabel(route.model) || route.model !== receipt.model || !isLabel(route.requested) ||
      !["cpu", "metal", "vulkan"].includes(route.backend) || typeof route.gameMode !== "boolean" ||
      ![null, "cpu", "starter"].includes(route.fallback)) return "invalid_task_route";
  if (route.fallback !== null && route.backend !== "cpu") return "invalid_task_route";
  if (route.fallback === "starter") {
    if (route.model !== "agoragentic-starter" || route.requested === route.model) return "invalid_task_route";
  } else if (route.requested !== route.model) return "invalid_task_route";
  if (route.model === "agoragentic-starter" && route.backend !== "cpu") return "invalid_task_route";
  if ((job.pinned && route.requested !== route.model) ||
      (job.inputKind === "image" && route.model === "agoragentic-starter")) return "invalid_task_route";
  if (!["image", "text"].includes(job.inputKind) || typeof job.pinned !== "boolean") return "task_workload_mismatch";
  if (![job.queueMs, job.recoveryMs].every(v => Number.isFinite(v) && v >= 0)) return "task_time_mismatch";
  return null;
}

function captureTask(observation, run) {
  const problem = receiptProblem({ ...observation, receipt: run });
  if (problem) throw new Error(problem);
  const { trialId, runId, synthetic, cloudReroutes, inputKind, pinned, queueMs, recoveryMs } = observation;
  if (!isLabel(trialId)) throw new Error("task_identity_mismatch");
  const { requested, model, backend, gameMode, fallback } = run.localExecution;
  return {
    trialId, runId, synthetic, cloudReroutes, inputKind, pinned, queueMs, recoveryMs,
    receipt: { runId, result: run.result, model, localExecution: { requested, model, backend, gameMode, fallback } },
  };
}

// Keep absolute times, paths, user content and individual identities out of the report.
function checkTasks(sample, label, ids, models, flags) {
  const fail = (code, index) => flags.push({ code, sample: label, index });
  const jobs = sample.runs;
  if (taskless(sample.scenario)) {
    if (jobs !== undefined && (!Array.isArray(jobs) || jobs.length)) fail("unexpected_tasks");
    return null;
  }
  if (!Array.isArray(jobs) || !jobs.length) {
    fail("missing_tasks");
    return null;
  }
  if (jobs.length !== sample.queueMs?.length || jobs.length !== sample.recoveryMs?.length) fail("task_count_mismatch");
  const totals = { checked: 0, gameModeOn: 0, cpu: 0, vulkan: 0, metal: 0, starterFallbacks: 0, cpuFallbacks: 0 };
  for (const [i, job] of jobs.entries()) {
    const issue = receiptProblem(job);
    if (issue) { fail(issue, i); continue; }
    if (job.synthetic !== false) { fail("invalid_task_declaration", i); continue; }
    if (job.trialId !== sample.trialId) { fail("task_identity_mismatch", i); continue; }
    if (ids.has(job.runId)) { fail("duplicate_task", i); continue; }
    ids.add(job.runId);
    if (job.queueMs !== sample.queueMs?.[i] || job.recoveryMs !== sample.recoveryMs?.[i]) {
      fail("task_time_mismatch", i); continue;
    }
    const route = job.receipt.localExecution;
    if ((job.inputKind === "image") !== (sample.scenario === "vision") || job.pinned !== (sample.scenario === "pinned")) {
      fail("task_workload_mismatch", i); continue;
    }
    if (route.backend !== "cpu" && route.backend !== (sample.platform === "win32" ? "vulkan" : "metal")) {
      fail("invalid_task_route", i); continue;
    }
    if (models.has(sample.scenario) && route.requested !== models.get(sample.scenario)) {
      fail("task_model_mismatch", i); continue;
    }
    models.set(sample.scenario, route.requested);
    totals.checked++;
    totals[route.backend]++;
    if (route.gameMode) totals.gameModeOn++;
    if (route.fallback === "starter") totals.starterFallbacks++;
    if (route.fallback === "cpu") totals.cpuFallbacks++;
  }
  if (totals.checked < MIN_SAMPLES) fail("insufficient_completed_tasks");
  return totals;
}

function checkSample(sample, label, evidence, trialIds, flags) {
  if (sample.synthetic === undefined) flags.push({ code: "missing_sample_authenticity", sample: label });
  else if (sample.synthetic !== false) flags.push({ code: "synthetic_trial", sample: label });
  for (const field of CONTEXT) {
    if (sample[field] !== evidence?.[field]) flags.push({ code: "sample_context_mismatch", sample: label, field });
  }
  if (!correctUnits(sample.units)) flags.push({ code: "invalid_units", sample: label });
  if (!isLabel(sample.trialId)) flags.push({ code: "invalid_trial_id", sample: label });
  else if (trialIds.has(sample.trialId)) flags.push({ code: "duplicate_trial", sample: label });
  else trialIds.add(sample.trialId);

  const expected = taskless(sample.scenario) ? "none" : "local";
  if (sample.execution !== expected) flags.push({ code: "unexpected_execution", sample: label });
  if (sample.cloudReroutes !== 0) {
    flags.push({ code: sample.cloudReroutes > 0 ? "cloud_reroute_detected" : "missing_cloud_reroute_evidence", sample: label });
  }
}

function percentile(values, percentile = 0.95) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * percentile) - 1)];
}

function validArray(value, metric) {
  if (!Array.isArray(value) || value.length < MIN_SAMPLES) return false;
  const positive = metric === "frameDurationsMs" || metric === "ramMb";
  for (const item of value) {
    if (!Number.isFinite(item) || (positive ? item <= 0 : item < 0)) return false;
    if (metric === "cpuPercent" && item > 100) return false;
  }
  return true;
}

function metricSummary(sample, metric, flags, label) {
  const values = sample[metric];
  // With no task there is no queue or recovery interval to measure.
  if (values === null && taskless(sample.scenario) && (metric === "queueMs" || metric === "recoveryMs")) return null;
  if (values === null || values === undefined) {
    flags.push({ code: "unsupported_metric", metric, sample: label });
    return null;
  }
  if (!validArray(values, metric)) {
    flags.push({ code: "invalid_or_incomplete_metric", metric, sample: label, minimumSamples: MIN_SAMPLES });
    return null;
  }
  return { p95: percentile(values), samples: values.length };
}

function delta(withAvatars, withoutAvatars) {
  if (!Number.isFinite(withAvatars) || !Number.isFinite(withoutAvatars) || withoutAvatars === 0) return null;
  return Number((((withAvatars - withoutAvatars) / withoutAvatars) * 100).toFixed(2));
}

function analyze(input, runIds, models) {
  const tasks = new Map();
  const flags = [];
  const evidence = input && input.evidence;
  if (!evidence || evidence.kind !== "hardware" || evidence.synthetic !== false) {
    flags.push({ code: "synthetic_or_missing_hardware_evidence" });
  }
  if (!evidence || evidence.source !== "installed-packaged-runtime" || typeof evidence.captureId !== "string" || !evidence.captureId.trim()) {
    flags.push({ code: "missing_capture_provenance" });
  }
  if (input?.cloudReroutes !== 0) {
    flags.push({ code: input?.cloudReroutes > 0 ? "cloud_reroute_detected" : "missing_cloud_reroute_evidence" });
  }
  if (!Array.isArray(input?.samples)) flags.push({ code: "missing_samples" });

  const contextValid = validContext(evidence);
  if (!contextValid) flags.push({ code: "invalid_capture_context" });
  const trialIds = new Set();
  const byScenario = new Map();
  for (const sample of Array.isArray(input?.samples) ? input.samples : []) {
    if (!SCENARIOS.includes(sample?.scenario)) {
      flags.push({ code: "unsupported_scenario", scenario: sample?.scenario ?? null });
      continue;
    }
    const key = `${sample.scenario}:${sample.avatars === true ? "with" : sample.avatars === false ? "without" : "unknown"}`;
    if (byScenario.has(key)) flags.push({ code: "duplicate_sample", scenario: sample.scenario, avatars: sample.avatars });
    else if (typeof sample.avatars !== "boolean") flags.push({ code: "missing_avatar_pair_label", scenario: sample.scenario });
    else {
      checkSample(sample, key, evidence, trialIds, flags);
      byScenario.set(key, sample);
      tasks.set(key, checkTasks(sample, key, runIds, models, flags));
    }
  }

  const comparisons = {};
  for (const scenario of SCENARIOS) {
    const without = byScenario.get(`${scenario}:without`);
    const withAvatars = byScenario.get(`${scenario}:with`);
    if (!without || !withAvatars) {
      flags.push({ code: "missing_avatar_pair", scenario });
      continue;
    }
    const metrics = {};
    for (const metric of METRICS) {
      const noAvatar = metricSummary(without, metric, flags, `${scenario}:without`);
      const avatar = metricSummary(withAvatars, metric, flags, `${scenario}:with`);
      metrics[metric] = {
        withoutAvatars: noAvatar,
        withAvatars: avatar,
        deltaPercent: delta(avatar?.p95, noAvatar?.p95),
      };
    }
    // Compare each workload to its matching idle foreground baseline. Avatar
    // deltas alone miss a slowdown common to both settings. Round for display only.
    const frames = metrics.frameDurationsMs;
    const baseline = scenario === "baseline" ? frames : comparisons.baseline?.metrics.frameDurationsMs;
    const modes = ["withoutAvatars", "withAvatars"];
    const measured = modes.every(k => frames[k] && baseline?.[k]);
    const within = measured ? modes.every(k => frames[k].p95 <= baseline[k].p95 * 1.05) : null;
    comparisons[scenario] = {
      metrics,
      tasks: { withoutAvatars: tasks.get(`${scenario}:without`), withAvatars: tasks.get(`${scenario}:with`) },
      proposalOnly: true,
      frameVsBaseline: {
        withoutAvatarsPercent: delta(frames.withoutAvatars?.p95, baseline?.withoutAvatars?.p95),
        withAvatarsPercent: delta(frames.withAvatars?.p95, baseline?.withAvatars?.p95),
      },
      withinFivePercentProposal: within,
    };
  }

  const evidenceAccepted = flags.length === 0;
  const withinProposal = SCENARIOS.every(key => comparisons[key]?.withinFivePercentProposal === true);
  return {
    schema: "agoragentic.desktop.foreground-impact.v2",
    context: contextValid ? Object.fromEntries(CONTEXT.map(key => [key, evidence[key]])) : null,
    units: UNITS,
    scenarios: SCENARIOS,
    evidence: { accepted: evidenceAccepted, authenticity: "declared_only" },
    comparisons,
    proposal: PROPOSAL,
    flags,
    ok: evidenceAccepted && withinProposal,
    hardwareQualified: false,
    limitations: ["This analyzer cannot authenticate capture provenance or replace packaged Windows/Mac testing.", "GPU may be unsupported and is reported as unknown; no cloud reroute is inferred."],
  };
}

function compare(input) {
  return analyze(input, new Set(), new Map());
}

// Keep per-platform distributions separate. A good run must never average
// away a regression on the other platform or stand in for its missing data.
function comparePlatforms(windows, appleSilicon) {
  const winIds = new Set(), macIds = new Set(), winModels = new Map(), macModels = new Map();
  const win = analyze(windows, winIds, winModels), mac = analyze(appleSilicon, macIds, macModels);
  const left = windows?.evidence, right = appleSilicon?.evidence;
  const flags = [];
  if ([...winIds].some(id => macIds.has(id))) flags.push({ code: "reused_platform_task" });
  for (const [scenario, model] of winModels) {
    if (macModels.has(scenario) && macModels.get(scenario) !== model) flags.push({ code: "platform_model_mismatch", scenario });
  }
  if (left?.platform !== "win32" || right?.platform !== "darwin" || right?.arch !== "arm64") {
    flags.push({ code: "expected_windows_and_apple_silicon" });
  }
  if (left?.appVersion !== right?.appVersion || left?.sourceCommit !== right?.sourceCommit) {
    flags.push({ code: "release_mismatch" });
  }
  if (left?.workloadId !== right?.workloadId) flags.push({ code: "workload_mismatch" });
  for (const field of ["captureId", "packageSha256", "machineId"]) {
    if (left?.[field] === right?.[field]) flags.push({ code: "duplicate_platform_identity", field });
  }
  if (Array.isArray(windows?.samples) && Array.isArray(appleSilicon?.samples)) {
    const trials = new Set(windows.samples.map(row => row?.trialId));
    if (appleSilicon.samples.some(row => trials.has(row?.trialId))) flags.push({ code: "reused_platform_trial" });
  }
  return {
    schema: "agoragentic.desktop.foreground-pair.v1",
    windows: win, appleSilicon: mac, proposal: PROPOSAL, flags,
    ok: flags.length === 0 && win.ok && mac.ok,
    hardwareQualified: false,
  };
}

function main() {
  const args = process.argv.slice(2);
  const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
  let result;
  if (args[0] === "--pair" && args.length === 3) result = comparePlatforms(read(args[1]), read(args[2]));
  else if (args.length === 1 && args[0] !== "--pair") result = compare(read(args[0]));
  else throw new Error("Usage: compare-foreground-impact.cjs <samples.json> | --pair <windows.json> <apple-silicon.json>");
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.ok) process.exitCode = 2;
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Error: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = { compare, comparePlatforms, captureTask, percentile, SCENARIOS };
