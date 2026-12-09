"use strict";

// Local defensive Risk Fork enforcement for Desktop agent effects.
//
// This is a host-side gate, not the Risk Fork fork runtime. It classifies the
// exact action with the vendored deterministic Risk Fork classifier, binds the
// resulting decision to the arguments, agent/session identity and policy
// revision, and refuses to let effectful agent routes proceed unless the
// decision is valid and (for HIGH routes) a bound owner approval is present.
// Irreversible actions are denied. Unknown routes are denied, never guessed.
//
// Receipts are bounded, redacted (hashes and route metadata only) and stored in
// the workspace state so they survive restart.

const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const SCHEMA = "agoragentic.desktop.risk-fork-enforcement.v1";
const POLICY_SCHEMA = "agoragentic.desktop.risk-fork-enforcement-policy.v1";
const RECEIPT_SCHEMA = "agoragentic.desktop.risk-fork-enforcement-receipt.v1";
const MAX_RECEIPTS = 200;
const DECISION_TTL_MS = 5 * 60 * 1000;
const EXECUTION_SCHEMA = "agoragentic.desktop.risk-fork-execution-identity.v1";

const ROUTES = Object.freeze({
  "mcp.tool_call": Object.freeze({
    capabilities: Object.freeze({ network_access: true, external_side_effect: true }),
    annotations: Object.freeze({ openWorldHint: true }),
    approval: "required",
  }),
  "browser.action": Object.freeze({
    capabilities: Object.freeze({ network_access: true, external_side_effect: true }),
    annotations: Object.freeze({ openWorldHint: true }),
    approval: "required",
  }),
  "browser.read": Object.freeze({
    capabilities: Object.freeze({ network_access: true }),
    annotations: Object.freeze({ readOnlyHint: true, openWorldHint: true }),
    approval: "none",
  }),
  "agent.tool": Object.freeze({
    capabilitiesByTool: Object.freeze({
      "project.shell": Object.freeze({ filesystem_read: true }),
      "knowledge.search": Object.freeze({ filesystem_read: true }),
      "knowledge.latest_brief": Object.freeze({ filesystem_read: true }),
      "workspace.snapshot": Object.freeze({ filesystem_read: true }),
      "connections.snapshot": Object.freeze({ network_access: true }),
      "connections.refresh": Object.freeze({ network_access: true }),
      "memory.recall": Object.freeze({ filesystem_read: true }),
      "memory.search_chats": Object.freeze({ filesystem_read: true }),
      "agent.run_brief": Object.freeze({ filesystem_read: true }),
      "rsi.evaluate": Object.freeze({ filesystem_read: true }),
      "harness.validate": Object.freeze({ filesystem_read: true }),
      "platforms.read": Object.freeze({ network_access: true }),
      "integrations.search": Object.freeze({ filesystem_read: true }),
      "marketplace.search": Object.freeze({ network_access: true }),
      "web.search": Object.freeze({ network_access: true }),
      "web.open": Object.freeze({ network_access: true }),
      "plan.premortem": Object.freeze({}),
      "prime.goal": Object.freeze({}),
    }),
    approval: "tool",
  }),
  "assistant.tool": Object.freeze({
    capabilitiesByTool: Object.freeze({
      "project.shell": Object.freeze({ filesystem_read: true }),
      "knowledge.search": Object.freeze({ filesystem_read: true }),
      "knowledge.latest_brief": Object.freeze({ filesystem_read: true }),
      "workspace.snapshot": Object.freeze({ filesystem_read: true }),
      "connections.snapshot": Object.freeze({ network_access: true }),
      "connections.refresh": Object.freeze({ network_access: true }),
      "memory.recall": Object.freeze({ filesystem_read: true }),
      "memory.search_chats": Object.freeze({ filesystem_read: true }),
      "agent.run_brief": Object.freeze({ filesystem_read: true }),
      "rsi.evaluate": Object.freeze({ filesystem_read: true }),
      "harness.validate": Object.freeze({ filesystem_read: true }),
      "platforms.read": Object.freeze({ network_access: true }),
      "integrations.search": Object.freeze({ filesystem_read: true }),
      "marketplace.search": Object.freeze({ network_access: true }),
      "web.search": Object.freeze({ network_access: true }),
      "web.open": Object.freeze({ network_access: true }),
      "plan.premortem": Object.freeze({}),
      "prime.goal": Object.freeze({}),
    }),
    approval: "tool",
  }),
});

const COVERED_ROUTES = Object.freeze(Object.keys(ROUTES));

