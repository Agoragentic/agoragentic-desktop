"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createWorkOverview, projectWorkOverview } = require("../src/work-overview.cjs");

const base = Date.parse("2026-12-04T14:00:00Z");
const at = minutes => new Date(base + minutes * 60000).toISOString();
const group = (result, id) => result.groups.find(item => item.id === id);
const job = (result, id) => result.groups.flatMap(item => item.rows).find(row => row.id === id);

test("Work joins saved job identities, receipt activity, and real destination links", () => {
  const state = {
    settings: { model: "Unrelated current default" },
    conversations: [
      { id: "chat", agentId: "operator", messages: [
        { role: "assistant", scheduleId: "scheduled", scheduleRunId: "run", model: "Recorded Model", created: at(-6) },
        { role: "assistant", scheduleId: "scheduled", scheduleRunId: "different-run", model: "Wrong Model", created: at(-3) },
        { role: "assistant", goalId: "p1", content: "SECRET GOAL RESULT" },
      ] },
      { id: "room-chat", roomId: "room", messages: [] },
    ],
    personalAgents: { agents: [{ id: "operator", name: "Nova" }] },
    workspace: { agents: [{ id: "lead", name: "Room lead" }] },
    roomLibrary: { rooms: [{ id: "room", ownerAgentId: "lead" }] },
    chatSchedules: [
      { id: "scheduled", conversationId: "chat", enabled: true, prompt: "Morning brief",
        next: base + 60000, lastRun: { runId: "run", at: at(-7), result: "responded" } },
      { id: "active", conversationId: "chat", enabled: true, prompt: "Review inbox",
        next: base, lastRun: { runId: "waiting", at: at(-8), result: "waiting-memory", resourceWait: { at: at(-4), reason: "Game Mode reserves VRAM, private details" } } },
      { id: "paused", conversationId: "chat", enabled: false, prompt: "Quiet paused schedule" },
    ],
    agentScans: [
      { id: "sc", conversationId: "chat", agentId: "operator", prompt: "Public release notes", next: base + 60000,
        enabled: true, lastRun: { status: "partial", completedAt: at(-10) }, lastSuccessAt: at(-30), sources: [{ query: "SECRET SCAN QUERY" }] },
    ],
    primeGoals: [
      { id: "p1", goal: "Assemble report", status: "running", startedAt: base - 600000, checkpoint: { at: base - 180000 } },
      { id: "p2", goal: "Review alternate source", status: "failed", updatedAt: base - 600000 },
    ],
    roomSkills: [{ id: "skill", name: "Meeting digest", roomId: "room", conversationId: "room-chat", enabled: true, schedule: true, nextRunAt: base + 300000 }],
    roomSkillRuns: [{ id: "r1", skillId: "skill", roomGoalId: "child", conversationId: "room-chat", status: "running", startedAt: at(-12) }],
    roomGoals: [{ id: "child", status: "running", resourceWait: { at: at(-3), reason: "Game Mode reserves VRAM, private details" }, contributions: [{ model: "Observed Room Model", created: at(-2), content: "SECRET ROOM OUTPUT" }] }],
    mcpConnectors: { pending: [
      { id: "waiting", serverName: "Mail connector", tool: "draft", status: "waiting", agentName: "Nova", conversationId: "chat", created: at(-2), args: { body: "SECRET CONNECTOR ARGUMENTS" } },
      { id: "unknown", serverName: "Wallet", tool: "pay", status: "unknown", conversationId: "missing", created: at(-5), decidedAt: at(-1), error: "SECRET ERROR" },
      { id: "closed", serverName: "Old tool", tool: "read", status: "completed", conversationId: "chat", created: at(-3) },
      { id: "external", serverName: "Wallet", tool: "request", status: "awaiting-external-approval", conversationId: "chat", created: at(-4), startedAt: at(-3) },
    ] },
  };
  let selections = 0;
  const overview = createWorkOverview({
    readState: select => { selections++; return select(state); },
    scanRuntime: () => ({ status: "stale", lastTickAt: at(-1), other: "SECRET RUNTIME DATA" }),
    now: () => base,
  });
  const result = overview();
  assert.equal(selections, 1);
  assert.deepEqual(job(result, "Chat schedule/scheduled"), {
    id: "Chat schedule/scheduled", kind: "Chat schedule", title: "Morning brief", status: "Scheduled", owner: "Nova",
    model: "Recorded Model", lastActivity: { at: at(-6), label: "Run receipt recorded" },
    nextCheckAt: at(1), conversationId: "chat", goalId: null,
  });
  assert.equal(job(result, "Chat schedule/active").status, "Waiting for Game Mode headroom");
  assert.equal(job(result, "Chat schedule/active").lastActivity.label, "Waiting for Game Mode headroom");
  assert.ok(!JSON.stringify(result).includes("private details"));
  assert.equal(job(result, "Chat schedule/active").nextCheckAt, null);
  assert.equal(job(result, "Chat schedule/active").model, null);
  assert.equal(job(result, "Chat schedule/paused"), undefined);
  assert.equal(job(result, "Source scan/sc").status, "Partial check");
  assert.equal(job(result, "Source scan/sc").lastActivity.at, at(-10));
  assert.equal(result.scanWorker.lastHeartbeatAt, at(-1));
  assert.equal(result.scanWorker.status, "stale");
  assert.equal(job(result, "Prime goal/p1").conversationId, "chat");
  assert.equal(job(result, "Prime goal/p2").goalId, "p2");
  assert.equal(job(result, "Room skill run/r1").owner, "Room lead");
  assert.equal(job(result, "Room skill run/r1").model, "Observed Room Model");
  assert.equal(job(result, "Room skill run/r1").status, "Waiting for Game Mode headroom");
  assert.equal(job(result, "Room skill schedule/skill").nextCheckAt, at(5));
  assert.equal(job(result, "Connector approval/waiting").status, "Needs your approval");
  assert.equal(job(result, "Connector approval/external").status, "Waiting for external approval");
  assert.equal(job(result, "Connector approval/unknown").conversationId, null);
  assert.equal(job(result, "Connector approval/closed"), undefined);
  assert.doesNotMatch(JSON.stringify(result), /SECRET|Wrong Model|Unrelated current default/);
});

