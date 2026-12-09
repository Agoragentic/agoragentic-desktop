"use strict";

// Provider-free tests for local Risk Fork enforcement in Desktop.
// These exercise the real vendored deterministic classifier, decision binding,
// approval binding, replay/expiry/identity refusal, receipts, and critical-guard
// mutations that must make enforcement scenarios fail.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const MODULE_PATH = path.join(__dirname, "..", "src", "risk-fork-enforcement.cjs");
const CLASSIFIER_PATH = path.join(__dirname, "..", "src", "risk-fork", "risk-classifier.mjs");
const { hashActionArgs } = require(MODULE_PATH);

let realClassifier;

test("load the real vendored classifier", async () => {
  realClassifier = await import(pathToFileURL(CLASSIFIER_PATH).href);
  assert.equal(typeof realClassifier.classifyRisk, "function");
  assert.equal(typeof realClassifier.verifyRiskDecision, "function");
});

function harness({ classifier, policy, verifyApproval, now = () => Date.now(), appVersion = "0.19.16" } = {}) {
  const state = {
    desktopProfile: { id: "profile-test", schema: 1, backgroundOnClose: false },
    ...(policy ? { riskFork: { policy } } : {}),
  };
  const enforcement = require(MODULE_PATH).createRiskForkEnforcement({
    getState: () => state,
    updateState: (fn) => { fn(state); },
    now,
    appVersion,
    platform: "win32",
    classifier: classifier || realClassifier,
    verifyApproval,
  });
  return { enforcement, state };
}

const identity = Object.freeze({
  agentId: "agent-1",
  conversationId: "conversation-1",
  runId: "run-1",
});

function codeOf(fn) {
  try { fn(); } catch (error) { return error.code; }
  return null;
}

test("low and elevated agent routes are allowed with bound receipts", async () => {
  const { enforcement, state } = harness();
  const low = await enforcement.authorize({ route: "agent.tool", tool: "plan.premortem", args: { plan: "x" }, identity });
  assert.equal(low.allowed, true);
  assert.equal(low.level, "LOW");
  assert.match(low.argsHash, /^sha256:[a-f0-9]{64}$/);
  assert.equal(low.receipt.outcome, "allowed");
  assert.equal(state.riskFork.receipts.length, 1);

  const elevated = await enforcement.authorize({ route: "agent.tool", tool: "knowledge.search", args: { query: "q" }, identity });
  assert.equal(elevated.allowed, true);
  assert.equal(elevated.level, "ELEVATED");
  assert.equal(state.riskFork.receipts.length, 2);

  const navigation = await enforcement.authorize({
    route: "browser.read", tool: "browser_open", args: { url: "https://synthetic.invalid" }, identity,
  });
  assert.equal(navigation.allowed, true);
  assert.equal(navigation.level, "ELEVATED");
});

test("high effects require a verified bound approval", async () => {
  const { enforcement } = harness();
  await assert.rejects(
    enforcement.authorize({
      route: "mcp.tool_call", tool: "docs/search", args: { q: "x" },
      identity, mcp: { serverRef: "server-1", trust: "unknown" },
    }),
    (error) => error.code === "RISK_FORK_APPROVAL_REQUIRED" && error.level === "HIGH",
  );
});