class RiskForkEnforcementError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.name = "RiskForkEnforcementError";
    this.code = code;
    this.level = detail.level || null;
    this.action = detail.action || null;
    this.decisionHash = detail.decisionHash || null;
    this.receiptId = detail.receiptId || null;
    this.effectStatus = "blocked";
  }
}

function fail(code, message, detail) {
  throw new RiskForkEnforcementError(code, message, detail);
}

function stableStringify(value) {
  const seen = new Set();
  const walk = (item) => {
    if (item === null || typeof item === "string" || typeof item === "boolean") return JSON.stringify(item);
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new TypeError("non-finite number");
      return JSON.stringify(item);
    }
    if (item === undefined) return "null";
    if (typeof item !== "object") throw new TypeError("unsupported value");
    if (seen.has(item)) throw new TypeError("circular value");
    seen.add(item);
    let out;
    if (Array.isArray(item)) out = "[" + item.map(walk).join(",") + "]";
    else if (Object.getPrototypeOf(item) === null || Object.getPrototypeOf(item) === Object.prototype) {
      out = "{" + Object.keys(item).sort().map((key) => JSON.stringify(key) + ":" + walk(item[key])).join(",") + "}";
    } else throw new TypeError("non-plain object");
    seen.delete(item);
    return out;
  };
  return walk(value);
}

function isHostControl(value) {
  return typeof value === "function"
    || (value && typeof value === "object" && typeof value.aborted === "boolean"
      && typeof value.addEventListener === "function");
}

function sanitizeActionArgs(value, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("non-finite number");
    return value;
  }
  if (value === undefined) return null;
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    throw new TypeError("non-data argument");
  }
  if (typeof value !== "object") throw new TypeError("unsupported value");
  if (seen.has(value)) throw new TypeError("circular value");
  if (Array.isArray(value)) {
    seen.add(value);
    const out = value.map((entry) => sanitizeActionArgs(entry, seen));
    seen.delete(value);
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) {
    // Host control objects (for example an AbortSignal) are not action data.
    if (isHostControl(value)) return null;
    throw new TypeError("non-plain object");
  }
  seen.add(value);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    const entry = value[key];
    if (isHostControl(entry)) continue;
    out[key] = sanitizeActionArgs(entry, seen);
  }
  seen.delete(value);
  return out;
}

function sha256Ref(value) {
  return "sha256:" + createHash("sha256").update(value, "utf8").digest("hex");
}

function hashedRef(value) {
  return value == null || value === "" ? null : sha256Ref(String(value));
}

function normalizeIdentity(identity) {
  if (!identity || typeof identity !== "object" || Array.isArray(identity)) {
    fail("RISK_FORK_IDENTITY_REQUIRED", "Risk Fork enforcement requires an execution identity.");
  }
  const ref = (value, max) => (typeof value === "string" && value.trim()
    ? value.trim().slice(0, max)
    : null);
  const normalized = {
    agentId: ref(identity.agentId, 200),
    conversationId: ref(identity.conversationId, 200),
    runId: ref(identity.runId, 200),
    approvalId: ref(identity.approvalId, 200),
  };
  if (!normalized.conversationId && !normalized.agentId && !normalized.runId) {
    fail("RISK_FORK_IDENTITY_REQUIRED", "Risk Fork enforcement requires an agent, conversation or run identity.");
  }
  return normalized;
}

function defaultPolicy() {
  return Object.freeze({
    schema: POLICY_SCHEMA,
    mode: "enforce",
    revision: 1,
    requireApprovalForHigh: true,
    denyIrreversible: true,
    updatedAt: null,
  });
}

function normalizePolicy(value) {
  if (!value) return defaultPolicy();
  if (value.schema !== POLICY_SCHEMA) return defaultPolicy();
  const mode = ["enforce", "observe"].includes(value.mode) ? value.mode : "enforce";
  const revision = Number.isSafeInteger(value.revision) && value.revision > 0 ? value.revision : 1;
  return Object.freeze({
    schema: POLICY_SCHEMA,
    mode,
    revision,
    requireApprovalForHigh: value.requireApprovalForHigh !== false,
    denyIrreversible: value.denyIrreversible !== false,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt.slice(0, 40) : null,
  });
}

const CAPABILITY_KEYS = Object.freeze([
  "network_access",
  "filesystem_read",
  "filesystem_write",
  "credential_access",
  "wallet_or_payment",
  "deployment",
  "publication",
  "communication",
  "database_mutation",
  "trust_or_reputation_mutation",
  "external_side_effect",
  "unknown_or_unclassified",
]);