test("finished skill runs retain their outcome even with a saved resource wait", () => {
  for (const [status, label] of [["failed", "Failed"], ["interrupted", "Interrupted"]]) {
    for (const childStatus of [status, "running"]) {
      const resourceWait = { at: at(-3), reason: "Game Mode reserves VRAM" };
      const view = projectWorkOverview({
        roomSkillRuns: [{ id: "r1", roomGoalId: "child", status, resourceWait, finishedAt: at(-1) }],
        roomGoals: [{ id: "child", status: childStatus, resourceWait }],
      }, { now: base });
      const row = job(view, "Room skill run/r1");
      assert.equal(row.status, label);
      assert.equal(row.lastActivity.at, at(-1));
    }
  }
});

test("each Work group stays bounded independently and reports omitted rows", () => {
  const rows = (kind, fn) => Array.from({ length: 28 }, (_, i) => fn(kind + "-" + i, i));
  const state = {
    chatSchedules: rows("future", (id, i) => ({ id, enabled: true, next: base + i * 60000 })),
    roomSkillRuns: rows("active", (id, i) => ({ id, status: "running", startedAt: at(-i) })),
    mcpConnectors: { pending: rows("review", (id, i) => ({ id, status: "unknown", created: at(-i) })) },
  };
  const result = projectWorkOverview(state, { now: base });
  for (const id of ["attention", "active", "scheduled"]) {
    assert.equal(group(result, id).total, 28);
    assert.equal(group(result, id).rows.length, 20);
  }
  assert.equal(group(result, "scheduled").rows[0].id, "Chat schedule/future-0");
  assert.equal(group(result, "attention").rows[0].id, "Connector approval/review-0");
  assert.deepEqual(result.scanWorker, { status: "unknown", lastHeartbeatAt: null });
});

test("a verified goal's running routine does not duplicate the same active goal", () => {
  const result = projectWorkOverview({
    primeGoals: [
      { id: "verified", goal: "Daily brief", status: "complete" },
      { id: "current", goal: "Daily brief", status: "running", scheduleRunId: "current-run" },
    ],
    goalRoutines: [{ id: "routine", goalId: "verified", enabled: true, nextRunAt: base + 60000,
      lastRun: { id: "current-run", status: "running", startedAt: at(-4) } }],
    mcpConnectors: { pending: [{ id: "expired", status: "waiting", created: at(-24 * 60) }] },
  }, { now: base });
  assert.deepEqual(group(result, "active").rows.map(row => row.id), ["Goal routine/routine"]);
  assert.equal(job(result, "Goal routine/routine").goalId, "current");
  assert.equal(job(result, "Connector approval/expired").status, "Approval expired");
});
