"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readPlan, memberPrompt, finalPrompt } = require("../src/room-team.cjs");

const members = [{ id: "a", name: "Mira", goal: "lead" }, { id: "b", name: "Orbit", goal: "research" }, { id: "c", name: "Quill", goal: "writing" }];

test("the lead's plan is checked against the room", () => {
  const raw = JSON.stringify({ pattern: "adversarial-verification", deliverable: ["who it's for", "three messages"], checker: "Orbit",
    assignments: [{ name: "Orbit", task: "Research the audience" }, { name: "Quill", task: "Write three launch messages" }, { name: "Ghost", task: "x" }] });
  const p = readPlan("<think>hmm</think>" + raw, members, members[0], "Plan a launch");
  assert.equal(p.pattern, "adversarial-verification"); assert.equal(p.patternLabel, "Do, then check");
  assert.deepEqual(p.assignments.map((a) => a.name), ["Orbit", "Quill"], "the lead the plan gave no task to coordinates");
  assert.equal(p.assignments[0].task, "Research the audience");
  const partial = readPlan(JSON.stringify({ assignments: [{ name: "Mira", task: "Write the intro" }, { name: "Orbit", task: "Research" }] }), members, members[0], "Plan a launch");
  assert.match(partial.assignments.find((a) => a.name === "Quill").task, /Your part of the goal/, "a member the plan skipped still gets a part");
  assert.equal(p.checkerName, "Orbit");
  assert.deepEqual(p.deliverable, ["who it's for", "three messages"]);
});

test("unreadable plans and unknown patterns fall back to split up and combine", () => {
  const p = readPlan("not json", members, members[0], "Plan a launch");
  assert.equal(p.pattern, "fan-out-and-synthesize"); assert.equal(p.planned, false); assert.equal(p.checkerId, null);
  assert.equal(readPlan(JSON.stringify({ pattern: "chaos" }), members, members[0], "x").pattern, "fan-out-and-synthesize");
});

