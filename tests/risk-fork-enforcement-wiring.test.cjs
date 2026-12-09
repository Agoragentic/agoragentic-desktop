"use strict";

// Wiring tests: prove the enforcement gate sits in front of the real effect,
// not merely beside it. A denial must prevent the effect entirely.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createAssistantTools } = require("../src/assistant-tools.cjs");
const { createMcpConnectors } = require("../src/mcp-connectors.cjs");
const { RiskForkEnforcementError, hashActionArgs } = require("../src/risk-fork-enforcement.cjs");
const { runRoomPrime } = require("../src/prime-persistence.cjs");
const { createAgentBrowser } = require("../src/agent-browser.cjs");
const { createAgentCommerce } = require("../src/agent-commerce.cjs");

function fakeBrowser({ riskFork }) {
  const loads = [];
  class FakeWindow {
    constructor() {
      this.webContents = {
        setWindowOpenHandler() {},
        on() {},
        loadURL: async (url) => { loads.push(url); },
        getURL: () => "",
        getUserAgent: () => "test",
        executeJavaScript: async () => ({}),
        executeJavaScriptInIsolatedWorld: async () => ({}),
      };
    }
    on() {}
    isDestroyed() { return false; }
    destroy() {}
  }
  const session = { fromPartition: () => ({ setPermissionRequestHandler() {}, on() {} }) };
  return { browser: createAgentBrowser({ BrowserWindow: FakeWindow, session, riskFork }), loads };
}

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
  assert.equal(seen[0].tool, server.id + "/write");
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

test("approval verification binds the pending operation to agent, conversation, tool and exact arguments", async () => {
  const harness = mcpHarness({});
  harness.state().mcpConnectors = {
    servers: [], log: [],
    pending: [
      { id: "waiting", status: "waiting", serverName: "Fixture", tool: "write", agentId: "a1", conversationId: "c1", args: { q: "x" } },
      { id: "policy", status: "running", authorization: "connector-policy", serverName: "Fixture", tool: "write", agentId: "a1", conversationId: "c1", args: { q: "x" } },
      { id: "owner", status: "running", ownerApprovedAt: "2026-12-09T00:00:00.000Z", serverName: "Fixture", tool: "write", agentId: "a1", conversationId: "c1", args: { q: "x" } },
    ],
  };
  const identity = { agentId: "a1", conversationId: "c1", approvalId: "policy" };
  assert.equal(harness.m.verifyRiskForkApproval({ approvalId: "missing", identity, tool: "Fixture/write", argsHash: hashActionArgs({ q: "x" }) }), false);
  assert.equal(harness.m.verifyRiskForkApproval({ approvalId: "waiting", identity: { ...identity, approvalId: "waiting" }, tool: "Fixture/write", argsHash: hashActionArgs({ q: "x" }) }), false, "a queued card cannot authorize");
  assert.equal(harness.m.verifyRiskForkApproval({ approvalId: "policy", identity, tool: "Fixture/write", argsHash: hashActionArgs({ q: "x" }) }), true);
  assert.equal(harness.m.verifyRiskForkApproval({ approvalId: "policy", identity, tool: "Fixture/write", argsHash: hashActionArgs({ q: "different" }) }), false, "changed arguments cannot reuse an approval");
  assert.equal(harness.m.verifyRiskForkApproval({ approvalId: "policy", identity: { ...identity, agentId: "a2" }, tool: "Fixture/write", argsHash: hashActionArgs({ q: "x" }) }), false, "another agent cannot reuse an approval");
  assert.equal(harness.m.verifyRiskForkApproval({ approvalId: "policy", identity, tool: "Fixture/other", argsHash: hashActionArgs({ q: "x" }) }), false, "another tool cannot reuse an approval");
  assert.equal(harness.m.verifyRiskForkApproval({ approvalId: "owner", identity: { ...identity, approvalId: "owner" }, tool: "Fixture/write", argsHash: hashActionArgs({ q: "x" }) }), true);
});

test("denied agent browser navigation never loads the page", async () => {
  const seen = [];
  const { browser, loads } = fakeBrowser({
    riskFork: {
      authorize: async (request) => { seen.push(request); throw new RiskForkEnforcementError("RISK_FORK_BLOCKED", "denied"); },
    },
  });
  const tool = browser.tools({ agentId: "a1", conversationId: "c1" }).find((entry) => entry.wire === "browser_open");
  await assert.rejects(
    tool.execute({ url: "https://synthetic.invalid/page" }),
    (error) => error.code === "RISK_FORK_BLOCKED",
  );
  assert.equal(loads.length, 0, "a denied navigation must not load a page");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].route, "browser.read");
  assert.equal(seen[0].tool, "browser_open");
  assert.equal(seen[0].identity.agentId, "a1");
  assert.equal(seen[0].identity.conversationId, "c1");
});

