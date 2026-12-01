"use strict";
// Approval rules, in the spirit of Grok Bot's "Allow automatically" and "Ask first" rules.
// A rule names a kind of local action and, optionally, words its description must contain.
// "Ask first" always wins. A matching "Always allow" rule approves the action through the same RPC the
// approval card uses, with the exact revision and digest the person would have approved, so every
// module's own checks still apply. Anything that sends or posts outside this computer (connector writes,
// follow-up drafts) is not covered and always asks.
const { randomUUID } = require("node:crypto");

const TYPES = {
  "room-plan": "Room plans",
  "code-edit": "Code edits",
  "project-note": "Project notes",
};
const MAX_RULES = 40, MAX_LOG = 60;
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// Everything currently waiting for an approval that a rule may decide.
function pendingApprovals(state) {
  const out = [];
  for (const c of state.conversations || [])
    for (const m of c.messages || []) {
      if (m.kind === "room-plan" && m.plan?.status === "proposed")
        out.push({ type: "room-plan", conversationId: c.id, roomId: c.roomId || null, id: m.plan.id, revision: m.plan.revision,
          text: [m.plan.objective, ...(m.plan.steps || []).map((s) => s.instruction)].join(" "),
          hasConnector: (m.plan.steps || []).some((s) => s.target === "connector") });
      if (m.kind === "room-code-edit" && m.codeEdit?.status === "awaiting-approval" && m.codeEdit.digest)
        out.push({ type: "code-edit", conversationId: c.id, roomId: c.roomId || null, id: m.codeEdit.id, revision: m.codeEdit.revision, digest: m.codeEdit.digest,
          text: [m.codeEdit.objective, m.codeEdit.source, m.codeEdit.path].filter(Boolean).join(" ") });
      if (m.kind === "project-note-task" && m.projectTask?.status === "awaiting-approval" && m.projectTask.digest)
        out.push({ type: "project-note", conversationId: c.id, roomId: c.roomId || null, id: m.projectTask.id, revision: m.projectTask.revision, digest: m.projectTask.digest,
          text: [m.projectTask.objective, m.projectTask.file].filter(Boolean).join(" ") });
    }
  return out;
}

function matches(rule, item) {
  if (rule.type !== item.type) return false;
  if (rule.roomId && rule.roomId !== item.roomId) return false;
  if (rule.contains && !item.text.toLowerCase().includes(rule.contains.toLowerCase())) return false;
  return true;
}
// Returns the allowing rule, or null when the action must wait for the person.
function decide(item, rules) {
  if (rules.some((r) => r.effect === "ask" && matches(r, item))) return null;
  // A room plan that includes connector steps still stops at each connector step for review.
  return rules.find((r) => r.effect === "allow" && matches(r, item)) || null;
}

function createApprovalRules({ getState, updateState, approve, now = () => new Date() }) {
  const read = () => getState().approvalRules || { rules: [], log: [] };
  const attempted = new Set();
  let busy = false;

  function snapshot() {
    const r = read();
    return { rules: r.rules || [], log: (r.log || []).slice(0, 20), types: TYPES };
  }
  function add(input) {
    const type = String(input.type || ""), effect = String(input.effect || "");
    if (!TYPES[type]) throw Error("Choose room plans, code edits or project notes.");
    if (!["allow", "ask"].includes(effect)) throw Error("Choose Always allow or Ask first.");
    const contains = clean(input.contains, 120);
    if (effect === "allow" && type === "code-edit" && !contains && !input.roomId)
      throw Error("Limit an Always allow rule for code edits to a room or to words in the edit, such as a file or folder name.");
    const rule = { id: randomUUID(), type, effect, contains, roomId: input.roomId ? clean(input.roomId, 120) : null, label: clean(input.label, 120), created: now().toISOString() };
    updateState((s) => {
      const r = (s.approvalRules ??= { rules: [], log: [] });
      if ((r.rules || []).length >= MAX_RULES) throw Error("Remove a rule before adding another (limit " + MAX_RULES + ").");
      r.rules = [rule, ...(r.rules || [])];
    });
    return snapshot();
  }
  function remove(id) {
    updateState((s) => { const r = (s.approvalRules ??= { rules: [], log: [] }); r.rules = (r.rules || []).filter((x) => x.id !== id); });
    return snapshot();
  }
  function log(entry) {
    updateState((s) => { const r = (s.approvalRules ??= { rules: [], log: [] }); r.log = [{ at: now().toISOString(), ...entry }, ...(r.log || [])].slice(0, MAX_LOG); });
  }

  // Approves waiting actions that a rule allows. Each item and revision is tried once.
  async function tick() {
    if (busy) return [];
    busy = true;
    const done = [];
    try {
      const rules = read().rules || [];
      if (!rules.some((r) => r.effect === "allow")) return done;
      for (const item of pendingApprovals(getState())) {
        const key = item.type + ":" + item.id + ":" + item.revision;
        if (attempted.has(key)) continue;
        const rule = decide(item, rules);
        if (!rule) continue;
        attempted.add(key);
        const summary = clean(item.text, 140);
        try {
          await approve(item);
          log({ type: item.type, itemId: item.id, conversationId: item.conversationId, ruleId: rule.id, summary, result: "approved" });
          done.push(item);
        } catch (e) {
          log({ type: item.type, itemId: item.id, conversationId: item.conversationId, ruleId: rule.id, summary, result: "failed", error: clean(e.message, 200) });
        }
      }
      return done;
    } finally {
      busy = false;
    }
  }

  async function rpc(action, input = {}) {
    if (action === "snapshot") return snapshot();
    if (action === "add") return add(input);
    if (action === "remove") return remove(String(input.id || ""));
    if (action === "pending") return pendingApprovals(getState()).map((i) => ({ ...i, rule: decide(i, read().rules || [])?.id || null }));
    throw Error("Unknown approval rule action.");
  }
  return { rpc, tick, snapshot };
}

module.exports = { createApprovalRules, pendingApprovals, decide, TYPES };
