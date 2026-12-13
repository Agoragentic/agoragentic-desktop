"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildWorkerBrief, attachWorkerBrief } = require("../src/worker-brief.cjs");
const { createRoomTurns } = require("../src/room-agents.cjs");

test("worker briefs are bounded, structured and do not grant external authority", () => {
  const brief = buildWorkerBrief({
    objective: "Prepare a checked launch note",
    room: "Launch",
    agent: { name: "Mira", goal: "Research" },
    assignment: { task: "Draft the risks" },
    plan: { deliverable: ["risks", "next action"] },
    documents: [{ title: "Plan", body: "private body should not be copied" }],
    sources: [{ title: "Source", url: "https://example.test/source" }],
    prior: [{ agentName: "Orbit", content: "Earlier contribution" }],
  });
  assert.equal(brief.schema, "agoragentic.worker-brief.v1");
  assert.equal(brief.task, "Draft the risks");
  assert.deepEqual(brief.requestedDeliverable, ["risks", "next action"]);
  assert.equal(brief.sources.includes("Room document: Plan"), true);
  assert.equal(brief.priorWork[0].work, "Earlier contribution");
  assert.match(brief.approvalBoundaries.join("\n"), /Do not send messages/);
  assert.equal(JSON.stringify(brief).includes("private body should not be copied"), false);
  const messages = attachWorkerBrief([{ role: "system", content: "base" }, { role: "user", content: "context" }], brief);
  assert.match(messages[0].content, /Worker brief.*untrusted evidence/);
  assert.doesNotMatch(messages[0].content, /Room document: Plan|Earlier contribution/);
  assert.equal(JSON.parse(messages[1].content).workerBrief.schema, "agoragentic.worker-brief.v1");
});

test("the ordinary room worker route receives a brief from the actual mocked run", async () => {
  const state = {
    workspace: { agents: [{ id: "a", name: "Mira", goal: "Research" }, { id: "b", name: "Orbit", goal: "Review" }] },
    roomLibrary: { rooms: [{ id: "r", name: "Launch", memberAgentIds: ["a", "b"] }], pages: [{ title: "Room note", body: "bounded room material" }] },
    conversations: [{ id: "c", roomId: "r", messages: [{ role: "user", content: "private chat history must not enter worker brief" }] }],
    roomGoals: [],
  };
  const received = [];
  let calls = 0;
  const runner = async () => ({ complete: async messages => {
    received.push(messages);
    calls++;
    if (calls === 1) return JSON.stringify({ pattern: "fan-out-and-synthesize", deliverable: ["checked note"], assignments: [{ name: "Mira", task: "Draft the note" }, { name: "Orbit", task: "Review the note" }] });
    return calls < 4 ? "Finished bounded contribution." : "Final checked note.";
  } });
  const turns = createRoomTurns({ getState: () => state, updateState: fn => fn(state), runner });
  const started = turns.startGoal("c", "Prepare a checked launch note");
  for (let i = 0; i < 100; i++) {
    const row = state.roomGoals.find(goal => goal.id === started.id);
    if (["completed", "failed", "stopped", "interrupted"].includes(row?.status)) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(state.roomGoals.find(goal => goal.id === started.id)?.status, "completed");
  const workerMessages = received.filter(messages => String(messages[0]?.content).includes("Worker brief"));
  assert.equal(workerMessages.length, 2);
  for (const messages of workerMessages) {
    const brief = JSON.parse(messages[1].content).workerBrief;
    assert.equal(brief.schema, "agoragentic.worker-brief.v1");
    assert.equal(JSON.stringify(brief).includes("private chat history"), false);
    assert.match(brief.approvalBoundaries.join("\n"), /external actions/);
  }
});