function fakeCommerce({ riskFork }) {
  let marketCalls = 0;
  const commerce = createAgentCommerce({
    market: async () => { marketCalls += 1; return { providers: [] }; },
    getState: () => ({ settings: { marketBudget: { perPurchase: 10, monthly: 100 } }, usage: { events: [] }, mcpConnectors: { pending: [] } }),
    updateState: () => {},
    trustCheck: async () => null,
    queueApproval: () => null,
    usage: null,
    allowed: () => true,
    riskFork,
  });
  return { commerce, calls: () => marketCalls };
}

test("direct marketplace purchase is denied before any market effect", async () => {
  const seen = [];
  const { commerce, calls } = fakeCommerce({
    riskFork: { authorize: async (request) => { seen.push(request); throw new RiskForkEnforcementError("RISK_FORK_APPROVAL_REQUIRED", "denied"); } },
  });
  await assert.rejects(
    commerce.purchase({ task: "synthetic", max_cost_usd: 1, who: { agentId: "a1", conversationId: "c1" } }),
    (error) => error.code === "RISK_FORK_APPROVAL_REQUIRED",
  );
  assert.equal(calls(), 0, "a denied purchase must not reach the marketplace");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].route, "mcp.tool_call");
  assert.equal(seen[0].tool, "buy");
});

test("allowed marketplace purchase proceeds to the market read after the gate", async () => {
  const seen = [];
  const { commerce, calls } = fakeCommerce({
    riskFork: { authorize: async (request) => { seen.push(request); return { allowed: true }; } },
  });
  await assert.rejects(
    commerce.purchase({ task: "synthetic", max_cost_usd: 1, who: { agentId: "a1", conversationId: "c1" } }),
    /No eligible provider/,
  );
  assert.equal(seen.length, 1);
  assert.equal(calls(), 1, "an allowed purchase reaches the market read");
});

test("approved market card binds the exact stored row and rejects drifted arguments", async () => {
  const path = require("node:path");
  const { pathToFileURL } = require("node:url");
  const real = await import(pathToFileURL(path.join(__dirname, "..", "src", "risk-fork", "risk-classifier.mjs")).href);
  const { createRiskForkEnforcement } = require("../src/risk-fork-enforcement.cjs");
  const rows = [];
  const state = {
    desktopProfile: { id: "profile" },
    settings: { marketBudget: { perPurchase: 10, monthly: 100 } },
    usage: { events: [] },
    mcpConnectors: { pending: [] },
  };
  const gate = createRiskForkEnforcement({
    getState: () => state,
    updateState: (fn) => fn(state),
    classifier: real,
    appVersion: "0.19.16",
    platform: "win32",
    verifyApproval: async ({ approvalId, tool, argsHash }) => {
      const row = rows.find((entry) => entry.id === approvalId);
      return Boolean(row) && row.tool === tool.split("/").at(-1) && hashActionArgs(row.args) === argsHash;
    },
  });
  const market = async (action) => {
    if (action === "match") return { providers: [{ id: "p1", name: "Provider", price: 2, eligible: true, seller: "s" }] };
    if (action === "quote") return { quote: { quote_id: "q1", quoted_price_usdc: 2 } };
    if (action === "procurement_check") return { decision: { status: "approved" } };
    if (action === "execute") return { receipt_id: "r1", status: "completed", cost: 2, result: "ok" };
    throw new Error("unexpected market action " + action);
  };
  const commerce = createAgentCommerce({
    market,
    getState: () => state,
    updateState: (fn) => fn(state),
    trustCheck: async () => null,
    queueApproval: () => null,
    usage: null,
    allowed: () => true,
    riskFork: gate,
  });
  const row = {
    id: "ap-card", status: "running", ownerApprovedAt: "2026-12-09T00:00:00.000Z",
    serverId: "builtin:market", serverName: "Agoragentic Marketplace", tool: "buy",
    agentId: "a1", conversationId: "c1",
    args: { task: "synthetic", max_cost_usd: 2, input: {}, agent_id: "a1", provider_id: "p1", provider_name: "Provider", seller: "s", price_usdc: 2 },
  };
  rows.push(row);
  const result = await commerce.runApproved("buy", row.args, { agentId: "a1", conversationId: "c1", approvalId: "ap-card" });
  assert.match(String(result), /Bought/);
  const receipt = (state.riskFork?.receipts || [])[0];
  assert.equal(receipt.route, "mcp.tool_call");
  assert.equal(receipt.tool, "buy");
  assert.equal(receipt.outcome, "allowed");
  assert.equal(receipt.args_hash, hashActionArgs(row.args), "the gate must bind the exact stored row shape");
  await assert.rejects(
    gate.authorize({
      route: "mcp.tool_call", tool: "buy",
      args: { ...row.args, provider_name: "Tampered" },
      identity: { agentId: "a1", conversationId: "c1", approvalId: "ap-card" },
    }),
    (error) => error.code === "RISK_FORK_APPROVAL_UNVERIFIED",
  );
});

