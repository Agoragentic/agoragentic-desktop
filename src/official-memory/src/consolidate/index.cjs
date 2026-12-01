"use strict";

const { hashCanonical } = require("../lib/canonical.cjs");

const DAY_MS = 24 * 60 * 60 * 1000;
const DONE_STATES = new Set(["candidate_done", "verified_done", "abandoned"]);
const OPEN_STATES = new Set(["proposed", "open", "in_progress"]);
const ADVANCED_GOAL_STATES = new Set(["in_progress", "candidate_done", "verified_done"]);
const DRIFTED_GOAL_STATES = new Set(["proposed", "open", "blocked"]);

function utcDay(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError("date must be a valid date");
  }
  return date.toISOString().slice(0, 10);
}

function utcWeekStart(value = new Date()) {
  const date = new Date(`${utcDay(value)}T00:00:00.000Z`);
  const offset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - offset);
  return utcDay(date);
}

function inWindow(item, start, end) {
  const observed = Date.parse(
    item.verified_at || item.updated_at || item.observed_at || item.created_at || 0
  );
  return Number.isFinite(observed) && observed >= start && observed < end;
}

function isTelemetry(item) {
  return item?.metadata?.telemetry_only === true ||
    item?.metadata?.mcp_call === true;
}

function evidenceIds(item) {
  const raw = item.evidence_ids || item.evidence || [];
  return [...new Set(raw.map((value) => {
    if (typeof value === "string") return value;
    if (value && typeof value.evidence_id === "string") return value.evidence_id;
    return value && typeof value.id === "string" ? value.id : null;
  }).filter(Boolean))].sort();
}

function hasCompletionEvidence(item) {
  return (item.evidence || []).some((value) => (
    value &&
    typeof value === "object" &&
    value.admissible === true
  ));
}

function safeClaim(item) {
  return {
    id: item.id,
    repo_id: item.repo_id,
    type: item.type,
    state: item.state,
    title: item.title,
    next_action: item.next_action || null,
    evidence_ids: evidenceIds(item),
    observed_at: item.observed_at || item.updated_at || item.created_at || null
  };
}

function sortClaims(items) {
  return [...items].sort((a, b) => {
    const salience = Number(b.salience || 0) - Number(a.salience || 0);
    if (salience !== 0) return salience;
    const time = String(b.observed_at || b.updated_at || "").localeCompare(
      String(a.observed_at || a.updated_at || "")
    );
    return time || String(a.id).localeCompare(String(b.id));
  });
}

function uniqueClaims(items, limit = 50) {
  const seen = new Set();
  const result = [];
  for (const item of sortClaims(items)) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(safeClaim(item));
    if (result.length >= limit) break;
  }
  return result;
}

function touchedRepositories(items) {
  const byRepository = new Map();
  for (const item of items) {
    if (!item.repo_id) continue;
    const paths = byRepository.get(item.repo_id) || new Set();
    const candidates = [
      ...(Array.isArray(item.affected_paths) ? item.affected_paths : []),
      ...(Array.isArray(item.metadata?.affected_paths) ? item.metadata.affected_paths : [])
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && paths.size < 200) paths.add(candidate);
    }
    byRepository.set(item.repo_id, paths);
  }
  return [...byRepository.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([repo_id, paths]) => ({
      repo_id,
      paths: [...paths].sort()
    }));
}

function nextActions(items, limit = 3) {
  return uniqueClaims(
    items.filter((item) => item.next_action && (
      OPEN_STATES.has(item.state) || item.state === "blocked" || item.state === "candidate_done"
    )),
    limit
  );
}

function sourceClaimIds(sections) {
  return [...new Set(
    Object.values(sections)
      .flat()
      .map((claim) => claim && claim.id)
      .filter(Boolean)
  )].sort();
}

function classifyDaily(items, start, end) {
  const taskItems = items.filter((item) => !isTelemetry(item));
  const recent = taskItems.filter((item) => inWindow(item, start, end));
  return {
    completed_and_verified: uniqueClaims(
      recent.filter((item) => item.state === "verified_done")
    ),
    candidate_completion: uniqueClaims(
      recent.filter((item) => item.state === "candidate_done")
    ),
    decisions: uniqueClaims(recent.filter((item) => item.type === "decision")),
    validation: uniqueClaims(recent.filter((item) => item.type === "validation")),
    files_and_repositories_touched: touchedRepositories(recent),
    open_or_blocked: uniqueClaims(
      taskItems.filter((item) => OPEN_STATES.has(item.state) || item.state === "blocked")
    ),
    potentially_forgotten: uniqueClaims(
      taskItems.filter((item) => item.type === "open_loop" && OPEN_STATES.has(item.state))
    ),
    recommended_next_three_actions: nextActions(taskItems, 3),
    owner_decisions_required: uniqueClaims(taskItems.filter((item) => (
      item.metadata?.owner_decision_required === true ||
      (item.type === "decision" && ["proposed", "open", "blocked"].includes(item.state))
    )))
  };
}

