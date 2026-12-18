"use strict";

const MAX_ROWS_PER_GROUP = 20;
const MESSAGE_LOOKBACK = 128;
const { approvalExpired } = require("./mcp-connectors.cjs");
const { resourceWaitLabel } = require("./resource-wait-label.cjs");

const STATUS = Object.freeze({
  unknown: ["attention", "Outcome unknown"],
  approval: ["attention", "Needs your approval"],
  externalApproval: ["attention", "Waiting for external approval"],
  expired: ["attention", "Approval expired"],
  failed: ["attention", "Failed"],
  repoAccess: ["attention", "Check repository access"],
  partial: ["attention", "Partial check"],
  interrupted: ["attention", "Interrupted"],
  unverified: ["attention", "Result unverified"],
  stale: ["attention", "Source changed"],
  unsupported: ["attention", "Schedule needs setup"],
  running: ["active", "Running"],
  checking: ["active", "Checking sources"],
  memory: ["active", "Waiting for memory"],
  queued: ["active", "Queued"],
  scheduled: ["scheduled", "Scheduled"],
});
const schedules = {
  running: "running", "waiting-memory": "memory", "waiting-approval": "approval", unconfirmed: "unknown",
  failed: "failed", interrupted: "interrupted", unverified: "unverified", unsupported: "unsupported",
};
const checks = { failed: "failed", partial: "partial", interrupted: "interrupted" };
const goals = { queued: "queued", running: "running", failed: "failed", interrupted: "interrupted", stale: "stale" };

function text(value, max = 140) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) || null : null;
}
function date(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const at = new Date(value);
  return Number.isFinite(at.getTime()) && at.getTime() > 0 ? at.toISOString() : null;
}
function activity(label, at) {
  const recorded = date(at);
  return recorded ? { label, at: recorded } : null;
}
function recentMessages(chat) {
  return (chat?.messages || []).slice(-MESSAGE_LOOKBACK);
}
function lastRecorded(items, key) {
  return items?.findLast(item => text(item?.[key])) || null;
}

