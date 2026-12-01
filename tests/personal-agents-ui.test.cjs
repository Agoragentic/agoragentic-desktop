"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

test("agent cards summarize memory, tools, connectors and the daily task", async () => {
  const { agentSummary } = await import("../ui/personal-agents.js");
  assert.equal(agentSummary({ memory: [{}], tools: ["a", "b"], connectors: [] }), "1 memory · 2 tools");
  assert.match(agentSummary({ memory: [], tools: [], connectors: ["x"], task: { enabled: true, hour: 9 } }), /^No memories yet · 0 tools · 1 connector · daily at /);
});
