"use strict";
// Desktop presence: Windows notifications for finished or blocked work, and keeping the PC awake while agents run.
// Pure logic here; Electron objects (Notification, powerSaveBlocker, window focus) are injected by main.cjs.

const DEFAULTS = Object.freeze({ notify: true, keepAwake: true });
const RUNNING_GOAL = new Set(["running", "queued", "submitting", "approved"]);
const RUNNING_STEP = new Set(["running", "queued", "submitting", "sending", "approved"]);
const RUNNING_EDIT = new Set(["drafting", "applying", "testing"]);

function preferences(state) {
  const saved = state?.desktopAlerts;
  return {
    notify: typeof saved?.notify === "boolean" ? saved.notify : DEFAULTS.notify,
    keepAwake: typeof saved?.keepAwake === "boolean" ? saved.keepAwake : DEFAULTS.keepAwake,
  };
}

// Work that should keep the computer from sleeping.
function activeWork(state) {
  const items = [];
  for (const g of state?.primeGoals || []) if (g.status === "running") items.push({ kind: "Prime goal", id: g.id });
  for (const g of state?.roomGoals || []) if (RUNNING_GOAL.has(g.status)) items.push({ kind: "Room goal", id: g.id });
  for (const c of state?.conversations || [])
    for (const m of c.messages || []) {
      if (m.kind === "room-plan" && m.plan && !["completed", "failed", "cancelled", "declined", "stopped"].includes(m.plan.status))
        for (const s of m.plan.steps || []) if (RUNNING_STEP.has(s.status)) items.push({ kind: "Plan step", id: s.id });
      if (m.kind === "delegated-step" && m.step && RUNNING_STEP.has(m.step.stage)) items.push({ kind: "Delegated step", id: m.step.id });
      if (m.kind === "room-code-edit" && m.codeEdit && RUNNING_EDIT.has(m.codeEdit.status)) items.push({ kind: "Code edit", id: m.codeEdit.id });
    }
  // `running` means the recurring schedule is enabled, not that a run is in progress.
  const autopilot = state?.autopilot;
  if (autopilot?.current && autopilot.receipts?.some(r => r.id === autopilot.current && r.status === "running"))
    items.push({ kind: "Agent activity", id: "autopilot" });
  return items;
}

// Alerts worth a notification: everything in the work inbox, plus room goals and plans that finish or need approval.
function alerts(state, inboxItems = []) {
  const out = inboxItems.map((i) => ({ id: i.id, version: i.version, title: i.title, body: i.detail || "", conversationId: i.conversationId || null }));
  const chatTitle = new Map((state?.conversations || []).map((c) => [c.id, c.title || "Room"]));
  for (const g of state?.roomGoals || []) {
    const title =
      g.status === "awaiting-approval" ? "Room goal needs approval" :
      g.status === "completed" ? "Room goal finished" :
      g.status === "failed" || g.status === "interrupted" ? "Room goal needs attention" : null;
    if (!title) continue;
    out.push({ id: "room-goal/" + g.id, version: g.status + "@" + (g.updatedAt || ""), title,
      body: [chatTitle.get(g.conversationId), g.objective].filter(Boolean).join(" · "), conversationId: g.conversationId || null });
  }
  for (const c of state?.conversations || [])
    for (const m of c.messages || [])
      if (m.kind === "room-plan" && m.plan?.status === "proposed")
        out.push({ id: "room-plan/" + m.plan.id, version: "proposed@" + (m.plan.createdAt || ""), title: "Plan needs approval",
          body: [c.title, m.plan.objective].filter(Boolean).join(" · "), conversationId: c.id });
  return out;
}

function createPresence({ getState, inbox = () => [], additionalWork = () => 0, showNotification, blocker, isFocused = () => false, onChange = () => {} }) {
  let seen = null; // Map id -> version; null until the first tick so startup does not replay old alerts.
  let blockId = null;
  let last = { active: 0, awake: false };
  let preventSleep = false;
  let disposed = false;

  function setAwake(on) {
    if (on && blockId === null) blockId = blocker.start("prevent-app-suspension");
    if (!on && blockId !== null) {
      if (blocker.isStarted(blockId)) blocker.stop(blockId);
      blockId = null;
    }
  }

  function tick() {
    if (disposed) return { sent: [], ...last };
    const state = getState();
    const prefs = preferences(state);
    let inboxItems = [];
    try { inboxItems = inbox(); } catch {}
    const items = alerts(state, inboxItems);
    const sent = [];
    if (seen === null) seen = new Map(items.map((a) => [a.id, a.version]));
    else {
      for (const a of items) {
        if (seen.get(a.id) === a.version) continue;
        seen.set(a.id, a.version);
        if (prefs.notify && !isFocused()) {
          showNotification(a);
          sent.push(a.id);
        }
      }
      // Forget alerts that disappeared so a later recurrence notifies again.
      const ids = new Set(items.map((a) => a.id));
      for (const id of [...seen.keys()]) if (!ids.has(id)) seen.delete(id);
    }
    const work = activeWork(state);
    const active = work.length + Math.max(0, Number(additionalWork()) || 0);
    setAwake(preventSleep || (prefs.keepAwake && active > 0));
    const attention = new Set(inboxItems.map(item => item.id));
    for (const goal of state?.roomGoals || []) if (["awaiting-approval", "failed", "interrupted"].includes(goal.status)) attention.add("room-goal/" + goal.id);
    for (const chat of state?.conversations || []) for (const message of chat.messages || [])
      if (message.kind === "room-plan" && message.plan?.status === "proposed") attention.add("room-plan/" + message.plan.id);
    const next = { active, awake: blockId !== null, attention: attention.size, preventSleep, keepAwake: prefs.keepAwake };
    const changed = JSON.stringify(next) !== JSON.stringify(last);
    last = next;
    if (changed) onChange(next);
    return { sent, ...next };
  }

  return {
    tick,
    status: () => ({ ...last, ...preferences(getState()) }),
    setPreventSleep(on) {
      if (typeof on !== "boolean") throw Error("Choose prevent sleep as on or off.");
      if (disposed) return;
      preventSleep = on;
      tick();
    },
    dispose() { disposed = true; preventSleep = false; setAwake(false); last = { ...last, awake: false, preventSleep: false }; },
  };
}

module.exports = { createPresence, activeWork, alerts, preferences, DEFAULTS };
