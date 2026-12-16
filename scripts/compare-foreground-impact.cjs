#!/usr/bin/env node
"use strict";

const fs = require("node:fs");

const SCENARIOS = ["baseline", "idle", "text", "vision", "pinned"];
const MIN_SAMPLES = 5;
const METRICS = ["frameDurationsMs", "ramMb", "gpuMb", "queueMs", "recoveryMs"];

function percentile(values, percentile = 0.95) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * percentile) - 1)];
}

function validArray(value, metric) {
  const minimum = metric === "gpuMb" || metric === "queueMs" || metric === "recoveryMs" ? 0 : Number.MIN_VALUE;
  return Array.isArray(value)
    && value.length >= MIN_SAMPLES
    && value.every(item => typeof item === "number" && Number.isFinite(item) && item >= minimum);
}

function metricSummary(sample, metric, flags, label) {
  const values = sample[metric];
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

function compare(input) {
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

  const byScenario = new Map();
  for (const sample of Array.isArray(input?.samples) ? input.samples : []) {
    if (!SCENARIOS.includes(sample?.scenario)) {
      flags.push({ code: "unsupported_scenario", scenario: sample?.scenario ?? null });
      continue;
    }
    const key = `${sample.scenario}:${sample.avatars === true ? "with" : sample.avatars === false ? "without" : "unknown"}`;
    if (byScenario.has(key)) flags.push({ code: "duplicate_sample", scenario: sample.scenario, avatars: sample.avatars });
    else if (typeof sample.avatars !== "boolean") flags.push({ code: "missing_avatar_pair_label", scenario: sample.scenario });
    else byScenario.set(key, sample);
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
    schema: "agoragentic.desktop.foreground-impact.v1",
    scenarios: SCENARIOS,
    evidence: { accepted: evidenceAccepted, authenticity: "declared_only" },
    comparisons,
    proposal: { thresholdPercent: 5, appliesTo: "foreground frame p95 only", decision: "proposal_only" },
    flags,
    ok: evidenceAccepted && withinProposal,
    hardwareQualified: false,
    limitations: ["This analyzer cannot authenticate capture provenance or replace packaged Windows/Mac testing.", "GPU may be unsupported and is reported as unknown; no cloud reroute is inferred."],
  };
}

function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Usage: compare-foreground-impact.cjs <samples.json>");
  const input = JSON.parse(fs.readFileSync(file, "utf8"));
  const result = compare(input);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.ok) process.exitCode = 2;
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Error: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = { compare, percentile, SCENARIOS };