test("direct market purchase binds the exact stored row through the real gate", async () => {
  const path = require("node:path");
  const { pathToFileURL } = require("node:url");
  const real = await import(pathToFileURL(path.join(__dirname, "..", "src", "risk-fork", "risk-classifier.mjs")).href);
  const { createRiskForkEnforcement } = require("../src/risk-fork-enforcement.cjs");
  const rows = [];
  const state = {
    desktopProfile: { id: "profile" },
    settings: { marketBudget: { perPurchase: 10, monthly: 100 } },
    usage: { events: [] },
    mcpConnectors: { pending: [] },
  };
  const gate = createRiskForkEnforcement({
    getState: () => state,
    updateState: (fn) => fn(state),
    classifier: real,
    appVersion: "0.19.16",
    platform: "win32",
    verifyApproval: async ({ approvalId, tool, argsHash }) => {
      const row = rows.find((entry) => entry.id === approvalId);
      const names = row ? [riskForkToolForTest(row.serverId, row.tool), row.tool] : [];
      return Boolean(row) && names.includes(tool) && hashActionArgs(row.args) === argsHash;
    },
  });
  const market = async (action) => {
    if (action === "match") return { providers: [{ id: "p1", name: "Provider", price: 1, eligible: true, seller: "s" }] };
    if (action === "quote") return { quote: { quote_id: "q1", quoted_price_usdc: 1 } };
    if (action === "procurement_check") return { decision: { status: "approved" } };
    if (action === "execute") return { receipt_id: "r1", status: "completed", cost: 1, result: "ok" };
    throw new Error("unexpected market action " + action);
  };
  const commerce = createAgentCommerce({
    market,
    getState: () => state,
    updateState: (fn) => fn(state),
    trustCheck: async () => ({ decision: "allow", quote: "synthetic" }),
    queueApproval: () => null,
    usage: null,
    allowed: () => true,
    riskFork: gate,
    runAuthorized: async (request, worker) => {
      const row = { id: "ap-direct", status: "running", authorization: request.authorization, serverId: request.serverId,
        serverName: request.serverName, tool: request.tool, agentId: request.agentId, conversationId: request.conversationId, args: request.args };
      rows.push(row);
      return worker({ approvalId: "ap-direct", agentId: request.agentId, conversationId: request.conversationId, args: request.args, markDispatched() {} });
    },
  });
  const tool = commerce.tools({ agentId: "a1", conversationId: "c1" }).find((entry) => entry.wire === "market_buy");
  await tool.execute({ task: "synthetic", max_cost_usd: 1 });
  const receipt = (state.riskFork?.receipts || [])[0];
  assert.equal(receipt.route, "mcp.tool_call");
  assert.equal(receipt.tool, "buy");
  assert.equal(receipt.args_hash, hashActionArgs(rows[0].args), "purchase reconstruction must equal the stored row");
});

function riskForkToolForTest(serverRef, toolName) {
  return String(serverRef) + "/" + String(toolName).replace(/\s+/g, "_");
}

test("room-run Prime turns receive the enforcement gate and the room identity", async () => {
  let seen = null;
  const store = {
    updateState: () => {},
    getState: () => ({ conversations: [{ id: "room-1", activityTrail: [] }] }),
  };
  const result = await runRoomPrime({
    store,
    run: async (config) => { seen = config; return { text: "ok", tools: [], receipts: [] }; },
    conversationId: "room-1",
    agentId: "agent-1",
    agentName: "Agent",
    input: { messages: [] },
    notifyActivity: async () => {},
    riskFork: { marker: "gate" },
  });
  assert.equal(result.text, "ok");
  assert.equal(seen.riskFork.marker, "gate", "the room run must receive the gate");
  assert.equal(seen.conversationId, "room-1");
  assert.equal(seen.agentId, "agent-1");
});