test("approval binding is verified and unverifiable approvals fail closed", async () => {
  const { enforcement } = harness({ verifyApproval: async ({ approvalId, argsHash }) => approvalId === "approval-ok" && argsHash.startsWith("sha256:") });
  const allowed = await enforcement.authorize({
    route: "mcp.tool_call", tool: "docs/search", args: { q: "x" },
    identity: { ...identity, approvalId: "approval-ok" },
    mcp: { serverRef: "server-1", trust: "unknown" },
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.level, "HIGH");

  const denied = await enforcement.authorize({
    route: "mcp.tool_call", tool: "docs/search", args: { q: "x" },
    identity: { ...identity, approvalId: "approval-other" },
    mcp: { serverRef: "server-1", trust: "unknown" },
  }).catch((error) => error);
  assert.equal(denied.code, "RISK_FORK_APPROVAL_UNVERIFIED");
});

test("unknown routes, unknown tools, malformed args and missing identity fail closed", async () => {
  const { enforcement } = harness();
  await assert.rejects(enforcement.authorize({ route: "shell.unbounded", tool: "x", args: {}, identity }),
    (error) => error.code === "RISK_FORK_UNKNOWN_ROUTE");
  await assert.rejects(enforcement.authorize({ route: "agent.tool", tool: "made.up.tool", args: {}, identity }),
    (error) => error.code === "RISK_FORK_UNKNOWN_ROUTE");
  const circular = {}; circular.self = circular;
  await assert.rejects(enforcement.authorize({ route: "agent.tool", tool: "knowledge.search", args: circular, identity }),
    (error) => error.code === "RISK_FORK_MALFORMED_INPUT");
  await assert.rejects(enforcement.authorize({ route: "agent.tool", tool: "knowledge.search", args: {}, identity: {} }),
    (error) => error.code === "RISK_FORK_IDENTITY_REQUIRED");
});

test("irreversible decisions are denied even when signed by the classifier", async () => {
  const irreversible = realClassifier.classifyRisk({
    request_id: "run-1",
    tool_name: "knowledge.search",
    capabilities: { communication: true },
    tool_annotations: {},
    owner_policy: { deny_irreversible: true },
  });
  const stub = {
    classifyRisk: () => irreversible,
    verifyRiskDecision: (decision) => realClassifier.verifyRiskDecision(decision),
  };
  const { enforcement } = harness({ classifier: stub });
  await assert.rejects(
    enforcement.authorize({ route: "agent.tool", tool: "knowledge.search", args: {}, identity }),
    (error) => error.code === "RISK_FORK_BLOCKED" && error.level === "IRREVERSIBLE",
  );
});

test("stale decisions are refused", async () => {
  const clock = () => new Date("2026-12-01T00:00:00.000Z");
  const stale = realClassifier.classifyRisk({
    request_id: "run-1",
    tool_name: "knowledge.search",
    capabilities: { filesystem_read: true },
    tool_annotations: {},
    owner_policy: { deny_irreversible: true },
  }, { clock });
  const classifier = {
    classifyRisk: () => stale,
    verifyRiskDecision: (decision) => realClassifier.verifyRiskDecision(decision),
  };
  const { enforcement } = harness({
    classifier,
    now: () => Date.parse("2026-12-01T01:00:00.000Z"),
  });
  await assert.rejects(
    enforcement.authorize({ route: "agent.tool", tool: "knowledge.search", args: {}, identity }),
    (error) => error.code === "RISK_FORK_DECISION_EXPIRED",
  );
});

test("replay of a decision is refused", async () => {
  const frozen = Date.parse("2026-12-01T00:00:00.000Z");
  const { enforcement } = harness({
    now: () => frozen,
    verifyApproval: async () => true,
  });
  const input = {
    route: "mcp.tool_call", tool: "docs/search", args: { q: "x" },
    identity: { ...identity, approvalId: "approval-ok" },
    mcp: { serverRef: "server-1", trust: "unknown" },
  };
  const first = await enforcement.authorize(input);
  assert.equal(first.allowed, true);
  await assert.rejects(enforcement.authorize(input), (error) => error.code === "RISK_FORK_REPLAY");
});

test("observe mode records without blocking; enforce mode is the default and reported", async () => {
  const observed = harness({ policy: { schema: "agoragentic.desktop.risk-fork-enforcement-policy.v1", mode: "observe", revision: 3 } });
  const result = await observed.enforcement.authorize({ route: "agent.tool", tool: "prime.goal", args: {}, identity });
  assert.equal(result.allowed, true);
  assert.equal(result.observed, true);
  assert.equal(observed.state.riskFork.receipts[0].outcome, "observed");
  const status = observed.enforcement.status();
  assert.equal(status.enforcing, false);
  assert.equal(status.policy.revision, 3);

  const enforced = harness();
  assert.equal(enforced.enforcement.status().enforcing, true);
  assert.equal(enforced.enforcement.status().policy.revision, 1);
});

test("policy changes bump the revision and only the mode is changeable", async () => {
  const { enforcement } = harness();
  const before = enforcement.status();
  assert.deepEqual(before.covered_routes.slice().sort(), ["agent.tool", "assistant.tool", "browser.action", "browser.read", "mcp.tool_call"]);
  const observed = enforcement.setPolicy({ mode: "observe" });
  assert.equal(observed.policy.revision, 2);
  assert.equal(observed.mode, "observe");
  assert.throws(() => enforcement.setPolicy({ requireApprovalForHigh: false }));
  assert.throws(() => enforcement.setPolicy({ denyIrreversible: false }));
  assert.throws(() => enforcement.setPolicy({ mode: "off" }));
});

test("the production default classifier path loads without an injected classifier", async () => {
  const state = { desktopProfile: { id: "profile-test" } };
  const gate = require(MODULE_PATH).createRiskForkEnforcement({
    getState: () => state,
    updateState: (fn) => fn(state),
    appVersion: "0.19.16",
    platform: "win32",
  });
  const result = await gate.authorize({
    route: "assistant.tool", tool: "knowledge.search", args: { query: "synthetic" },
    identity: { conversationId: "c1", runId: "r1" },
  });
  assert.equal(result.allowed, true);
  assert.equal(result.level, "ELEVATED");
});

test("receipts are bounded, redacted and survive a restart", async () => {
  const { enforcement, state } = harness();
  for (let index = 0; index < 205; index += 1) {
    await enforcement.authorize({ route: "agent.tool", tool: "plan.premortem", args: { i: index }, identity });
  }
  assert.equal(state.riskFork.receipts.length, 200);
  const serialized = JSON.stringify(state.riskFork.receipts);
  assert.equal(serialized.includes('"i":"'), false, "raw arguments must not be stored");
  assert.equal(serialized.includes("plan"), true, "route/tool metadata is allowed");

  const restarted = require(MODULE_PATH).createRiskForkEnforcement({
    getState: () => state,
    updateState: (fn) => fn(state),
    appVersion: "0.19.16",
    platform: "win32",
    classifier: realClassifier,
  });
  assert.equal(restarted.status().receipt_count, 200);
  assert.equal(restarted.status().enforcing, true);
});

test("concurrent authorizations produce distinct receipts without lost updates", async () => {
  const { enforcement, state } = harness();
  const results = await Promise.all(Array.from({ length: 20 }, (_, index) => enforcement.authorize({
    route: "agent.tool", tool: "knowledge.search", args: { q: String(index) }, identity,
  })));
  assert.equal(results.every((result) => result.allowed), true);
  assert.equal(new Set(results.map((result) => result.receipt.id)).size, 20);
  assert.equal(state.riskFork.receipts.length, 20);
});

test("host control fields are excluded from the action hash but malformed data still fails", async () => {
  const { enforcement } = harness();
  const controller = new AbortController();
  const first = await enforcement.authorize({
    route: "assistant.tool", tool: "knowledge.search",
    args: { query: "synthetic", signal: controller.signal }, identity,
  });
  const second = await enforcement.authorize({
    route: "assistant.tool", tool: "knowledge.search",
    args: { query: "synthetic" }, identity,
  });
  assert.equal(first.allowed, true);
  assert.equal(first.argsHash, second.argsHash, "the host signal must not change the bound action");
  const nestedA = hashActionArgs({ nested: { signal: "a" } });
  const nestedB = hashActionArgs({ nested: { signal: "b" } });
  assert.notEqual(nestedA, nestedB, "a data field named signal is part of the action");
  const circular = {}; circular.self = circular;
  await assert.rejects(
    enforcement.authorize({ route: "assistant.tool", tool: "knowledge.search", args: circular, identity }),
    (error) => error.code === "RISK_FORK_MALFORMED_INPUT",
  );
});

test("critical guard mutations are detected", async () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  const irreversibleDecision = realClassifier.classifyRisk({
    request_id: "run-1",
    tool_name: "knowledge.search",
    capabilities: Object.fromEntries([
      "network_access","filesystem_read","filesystem_write","credential_access","wallet_or_payment",
      "deployment","publication","communication","database_mutation","trust_or_reputation_mutation",
      "external_side_effect","unknown_or_unclassified",
    ].map((key) => [key, key === "communication"])),
    tool_annotations: {},
    owner_policy: { deny_irreversible: true },
  }, { clock: () => new Date("2026-12-01T00:00:00.000Z") });
  const irreversibleClassifier = {
    classifyRisk: () => irreversibleDecision,
    verifyRiskDecision: (decision) => realClassifier.verifyRiskDecision(decision),
  };
  const scenarios = {
    irreversible: async (gate) => gate.authorize({
      route: "agent.tool", tool: "knowledge.search", args: {}, identity,
    }).then(() => "allowed", (error) => error.code),
    high: async (gate) => gate.authorize({
      route: "mcp.tool_call", tool: "docs/search", args: {}, identity,
      mcp: { serverRef: "s", trust: "unknown" },
    }).then(() => "allowed", (error) => error.code),
    identity: async (gate) => gate.authorize({
      route: "agent.tool", tool: "knowledge.search", args: {}, identity: {},
    }).then(() => "allowed", (error) => error.code),
    replay: async (gate) => {
      const input = {
        route: "mcp.tool_call", tool: "docs/search", args: { q: "x" },
        identity: { ...identity, approvalId: "approval-ok" },
        mcp: { serverRef: "s", trust: "unknown" },
      };
      await gate.authorize(input).catch(() => {});
      return gate.authorize(input).then(() => "allowed", (error) => error.code);
    },
  };
  const expected = {
    irreversible: "RISK_FORK_BLOCKED",
    high: "RISK_FORK_APPROVAL_REQUIRED",
    identity: "RISK_FORK_IDENTITY_REQUIRED",
    replay: "RISK_FORK_REPLAY",
  };
  const mutations = [
    ["irreversible", 'if (effectiveBlocked || effectiveLevel === "IRREVERSIBLE") {', "if (false) {"],
    ["high", 'if (effectiveLevel === "HIGH") {', "if (false) {"],
    ["identity", "identity = normalizeIdentity(input.identity);", 'identity = { agentId: null, conversationId: "mutant", runId: null, approvalId: null };'],
    ["replay", "if (consumed.has(decision.decision_hash)) {", "if (false) {"],
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rf-enforcement-mutant-"));
  try {
    for (const [name, anchor, replacement] of mutations) {
      assert.equal(source.split(anchor).length, 2, `${name}: mutation anchor must be unique`);
      const file = path.join(dir, `mutant-${name}.cjs`);
      fs.writeFileSync(file, source.replace(anchor, replacement), "utf8");
      const { createRiskForkEnforcement } = require(file);
      const canonicalFactory = require(MODULE_PATH).createRiskForkEnforcement;
      const classifier = name === "irreversible" ? irreversibleClassifier : {
        classifyRisk: realClassifier.classifyRisk,
        verifyRiskDecision: realClassifier.verifyRiskDecision,
      };
      const make = (factory) => {
        const state = { desktopProfile: { id: "profile-test" } };
        return factory({
          getState: () => state,
          updateState: (fn) => fn(state),
          classifier,
          verifyApproval: async () => true,
          now: () => Date.parse("2026-12-01T00:00:00.000Z"),
        });
      };
      assert.equal(await scenarios[name](make(canonicalFactory)), expected[name], `${name}: baseline must be refused`);
      assert.notEqual(await scenarios[name](make(createRiskForkEnforcement)), expected[name], `${name}: mutant must change behavior`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});



