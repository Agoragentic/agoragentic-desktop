"use strict";

const OPEN_STATES = new Set(["proposed", "open", "in_progress", "blocked", "candidate_done"]);

function clamp(value, low = 0, high = 1) {
  return Math.min(high, Math.max(low, Number(value) || 0));
}

function ageScore(item, now) {
  const value = Date.parse(item.observed_at || item.updated_at || item.created_at || 0);
  if (!Number.isFinite(value)) return 0;
  const days = Math.max(0, (now - value) / (24 * 60 * 60 * 1000));
  return clamp(1 - days / 30);
}

function evidenceIds(item) {
  const raw = item.evidence_ids || item.evidence || [];
  return [...new Set(raw.map((value) => {
    if (typeof value === "string") return value;
    if (value && typeof value.evidence_id === "string") return value.evidence_id;
    return value && typeof value.id === "string" ? value.id : null;
  }).filter(Boolean))].sort();
}

function isTelemetry(item) {
  return item?.metadata?.telemetry_only === true ||
    item?.metadata?.mcp_call === true;
}

function scoreCandidate(item, options) {
  const now = Date.parse(options.now || new Date().toISOString());
  const explicit = item.type === "open_loop" || item.state === "blocked"
    ? 1
    : (item.type === "intent" || item.type === "goal" ? 0.8 : 0.6);
  const dependency = item.dependency_unblocking_value ?? item.metadata?.dependency_unblocking_value ??
    (item.state === "blocked" || item.type === "blocker"
      ? 0.8
      : (item.type === "open_loop" ? 0.35 : 0.2));
  const goal = options.goal_id && (
    item.goal_id === options.goal_id ||
    (item.related_ids || []).includes(options.goal_id)
  ) ? 1 : clamp(
    item.goal_alignment ??
    item.metadata?.goal_alignment ??
    (item.type === "goal" ? 1 : (item.type === "intent" || item.type === "open_loop" ? 0.6 : 0.4))
  );
  const recentEvidence = evidenceIds(item).length > 0 ? ageScore(item, now) : 0;
  const intent = item.type === "intent"
    ? ageScore(item, now)
    : clamp(
      item.intent_recency ??
      item.metadata?.intent_recency ??
      (item.type === "open_loop" || item.type === "goal" ? 0.6 * ageScore(item, now) : 0)
    );
  const urgency = clamp(
    item.urgency ??
    item.metadata?.urgency ??
    (item.state === "blocked" || item.type === "blocker" ? 0.8 : 0)
  );
  return clamp(
    0.30 * explicit +
    0.20 * dependency +
    0.15 * goal +
    0.15 * recentEvidence +
    0.10 * intent +
    0.10 * urgency
  );
}

function suggestNext(claims, {
  goal_id = null,
  limit = 3,
  min_confidence = 0.5,
  now = new Date().toISOString()
} = {}) {
  return claims
    .filter((item) => (
      item &&
      !isTelemetry(item) &&
      OPEN_STATES.has(item.state) &&
      item.next_action
    ))
    .map((item) => {
      const confidence = scoreCandidate(item, { goal_id, now });
      const sources = evidenceIds(item);
      return {
        memory_id: item.id,
        action: item.next_action,
        why: item.state === "candidate_done"
          ? `This candidate completion still has a recorded verification action: ${item.title}`
          : (item.state === "blocked"
          ? `This recorded blocker is still unresolved: ${item.title}`
          : `This is explicit unfinished work: ${item.title}`),
        evidence_ids: sources,
        confidence: Number(confidence.toFixed(3)),
        wrong_if: sources.length === 0
          ? "The task was completed or abandoned without evidence being recorded."
          : "The cited evidence is stale, superseded, or no longer describes current source state.",
        controls: ["do", "snooze", "dismiss", "forget"]
      };
    })
    .filter((item) => item.confidence >= min_confidence)
    .sort((a, b) => (
      b.confidence - a.confidence ||
      String(a.memory_id).localeCompare(String(b.memory_id))
    ))
    .slice(0, Math.max(1, Math.min(10, limit)));
}

module.exports = {
  scoreCandidate,
  suggestNext
};