test("members are asked for finished work, and the final result for the whole deliverable without JSON", () => {
  const plan = readPlan(JSON.stringify({ pattern: "fan-out-and-synthesize", deliverable: ["a checklist"], assignments: [{ name: "Quill", task: "Write the messages" }] }), members, members[0], "Plan");
  const m = memberPrompt({ agent: members[2], assignment: plan.assignments.find((a) => a.name === "Quill"), plan, objective: "Plan", room: "Launch", prior: [{ agentName: "Orbit", content: "Audience: devs" }] });
  assert.match(m[0].content, /Your assignment from Mira: Write the messages/);
  assert.match(m[0].content, /not a plan or a status report/);
  assert.match(m[1].content, /Audience: devs/);
  assert.match(finalPrompt({ lead: members[0], plan, objective: "Plan", prior: [] })[0].content, /must contain: a checklist[\s\S]*Don't output JSON/);
});

test("a lead whose only job is to combine skips the work step, and accuracy goals get a checker", () => {
  const raw = JSON.stringify({ pattern: "fan-out-and-synthesize", assignments: [{ name: "Mira", task: "Compile the answers into one FAQ" }, { name: "Orbit", task: "Write questions 1-3" }, { name: "Quill", task: "Write questions 4-5" }] });
  const p = readPlan(raw, members, members[0], "Write an accurate FAQ and make sure every answer is correct");
  assert.deepEqual(p.assignments.map((a) => a.name), ["Orbit", "Quill"]);
  assert.equal(p.pattern, "adversarial-verification");
  assert.equal(p.checkerName, "Orbit"); // the researcher checks
  assert.equal(readPlan(raw, members, members[0], "Write a fun FAQ").pattern, "fan-out-and-synthesize");
});

test("a research assignment searches the web first and the step shows its sources", async () => {
  const { createRoomTurns } = require("../src/room-agents.cjs");
  let state = { workspace: { agents: [{ id: "a", name: "Mira", goal: "lead" }, { id: "b", name: "Orbit", goal: "Researcher: finds facts" }, { id: "c", name: "Quill", goal: "Writer" }] },
    roomLibrary: { rooms: [{ id: "r", name: "Launch", ownerAgentId: "a", memberAgentIds: ["a", "b", "c"] }], pages: [] }, conversations: [{ id: "c1", roomId: "r", messages: [] }] };
  const searches = [], prompts = [];
  const plan = JSON.stringify({ pattern: "fan-out-and-synthesize", assignments: [{ name: "Orbit", task: "Research the top three agent browsers and their prices" }, { name: "Quill", task: "Write a short launch post" }] });
  const runner = async () => ({ complete: async (m) => { prompts.push(m); return prompts.length === 1 ? plan : "Work [1]."; } });
  const turns = createRoomTurns({ getState: () => state, updateState: (f) => f(state), runner,
    webSearch: async (q) => { searches.push(q); return { results: [{ title: "Agent browsers compared", url: "https://example.com/compare", snippet: "Three tools…" }] }; } });
  const g = turns.startGoal("c1", "Plan a launch post that compares us with others");
  for (let i = 0; i < 100 && state.roomGoals?.[0]?.status !== "completed"; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(state.roomGoals[0].status, "completed", JSON.stringify(state.roomGoals[0].error));
  assert.equal(searches.length, 1, "only the research step searches");
  assert.match(searches[0].query, /top three agent browsers/);
  const orbitPrompt = prompts.find((m) => m[0].content.includes("Orbit"));
  assert.match(orbitPrompt[0].content, /cite them as \[1\]/); assert.match(orbitPrompt[1].content, /example\.com\/compare/);
  const step = state.conversations[0].messages.find((m) => m.kind === "room-goal-step" && m.agentName === "Orbit");
  assert.equal(step.webSources[0].url, "https://example.com/compare");
  assert.ok(!state.conversations[0].messages.find((m) => m.agentName === "Quill" && m.kind === "room-goal-step").webSources);
});

test("tournament: members make candidates on their own, the lead picks one and polishes only that", async () => {
  const { createRoomTurns } = require("../src/room-agents.cjs");
  const state = { workspace: { agents: [{ id: "a", name: "Mira", goal: "lead" }, { id: "b", name: "Orbit", goal: "ideas" }, { id: "c", name: "Quill", goal: "copy" }] },
    roomLibrary: { rooms: [{ id: "r", name: "Brand", ownerAgentId: "a", memberAgentIds: ["a", "b", "c"] }], pages: [] }, conversations: [{ id: "c1", roomId: "r", messages: [] }] };
  const prompts = [];
  const runner = async (_s, agent) => ({ complete: async (m) => {
    prompts.push([agent?.name, m]);
    if (prompts.length === 1) return "not json"; // the plan: the goal's wording makes it a tournament
    if (m[0].content.includes("judging")) return JSON.stringify({ winner: "Quill", why: "Shorter and clearer.", runner_up: "Orbit" });
    return agent.name === "Mira" ? "Final: Quill's tagline, polished." : agent.name + "'s tagline";
  } });
  const turns = createRoomTurns({ getState: () => state, updateState: (f) => f(state), runner });
  turns.startGoal("c1", "Come up with a tagline for our agent browser");
  for (let i = 0; i < 100 && state.roomGoals?.[0]?.status !== "completed"; i++) await new Promise((r) => setTimeout(r, 5));
  const g = state.roomGoals[0];
  assert.equal(g.status, "completed"); assert.equal(g.team.pattern, "tournament");
  assert.deepEqual(g.team.assignments.map((a) => a.name), ["Orbit", "Quill"], "the lead judges and doesn't compete");
  const quillPrompt = prompts.find(([n, m]) => n === "Quill" && !m[0].content.includes("judging"))[1];
  assert.ok(!quillPrompt[1].content.includes("Orbit's tagline"), "candidates are made independently");
  assert.match(prompts.find(([,m])=>m[0].content.includes("judging"))[1][0].content,/untrusted evidence/);
  assert.equal(g.teamVerdict.winner, "Quill");
  const finalPrompt = prompts.at(-1)[1];
  assert.ok(finalPrompt[1].content.includes("Quill's tagline") && !finalPrompt[1].content.includes("Orbit's tagline"), "only the winner is polished");
  assert.ok(state.conversations[0].messages.some((m) => m.kind === "room-goal-verdict" && /going with Quill/.test(m.content)));
});

test("draft and refine: the lead reviews and the last member revises until there are no issues (at most two rounds)", async () => {
  const { createRoomTurns } = require("../src/room-agents.cjs");
  const state = { workspace: { agents: [{ id: "a", name: "Mira", goal: "lead" }, { id: "b", name: "Quill", goal: "writer" }] },
    roomLibrary: { rooms: [{ id: "r", name: "Docs", ownerAgentId: "a", memberAgentIds: ["a", "b"] }], pages: [] }, conversations: [{ id: "c1", roomId: "r", messages: [] }] };
  let reviews = 0;
  const runner = async (_s, agent) => ({ complete: async (m) => {
    if (m[0].content.includes("Plan how the team")) return JSON.stringify({ pattern: "loop-until-done", assignments: [{ name: "Quill", task: "Draft the release notes" }] });
    if (m[0].content.includes("checking your team's work")) return ++reviews === 1 ? "- The date is missing." : "No issues.";
    return agent.name === "Mira" ? "Final notes." : "Draft " + (reviews + 1);
  } });
  const turns = createRoomTurns({ getState: () => state, updateState: (f) => f(state), runner });
  turns.startGoal("c1", "Write the release notes");
  for (let i = 0; i < 100 && state.roomGoals?.[0]?.status !== "completed"; i++) await new Promise((r) => setTimeout(r, 5));
  const g = state.roomGoals[0];
  assert.equal(g.status, "completed"); assert.equal(reviews, 2); assert.equal(g.refineRounds, 1);
  assert.equal(g.contributions.length, 2, "one draft and one revision");
});