function projectWorkOverview(state, { scanRuntime, now = Date.now() } = {}) {
  const chats = new Map((state.conversations || []).map(chat => [chat.id, chat]));
  const agents = new Map([...(state.workspace?.agents || []), ...(state.personalAgents?.agents || [])].map(agent => [agent.id, agent]));
  const rooms = new Map((state.roomLibrary?.rooms || []).map(room => [room.id, room]));
  const skills = new Map((state.roomSkills || []).map(skill => [skill.id, skill]));
  const roomGoals = new Map((state.roomGoals || []).map(goal => [goal.id, goal]));
  const primeGoals = new Map((state.primeGoals || []).map(goal => [goal.id, goal]));
  const goalChats = new Map();
  const unlinkedGoals = new Set();
  for (const goal of primeGoals.values()) {
    if (!goal.conversationId && Object.hasOwn(goals, goal.status)) {
      unlinkedGoals.add(goal.id);
      if (goal.resumedFrom) unlinkedGoals.add(goal.resumedFrom);
    }
  }
  for (const routine of state.goalRoutines || []) {
    if (routine.enabled || routine.lastRun || routine.history?.length) unlinkedGoals.add(routine.goalId);
  }
  for (const chat of chats.values()) {
    if (!unlinkedGoals.size) break;
    for (const message of recentMessages(chat)) {
      if (unlinkedGoals.delete(message?.goalId)) goalChats.set(message.goalId, chat.id);
    }
  }

  const sections = { attention: [], active: [], scheduled: [] };
  const totals = { attention: 0, active: 0, scheduled: 0 };
  function add(type, id, stateKey, { title, owner, model, lastActivity, nextCheckAt, conversationId, goalId, waitReason, waitCode }) {
    if (typeof id !== "string" || !id.trim() || id.length > 200 || !Object.hasOwn(STATUS, stateKey)) return;
    const [group, defaultStatus] = STATUS[stateKey];
    const status = waitReason || waitCode ? resourceWaitLabel(waitReason, waitCode) : defaultStatus;
    const chat = chats.get(conversationId);
    const row = {
      id: type + "/" + id,
      kind: type,
      title: text(title) || type,
      status,
      owner: text(owner, 80),
      model: text(model, 120),
      lastActivity: lastActivity || null,
      nextCheckAt: date(nextCheckAt),
      conversationId: chat ? chat.id : null,
      goalId: !chat && primeGoals.has(goalId) ? goalId : null,
    };
    totals[group]++;
    const rows = sections[group];
    rows.push(row);
    rows.sort(group === "scheduled"
      ? (a, b) => (a.nextCheckAt || "\uffff").localeCompare(b.nextCheckAt || "\uffff") || a.id.localeCompare(b.id)
      : (a, b) => (b.lastActivity?.at || "").localeCompare(a.lastActivity?.at || "") || a.id.localeCompare(b.id));
    if (rows.length > MAX_ROWS_PER_GROUP) rows.pop();
  }
  const chatOwner = (conversationId, agentId) => {
    const chat = chats.get(conversationId);
    const room = rooms.get(chat?.roomId);
    return agents.get(agentId || chat?.agentId || room?.ownerAgentId)?.name;
  };
  function primeChat(goal) {
    return goal?.conversationId || goalChats.get(goal?.id) || goalChats.get(goal?.resumedFrom);
  }

  for (const chat of chats.values()) {
    const source = chat.githubRepo;
    const watch = source?.watch;
    if (watch?.enabled !== true || chat.roomId || chat.agentInbox) continue;
    const valid = text(watch.id, 201) && watch.id.length <= 200 && text(source.repo?.fullName) && date(watch.nextCheckAt);
    const status = !valid ? "unsupported" : watch.lastError ? "repoAccess" : "scheduled";
    add("GitHub watch", valid ? watch.id : chat.id, status, {
      title: source.repo?.fullName || "Choose a repository",
      owner: chatOwner(chat.id) || "Desktop", conversationId: chat.id,
      lastActivity: activity("Last successful check", watch.lastCheckedAt),
      nextCheckAt: valid ? watch.nextCheckAt : null,
    });
  }

  for (const schedule of state.chatSchedules || []) {
    const latest = schedule.lastRun;
    const status = Object.hasOwn(schedules, latest?.result) ? schedules[latest.result] : schedule.enabled ? "scheduled" : null;
    if (!status) continue;
    const receipts = recentMessages(chats.get(schedule.conversationId));
    const reply = latest?.runId && receipts.findLast(message =>
      message?.role === "assistant" && message.scheduleId === schedule.id && message.scheduleRunId === latest.runId);
    const priorAttempt = latest?.result === "skipped" ? schedule.history?.find(run => run.result !== "skipped") : latest;
    add("Chat schedule", schedule.id, status, {
      title: schedule.prompt, owner: reply?.agentName || chatOwner(schedule.conversationId),
      model: reply?.model, conversationId: schedule.conversationId,
      waitReason: status === "memory" ? latest.resourceWait?.reason : null,
      waitCode: status === "memory" ? latest.resourceWait?.code : null,
      lastActivity: activity("Run receipt recorded", reply?.created) || activity(resourceWaitLabel(latest?.resourceWait?.reason, latest?.resourceWait?.code), latest?.resourceWait?.at || (status === "memory" && latest?.at)) ||
        activity("Run attempt started", priorAttempt?.at),
      nextCheckAt: schedule.enabled && status !== "running" && status !== "memory" ? schedule.next : null,
    });
  }

  for (const scan of state.agentScans || []) {
    const status = scan.activeRun ? "checking" : checks[scan.lastRun?.status] || (scan.enabled ? "scheduled" : null);
    if (!status) continue;
    add("Source scan", scan.id, status, {
      title: scan.prompt, owner: chatOwner(scan.conversationId, scan.agentId), conversationId: scan.conversationId,
      lastActivity: activity("Check started", scan.activeRun?.startedAt) ||
        activity("Check attempt ended", scan.lastRun?.completedAt) || activity("Check started", scan.lastRun?.startedAt) ||
        activity("Last successful check", scan.lastSuccessAt),
      nextCheckAt: scan.enabled && !scan.activeRun && (!scan.expiresAt||scan.next<Date.parse(scan.expiresAt)) ? scan.next : null,
    });
  }

  const activeRoutineIds = new Set();
  for (const routine of state.goalRoutines || []) {
    const latest = routine.lastRun || routine.history?.[0];
    const status = goals[latest?.status] || (routine.enabled ? "scheduled" : null);
    if (!status) continue;
    const goal = primeGoals.get(routine.goalId);
    const matchingRun = routine.lastRun && (state.primeGoals || []).find(run => run.scheduleRunId === routine.lastRun.id);
    if (matchingRun && status === "running") activeRoutineIds.add(matchingRun.id);
    const outcome = primeGoals.get(latest?.result?.id);
    add("Goal routine", routine.id, status, {
      title: goal?.goal, owner: "Prime", model: matchingRun?.model || outcome?.model, goalId: matchingRun?.id || goal?.id,
      lastActivity: activity("Attempt ended", latest?.finishedAt) || activity("Attempt started", latest?.startedAt),
      nextCheckAt: routine.enabled ? routine.retrySlot ?? routine.nextRunAt : null,
      conversationId: primeChat(goal),
    });
  }
  for (const goal of primeGoals.values()) {
    const status = goals[goal.status];
    if (!status || activeRoutineIds.has(goal.id)) continue;
    const recentChild = lastRecorded(goal.children, "model");
    add("Prime goal", goal.id, status, {
      title: goal.goal, owner: "Prime", model: goal.model || recentChild?.model, goalId: goal.id, conversationId: primeChat(goal),
      lastActivity: (status === "failed" || status === "interrupted" ? activity("Outcome recorded", goal.updatedAt) : null) ||
        activity("Checkpoint recorded", goal.checkpoint?.at) || activity("Goal started", goal.startedAt),
    });
  }

  for (const run of state.roomSkillRuns || []) {
    const child = roomGoals.get(run.roomGoalId);
    const status = run.status === "running" && child?.status === "running" && child.resourceWait ? "memory" : goals[run.status];
    if (!status) continue;
    const skill = skills.get(run.skillId);
    const model = child?.model || lastRecorded(child?.contributions, "model")?.model;
    const room = rooms.get(skill?.roomId);
    add("Room skill run", run.id, status, {
      title: run.skillName || skill?.name || run.objective,
      owner: chatOwner(run.conversationId, room?.ownerAgentId), model, conversationId: run.conversationId,
      waitReason: status === "memory" ? child?.resourceWait?.reason || run.resourceWait?.reason : null,
      waitCode: status === "memory" ? child?.resourceWait?.code : null,
      lastActivity: activity("Run ended", run.finishedAt) || activity(resourceWaitLabel(child?.resourceWait?.reason || run.resourceWait?.reason, child?.resourceWait?.code), child?.resourceWait?.at || run.resourceWait?.at) ||
        activity("Contribution recorded", child?.contributions?.at(-1)?.created) ||
        activity("Run started", run.startedAt) || activity("Run queued", run.createdAt),
    });
  }
  for (const skill of skills.values()) {
    if (!skill.enabled || (!skill.schedule && !skill.sourceTrigger?.enabled)) continue;
    const next = [skill.schedule ? skill.retryAt ?? skill.nextRunAt : null, skill.sourceTrigger?.enabled ? skill.sourceTrigger.nextPollAt : null]
      .map(date).filter(Boolean).sort()[0];
    const status = skill.scheduleError || (skill.sourceTrigger?.enabled && skill.sourceTrigger.lastError) ? "failed" : "scheduled";
    add("Room skill schedule", skill.id, status, {
      title: skill.name, owner: chatOwner(skill.conversationId, rooms.get(skill.roomId)?.ownerAgentId), conversationId: skill.conversationId,
      lastActivity: activity("Source check recorded", skill.sourceTrigger?.lastCheckedAt),
      nextCheckAt: next,
    });
  }

  for (const item of state.mcpConnectors?.pending || []) {
    const status = item.status === "waiting" ? (approvalExpired(item, now) ? "expired" : "approval")
      : item.status === "awaiting-external-approval" ? "externalApproval"
      : ["running", "unknown"].includes(item.status) ? item.status : null;
    if (!status) continue;
    const server = text(item.serverName, 70) || "Connector";
    const tool = text(item.tool, 60);
    add("Connector approval", item.id, status, {
      title: tool ? server + " · " + tool : server, owner: item.agentName || chatOwner(item.conversationId, item.agentId),
      conversationId: item.conversationId,
      lastActivity: (status === "unknown" ? activity("Unknown outcome recorded", item.decidedAt) : null) ||
        activity("Approval dispatch started", item.startedAt) || activity("Approval requested", item.created),
    });
  }

  const groups = Object.entries(sections).map(([id, rows]) => ({ id, total: totals[id], rows }));
  return {
    asOf: date(now),
    groups,
    scanWorker: {
      status: ["running", "stale", "stopped"].includes(scanRuntime?.status) ? scanRuntime.status : "unknown",
      lastHeartbeatAt: date(scanRuntime?.lastTickAt),
    },
  };
}

function createWorkOverview({ readState, scanRuntime = () => null, now = Date.now }) {
  return () => {
    const runtime = scanRuntime();
    const at = now();
    return readState(state => projectWorkOverview(state, { scanRuntime: runtime, now: at }));
  };
}

module.exports = { createWorkOverview, projectWorkOverview };