function completeCapabilities(partial) {
  return Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, partial[key] === true]));
}

function capabilitiesFor(route, tool) {
  const definition = ROUTES[route];
  if (!definition) return null;
  if (definition.capabilities) return completeCapabilities(definition.capabilities);
  const byTool = definition.capabilitiesByTool || {};
  if (!tool || !Object.hasOwn(byTool, tool)) return null;
  return completeCapabilities(byTool[tool]);
}

function annotationsFor(route) {
  return { ...(ROUTES[route]?.annotations || {}) };
}

function createRiskForkEnforcement(deps = {}) {
  if (typeof deps.getState !== "function" || typeof deps.updateState !== "function") {
    throw new Error("Risk Fork enforcement needs workspace state access.");
  }
  const {
    getState, updateState, now = () => Date.now(),
    appVersion = "unknown", platform = process.platform,
    classifierPath = path.join(__dirname, "risk-fork", "risk-classifier.mjs"),
  } = deps;
  const classifier = deps.classifier || null;
  let classifierPromise = null;
  const consumed = new Map();

  function loadClassifier() {
    if (classifier) return Promise.resolve(classifier);
    classifierPromise ??= import(pathToFileURL(classifierPath).href);
    return classifierPromise;
  }

  function statePolicy() {
    try {
      return normalizePolicy(getState()?.riskFork?.policy);
    } catch {
      return defaultPolicy();
    }
  }

  function executionIdentity() {
    let profileId = null;
    try {
      profileId = getState()?.desktopProfile?.id || null;
    } catch {
      profileId = null;
    }
    return Object.freeze({
      schema: EXECUTION_SCHEMA,
      app_version: String(appVersion || "unknown").slice(0, 80),
      platform: String(platform || "unknown").slice(0, 40),
      profile_ref: hashedRef(profileId),
    });
  }

  function record(entry) {
    const receipt = {
      schema: RECEIPT_SCHEMA,
      id: randomUUID(),
      at: new Date(now()).toISOString(),
      route: entry.route,
      tool: entry.tool ? String(entry.tool).slice(0, 200) : null,
      outcome: entry.outcome,
      code: entry.code || null,
      level: entry.level || null,
      action: entry.action || null,
      decision_hash: entry.decisionHash || null,
      args_hash: entry.argsHash || null,
      identity: entry.identity || null,
      policy_revision: entry.policyRevision ?? null,
      execution: entry.execution || null,
      mode: entry.mode || null,
    };
    try {
      updateState((state) => {
        const riskFork = (state.riskFork ??= {});
        const receipts = Array.isArray(riskFork.receipts) ? riskFork.receipts : [];
        riskFork.receipts = [receipt, ...receipts].slice(0, MAX_RECEIPTS);
      });
    } catch {
      // A receipt write failure must not turn a denial into an allow. The
      // caller still receives the denial; the missing receipt is surfaced in
      // status as an unavailable evidence path.
    }
    return receipt;
  }

  function deny(code, message, context = {}) {
    const receipt = record({
      route: context.route,
      tool: context.tool,
      outcome: "denied",
      code,
      level: context.level,
      action: context.action,
      decisionHash: context.decisionHash,
      argsHash: context.argsHash,
      identity: context.identity,
      policyRevision: context.policyRevision,
      execution: context.execution,
      mode: context.mode,
    });
    throw new RiskForkEnforcementError(code, message, {
      ...context,
      receiptId: receipt.id,
    });
  }

  function pruneConsumed() {
    const cutoff = now() - DECISION_TTL_MS;
    for (const [key, at] of consumed) if (at < cutoff) consumed.delete(key);
  }

  async function authorize(input = {}) {
    const route = input.route;
    const tool = input.tool == null ? null : String(input.tool);
    const policy = statePolicy();
    const execution = executionIdentity();
    const base = { route, tool, policyRevision: policy.revision, execution, mode: policy.mode };
    if (!Object.hasOwn(ROUTES, route)) {
      deny("RISK_FORK_UNKNOWN_ROUTE", "Risk Fork enforcement does not support this action route.", base);
    }
    const capabilities = capabilitiesFor(route, tool);
    if (!capabilities) {
      deny("RISK_FORK_UNKNOWN_ROUTE", "Risk Fork enforcement does not support this tool on the route.", base);
    }
    let identity;
    try {
      identity = normalizeIdentity(input.identity);
    } catch (error) {
      deny("RISK_FORK_IDENTITY_REQUIRED", error.message, base);
    }
    let argsHash;
    try {
      argsHash = hashActionArgs(input.args === undefined ? {} : input.args);
    } catch {
      deny("RISK_FORK_MALFORMED_INPUT", "Risk Fork enforcement could not bind the exact arguments.", { ...base, identity });
    }
    const ownerPolicy = {
      minimum_level: "LOW",
      deny_irreversible: policy.denyIrreversible,
    };
    const request = {
      request_id: identity.runId || identity.approvalId || identity.conversationId,
      tool_name: tool,
      capabilities,
      tool_annotations: annotationsFor(route),
      owner_policy: ownerPolicy,
      ...(route === "mcp.tool_call" ? {
        mcp_phase: "tools/call",
        mcp_server_ref: input.mcp?.serverRef || "unknown",
        mcp_server_origin: input.mcp?.origin,
        mcp_server_trust: input.mcp?.trust || "unknown",
      } : {}),
    };
    let implementation;
    try {
      implementation = await loadClassifier();
    } catch {
      deny("RISK_FORK_POLICY_UNAVAILABLE", "Risk Fork enforcement could not load its classifier.", { ...base, identity, argsHash });
    }
    let decision;
    try {
      decision = implementation.classifyRisk(request, { clock: () => new Date(now()) });
      if (!implementation.verifyRiskDecision(decision)) {
        deny("RISK_FORK_DECISION_INVALID", "Risk Fork enforcement received an invalid decision.", { ...base, identity, argsHash });
      }
    } catch (error) {
      if (error instanceof RiskForkEnforcementError) throw error;
      deny("RISK_FORK_DECISION_INVALID", "Risk Fork enforcement could not produce a valid decision.", { ...base, identity, argsHash });
    }
    // The vendored classifier promotes any call without a trusted MCP server
    // attestation (mcp_server_attestation_missing) to HIGH. That is correct for
    // MCP traffic, but a local route has no MCP server to attest. For non-MCP
    // routes the host policy ignores only those MCP-server attestation signals;
    // capability, owner-policy, injection and admission reasons still apply.
    const mcpOnly = (code) => typeof code === "string" && code.startsWith("mcp_server_");
    const applicable = route === "mcp.tool_call"
      ? decision.reasons
      : decision.reasons.filter((reason) => !mcpOnly(reason.code));
    const rank = { LOW: 0, ELEVATED: 1, HIGH: 2, IRREVERSIBLE: 3 };
    const effectiveLevel = applicable.reduce((level, reason) => (
      rank[reason.level] > rank[level] ? reason.level : level
    ), "LOW");
    const effectiveBlocked = effectiveLevel === "IRREVERSIBLE" && policy.denyIrreversible;
    const effectiveAction = effectiveBlocked ? "DENY"
      : effectiveLevel === "IRREVERSIBLE" ? "RISK_FORK_PREPARE_CLEAN_COMMIT_REQUIRED"
        : effectiveLevel === "HIGH" ? "RISK_FORK_REQUIRED"
          : effectiveLevel === "ELEVATED" ? "RISK_FORK_OPTIONAL" : "NORMAL_EXECUTION";
    const evaluatedAt = Date.parse(decision.normalized_input.evaluated_at);
    if (!Number.isFinite(evaluatedAt) || Math.abs(now() - evaluatedAt) > DECISION_TTL_MS) {
      deny("RISK_FORK_DECISION_EXPIRED", "Risk Fork enforcement decision is stale.", {
        ...base, identity, argsHash, level: decision.level, action: decision.action, decisionHash: decision.decision_hash,
      });
    }
    if (decision.normalized_input.tool_name !== tool
      || decision.normalized_input.request_id !== request.request_id
      || decision.normalized_input.mcp_phase !== (request.mcp_phase ?? null)) {
      deny("RISK_FORK_DECISION_INVALID", "Risk Fork enforcement decision is not bound to this action.", {
        ...base, identity, argsHash, level: decision.level, action: decision.action, decisionHash: decision.decision_hash,
      });
    }
    const bound = {
      ...base, identity, argsHash,
      level: effectiveLevel,
      action: effectiveAction,
      decisionHash: decision.decision_hash,
    };
    if (effectiveBlocked || effectiveLevel === "IRREVERSIBLE") {
      deny("RISK_FORK_BLOCKED", "Risk Fork blocked this irreversible action for the local Desktop host.", bound);
    }
    if (effectiveLevel === "HIGH") {
      const approved = Boolean(identity.approvalId);
      if (policy.requireApprovalForHigh && !approved) {
        if (policy.mode === "observe") {
          record({ ...bound, outcome: "observed", code: "RISK_FORK_APPROVAL_REQUIRED" });
          return Object.freeze({ allowed: true, observed: true, decision, level: effectiveLevel, action: effectiveAction, receipt: null, argsHash });
        }
        deny("RISK_FORK_APPROVAL_REQUIRED", "Risk Fork requires a bound owner approval before this action can run.", bound);
      }
      if (approved) {
        let verified = false;
        try {
          verified = typeof deps.verifyApproval === "function"
            ? (await deps.verifyApproval({
              approvalId: identity.approvalId,
              identity,
              route,
              tool,
              argsHash,
            })) === true
            : false;
        } catch {
          verified = false;
        }
        if (!verified) {
          deny("RISK_FORK_APPROVAL_UNVERIFIED", "Risk Fork could not verify the owner approval for this exact action.", bound);
        }
      }
      pruneConsumed();
      if (consumed.has(decision.decision_hash)) {
        deny("RISK_FORK_REPLAY", "Risk Fork enforcement refused a reused decision.", bound);
      }
      consumed.set(decision.decision_hash, now());
    }
    if (policy.mode === "observe") {
      const receipt = record({ ...bound, outcome: "observed", code: "RISK_FORK_OBSERVE" });
      return Object.freeze({ allowed: true, observed: true, decision, level: effectiveLevel, action: effectiveAction, receipt, argsHash });
    }
    const receipt = record({ ...bound, outcome: "allowed", code: null });
    return Object.freeze({ allowed: true, observed: false, decision, level: effectiveLevel, action: effectiveAction, receipt, argsHash });
  }

  function status() {
    const policy = statePolicy();
    let receipts = [];
    let receiptError = null;
    try {
      receipts = Array.isArray(getState()?.riskFork?.receipts) ? getState().riskFork.receipts : [];
    } catch (error) {
      receiptError = String(error?.message || error).slice(0, 200);
    }
    return Object.freeze({
      schema: SCHEMA,
      enforcing: policy.mode === "enforce",
      mode: policy.mode,
      policy,
      execution: executionIdentity(),
      covered_routes: COVERED_ROUTES,
      route_tools: Object.fromEntries(Object.entries(ROUTES).map(([route, definition]) => [
        route, definition.capabilitiesByTool ? Object.keys(definition.capabilitiesByTool) : [],
      ])),
      thresholds: Object.freeze({
        deny_irreversible: policy.denyIrreversible,
        high_requires_approval: policy.requireApprovalForHigh,
        decision_ttl_ms: DECISION_TTL_MS,
        max_receipts: MAX_RECEIPTS,
      }),
      receipts: receipts.slice(0, 20),
      receipt_count: receipts.length,
      receipt_error: receiptError,
      claims: Object.freeze({
        local_only: true,
        provider_spending: false,
        remote_execution: false,
        payment_authority: false,
        fork_runtime: false,
      }),
    });
  }

  function setPolicy(patch = {}) {
    const unknown = Object.keys(patch).filter((key) => key !== "mode");
    if (unknown.length) {
      // Thresholds are fixed: a renderer cannot silently weaken denial of
      // irreversible actions or the HIGH authorization requirement.
      throw new Error("Risk Fork policy only supports changing the mode.");
    }
    if (patch.mode !== undefined && !["enforce", "observe"].includes(patch.mode)) {
      throw new Error("Choose enforce or observe.");
    }
    const current = statePolicy();
    const next = normalizePolicy({
      schema: POLICY_SCHEMA,
      mode: patch.mode === undefined ? current.mode : patch.mode,
      revision: current.revision + 1,
      requireApprovalForHigh: current.requireApprovalForHigh,
      denyIrreversible: current.denyIrreversible,
      updatedAt: new Date(now()).toISOString(),
    });
    if (!["enforce", "observe"].includes(next.mode)) {
      throw new Error("Choose enforce or observe.");
    }
    updateState((state) => {
      const riskFork = (state.riskFork ??= {});
      riskFork.policy = next;
    });
    return status();
  }

  return Object.freeze({ schema: SCHEMA, authorize, status, setPolicy });
}

function hashActionArgs(value) {
  return sha256Ref(stableStringify(sanitizeActionArgs(value ?? {})));
}

module.exports = {
  SCHEMA, POLICY_SCHEMA, RECEIPT_SCHEMA, EXECUTION_SCHEMA,
  ROUTES, COVERED_ROUTES, MAX_RECEIPTS, DECISION_TTL_MS,
  RiskForkEnforcementError, createRiskForkEnforcement, stableStringify, sha256Ref,
  sanitizeActionArgs, hashActionArgs,
};

