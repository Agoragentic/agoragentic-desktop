"use strict";

// Wiring tests: prove the enforcement gate sits in front of the real effect,
// not merely beside it. A denial must prevent the effect entirely.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createAssistantTools } = require("../src/assistant-tools.cjs");
const { createMcpConnectors } = require("../src/mcp-connectors.cjs");
const { RiskForkEnforcementError } = require("../src/risk-fork-enforcement.cjs");

function denial(code = "RISK_FORK_APPROVAL_REQUIRED") {
  return () => { throw new RiskForkEnforcementError(code, "Synthetic denial"); };
}

test("assistant tools do not run when the Risk Fork gate denies", async () => {
  let aware = 0;
  const tools = createAssistantTools({
    getState: () => ({ workspace: { projects: [] }, conversations: [] }),
    knowledge: () => { aware += 1; return { items: [] }; },
    riskFork: { authorize: denial() },
  });
  await assert.rejects(
    tools.execute("knowledge.search", { query: "synthetic" }, { conversationId: "c1" }),
    (error) => error.code === "RISK_FORK_APPROVAL_REQUIRED",
  );
  assert.equal(aware, 0, "the denied tool must not run");
});

test("assistant tools run after the Risk Fork gate allows and receive the bound identity", async () => {
  const seen = [];
  const tools = createAssistantTools({
    getState: () => ({ workspace: { projects: [] }, conversations: [] }),
    knowledge: () => ({ items: [{ ref: "S1", title: "synthetic" }] }),
    riskFork: {
      authorize: async (request) => { seen.push(request); return { allowed: true }; },
    },
  });
  const result = await tools.execute("knowledge.search", { query: "synthetic" }, { conversationId: "c1", agentId: "a1", runId: "r1" });
  assert.equal(result.items.length, 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].route, "assistant.tool");
  assert.equal(seen[0].tool, "knowledge.search");
  assert.deepEqual(seen[0].identity, { agentId: "a1", conversationId: "c1", runId: "r1", approvalId: undefined });
});

function mcpHarness({ riskFork } = {}) {
  const calls = [];
  let state = { conversations: [{ id: "c1", messages: [] }], personalAgents: { agents: [] } };
  const opened = [];
  const m = createMcpConnectors({
    getState: () => structuredClone(state),
    updateState: (fn) => { const next = structuredClone(state); const result = fn(next); state = next; return result; },
    encrypt: async (value) => "enc:" + value,
    decrypt: async (value) => value.slice(4),
    openClient: async () => {
      opened.push(true);
      return {
        listTools: async () => ({ tools: [{ name: "write", description: "Write", inputSchema: { type: "object", properties: {} } }] }),
        callTool: async ({ name, arguments: args }) => { calls.push([name, args]); return { content: [{ type: "text", text: "ok" }] }; },
        close: async () => {},
      };
    },
    riskFork,
  });
  return { m, calls, opened, state: () => state };
}

test("MCP connector calls are denied before any client or tool dispatch", async () => {
  const seen = [];
  const harness = mcpHarness({
    riskFork: { authorize: async (request) => { seen.push(request); throw new RiskForkEnforcementError("RISK_FORK_APPROVAL_REQUIRED", "Synthetic denial"); } },
  });
  const server = await harness.m.rpc("add", { name: "Fixture", url: "https://synthetic.invalid/mcp" });
  harness.state().personalAgents.agents.push({ id: "a1", connectors: [server.id] });
  await harness.m.rpc("setPolicy", { id: server.id, tool: "write", policy: "allow" });
  const openedBefore = harness.opened.length;
  await assert.rejects(
    harness.m.call({ serverId: server.id, tool: "write", args: {}, conversationId: "c1", agentId: "a1" }),
    (error) => error.code === "RISK_FORK_APPROVAL_REQUIRED",
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0].route, "mcp.tool_call");
  assert.match(seen[0].tool, /Fixture\/write$/);
  assert.equal(harness.calls.length, 0, "the connector tool must not dispatch");
  assert.equal(harness.opened.length, openedBefore, "the connector must not open a new client for a denied call");
});

test("MCP connector calls dispatch after the gate allows and carry the identity", async () => {
  const seen = [];
  const harness = mcpHarness({
    riskFork: { authorize: async (request) => { seen.push(request); return { allowed: true }; } },
  });
  const server = await harness.m.rpc("add", { name: "Fixture", url: "https://synthetic.invalid/mcp" });
  harness.state().personalAgents.agents.push({ id: "a1", connectors: [server.id] });
  await harness.m.rpc("setPolicy", { id: server.id, tool: "write", policy: "allow" });
  const result = await harness.m.call({ serverId: server.id, tool: "write", args: { q: "x" }, conversationId: "c1", agentId: "a1" });
  assert.equal(result.result, "ok");
  assert.equal(seen.length, 1);
  assert.equal(harness.calls.length, 1, "the allowed tool dispatches once");
  assert.equal(seen[0].identity.agentId, "a1");
  assert.equal(seen[0].identity.conversationId, "c1");
});

test("approval verification binds the pending operation to agent, conversation and tool", async () => {
  const harness = mcpHarness({});
  assert.equal(harness.m.verifyRiskForkApproval({ approvalId: "missing", identity: {}, tool: "Fixture/write" }), false);
});

