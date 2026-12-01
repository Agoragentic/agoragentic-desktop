"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const workflow = require("../src/room-workflow.cjs");
const roster = [{ id: "researcher", name: "Researcher" }, { id: "planner", name: "Planner" }, { id: "writer", name: "Writer" }];

test("normalizes workflow to room roster and safe tools and steps", () => {
  const value = workflow.normalizeWorkflow({ agentIds: ["planner", "missing", "planner"], leadId: "missing", tools: ["shell", "evidence-index"], steps: ["review", "unknown"] }, roster);
  assert.deepEqual(value, { agentIds: ["planner"], leadId: "planner", tools: ["evidence-index"], steps: ["contribute", "review", "synthesize"] });
});

test("proposes agents, tools and review from confirmed feedback", () => {
  const result = workflow.proposeWorkflow({ current: workflow.defaultWorkflow(roster), roster, feedback: [{ original: "Draft a short update.", approved: "Review the sources and confirm the owner.", sourceChanged: true, contributions: [{ agentId: "planner", content: "Owner evidence and next action" }] }] });
  assert.deepEqual(result.agentIds, ["planner", "researcher", "writer"]);
  assert.deepEqual(result.tools.sort(), ["evidence-index", "source-changes", "source-excerpts"]);
  assert.ok(result.steps.includes("review"));
});

test("workflow tools produce bounded auditable records", () => {
  const result = workflow.workflowToolOutput("evidence-index", [{ key: "a", version: "v1", provider: "gmail", label: "Mail", excerpt: "private" }]);
  assert.equal(result.records[0].index, 1); assert.equal(result.records[0].excerpt, undefined); assert.match(result.summary, /1 evidence/);
});

test("replay runs the same workflow primitives with frozen evidence and no approved answer", async () => {
  const seen = []; let count = 0;
  const result = await workflow.replayWorkflow({ workflow: { agentIds: ["researcher", "planner"], leadId: "planner", tools: ["source-excerpts"], steps: ["contribute", "review", "synthesize"] }, roster, objective: "Prepare a handoff", method: "Lead method", memberMethod: "Member method", room: "Launch", participants: ["Researcher", "Planner"], documents: [{title:"Brief",body:"body"}], snapshots: [{ key: "a", version: "v1", provider: "notion", label: "Plan", excerpt: "owner pending" }], generate: async messages => { seen.push(messages); count++; return `reply-${count}`; } });
  assert.equal(result.contributions.length, 2); assert.equal(result.review, "reply-3"); assert.equal(result.synthesis, "reply-4");
  assert.ok(seen.every(messages => !JSON.stringify(messages).includes("approved"))); assert.equal(result.toolOutputs[0].records[0].excerpt, "owner pending");
  assert.match(seen[0][0].content,/Member method/); assert.match(seen[0][1].content,/Launch/);
  assert.match(seen[3][0].content,/Lead method/); assert.match(seen[3][1].content,/Researcher/);
});
test("candidate replay reuses frozen peer advice without contacting a peer", async () => {
  const run = async () => {
    const prompts=[];
    const result=await workflow.replayWorkflow({workflow:{agentIds:["researcher","planner"],leadId:"planner",tools:["source-excerpts"],steps:["contribute","review","synthesize"]},roster,objective:"Prepare a handoff",room:"Launch",snapshots:[{key:"a",version:"v1",provider:"notion",label:"Plan",excerpt:"owner pending"}],peerAdvice:"Frozen recommendation",generate:async messages=>{prompts.push(JSON.stringify(messages));return "stable response";}});
    return {result,prompts};
  };
  const baseline=await run(),candidate=await run();
  assert.deepEqual(candidate.prompts,baseline.prompts);
  assert.ok(candidate.prompts.some(prompt=>prompt.includes("Frozen recommendation")));
});