function buildDailySummary({ project_id, repo_id = null, date, claims = [], generated_at }) {
  const day = utcDay(date || generated_at || new Date());
  const start = Date.parse(`${day}T00:00:00.000Z`);
  const end = start + DAY_MS;
  const sections = classifyDaily(claims, start, end);
  const result = {
    schema: "agoragentic.memory.summary.v1",
    kind: "daily",
    project_id,
    repo_id,
    period_start: new Date(start).toISOString(),
    period_end: new Date(end).toISOString(),
    generated_at: new Date(generated_at || end).toISOString(),
    sections,
    source_claim_ids: sourceClaimIds(sections)
  };
  return {
    ...result,
    digest: `sha256:${hashCanonical(result)}`
  };
}

function buildWeeklySummary({
  project_id,
  repo_id = null,
  week_start,
  claims = [],
  generated_at
}) {
  const week = utcWeekStart(week_start || generated_at || new Date());
  const start = Date.parse(`${week}T00:00:00.000Z`);
  const end = start + 7 * DAY_MS;
  const taskClaims = claims.filter((item) => !isTelemetry(item));
  const recent = taskClaims.filter((item) => inWindow(item, start, end));
  const open = taskClaims.filter((item) => OPEN_STATES.has(item.state) || item.state === "blocked");
  const decisions = recent.filter((item) => item.type === "decision");
  const superseded = recent.filter((item) => item.superseded_by || item.state === "abandoned");
  const sections = {
    goals_advanced: uniqueClaims(
      recent.filter((item) => (
        item.type === "goal" &&
        ADVANCED_GOAL_STATES.has(item.state) &&
        evidenceIds(item).length > 0
      ))
    ),
    goals_drifted: uniqueClaims(
      open.filter((item) => (
        item.type === "goal" &&
        DRIFTED_GOAL_STATES.has(item.state) &&
        Number(item.salience || 0) >= 0.5
      ))
    ),
    decisions_and_supersessions: uniqueClaims([...decisions, ...superseded]),
    recurring_blockers: uniqueClaims(open.filter((item) => item.state === "blocked")),
    stale_branches_and_pull_requests: uniqueClaims(taskClaims.filter((item) => (
      item.type === "pull_request" ||
      item.metadata?.stale_branch === true ||
      item.metadata?.stale_pull_request === true
    ))),
    documentation_or_release_debt: uniqueClaims(open.filter((item) => {
      const tags = Array.isArray(item.tags) ? item.tags : [];
      return tags.some((tag) => ["docs", "documentation", "release"].includes(tag)) ||
        /\b(documentation|docs|release)\b/i.test(String(item.title || ""));
    })),
    commitments_without_evidence: uniqueClaims(
      open.filter((item) => (
        ["goal", "intent", "open_loop", "blocker"].includes(item.type) &&
        !hasCompletionEvidence(item)
      ))
    ),
    work_repeatedly_deferred: uniqueClaims(
      open.filter((item) => Number(item.metadata?.defer_count || item.defer_count || 0) >= 2)
    ),
    verified_completion: uniqueClaims(
      recent.filter((item) => item.state === "verified_done")
    ),
    top_priorities: nextActions(open, 10)
  };
  const result = {
    schema: "agoragentic.memory.summary.v1",
    kind: "weekly",
    project_id,
    repo_id,
    period_start: new Date(start).toISOString(),
    period_end: new Date(end).toISOString(),
    generated_at: new Date(generated_at || end).toISOString(),
    sections,
    source_claim_ids: sourceClaimIds(sections)
  };
  return {
    ...result,
    digest: `sha256:${hashCanonical(result)}`
  };
}

function consolidationRequestId(summary) {
  const scope = summary.repo_id || "*";
  return `consolidate:${summary.kind}:${summary.project_id}:${scope}:${summary.period_start}`;
}

module.exports = {
  buildDailySummary,
  buildWeeklySummary,
  consolidationRequestId,
  utcDay,
  utcWeekStart,
  DONE_STATES,
  OPEN_STATES
};
