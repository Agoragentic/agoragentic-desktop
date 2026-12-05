"use strict";

// This is a display/diagnostic contract, not an authority gate.  In particular,
// a runtime being ready does not grant a model, tool, connector, or payment
// capability.  Callers may attach a more precise observed status to each row.
const READINESS = Object.freeze(["ready", "checking", "update_needed", "sign_in_required", "not_installed", "not_configured", "error", "unknown"]);
const FEATURE = Object.freeze(["supported", "not_exposed", "unsupported", "unknown"]);
const READINESS_LABEL = {
  ready: "Ready", checking: "Checking", update_needed: "Update needed", sign_in_required: "Sign-in required",
  not_installed: "Not installed", not_configured: "Setup required", error: "Unavailable", unknown: "Readiness unknown",
};
const AGENT_LABELS = {
  prime: "Prime Agent", pi: "Pi", desktop: "Direct model", "desktop-inference": "Desktop inference",
  codex: "Codex", claude: "Claude Code", remote: "Configured model server",
};

function readiness(status, configured = true) {
  if (!configured) return "not_configured";
  const value = String(status || "unknown");
  return READINESS.includes(value) ? value : "unknown";
}

function feature(value) {
  const v = String(value || "unknown");
  return FEATURE.includes(v) ? v : "unknown";
}

function modelFeatures({ kind, id, status, model, models }) {
  const subscription = kind === "subscription";
  const hosted = kind === "hosted";
  const local = kind === "local";
  const hostedId = String(id || "").replace(/^provider:/, "");
  const stream = hosted && ["openai", "openrouter"].includes(hostedId) ? "supported" : local ? "supported" : "not_exposed";
  return {
    inference: status === "ready" ? "supported" : "unknown",
    streaming: feature(stream),
    tools: "not_exposed",
    progress: "not_exposed",
    approvals: "not_exposed",
    cancellation: "supported",
    cancellationScope: subscription ? "process" : "request",
    modelSelection: Array.isArray(models) && models.length ? "supported" : model ? "supported" : "unknown",
  };
}

function present(row) {
  return { ...row, readinessLabel: READINESS_LABEL[row.readiness], featureSummary: capabilityLines(row) };
}

function row({ id, label, kind, status = "unknown", message, version, model, models }) {
  return present({
    id: String(id), label: String(label || id), kind,
    readiness: readiness(status),
    ...(message ? { reason: String(message).slice(0, 240) } : {}),
    ...(version ? { version: String(version).slice(0, 80) } : {}),
    features: modelFeatures({ kind, id, status, model, models }),
  });
}

function agentRow(id, observed) {
  const o = observed && typeof observed === "object" ? observed : {};
  const state = readiness(o.status);
  const missing = ["not_installed", "not_configured", "error"].includes(state);
  const known = !missing && o.available !== false && (o.available === true || state === "ready");
  const tools = id === "prime" || id === "pi";
  const api = id === "desktop-inference" && o.provider === "api";
  const cli = id === "desktop-inference" && ["codex", "claude"].includes(o.provider);
  const stream = id === "desktop" || (api && o.streaming === true) ? "supported" :
    id === "remote" || (id === "desktop-inference" && !api && !cli) ? "unknown" : "not_exposed";
  const processScoped = cli || ["prime", "codex", "claude"].includes(id);
  const scope = processScoped ? "process" : id === "desktop-inference" && !api ? "unknown" : "request";
  const f = {
    inference: known && state === "ready" ? "supported" : "unknown",
    streaming: known ? stream : "unknown",
    tools: known ? tools ? "supported" : id === "desktop" ? "not_exposed" : "unsupported" : "unknown",
    progress: known ? tools ? "supported" : "not_exposed" : "unknown",
    approvals: known ? id === "prime" ? "supported" : "not_exposed" : "unknown",
    cancellation: known && scope !== "unknown" ? "supported" : "unknown",
    cancellationScope: known ? scope : "unknown",
    modelSelection: known && o.modelSelection === true ? "supported" : "unknown",
  };
  return present({
    id, label: AGENT_LABELS[id], kind: id === "remote" ? "remote" : "agent", readiness: state,
    reason: o.reason ? String(o.reason).slice(0, 240) : "No host observation supplied.",
    features: f,
  });
}

function buildRuntimeCapabilities(snapshot = {}) {
  const local = Array.isArray(snapshot.local) ? snapshot.local : [];
  const subscriptions = Array.isArray(snapshot.subscriptions) ? snapshot.subscriptions : [];
  const hosted = Array.isArray(snapshot.hosted) ? snapshot.hosted : [];
  const runtimes = [];
  if (local.length) runtimes.push(row({
    id: "local", label: "This computer", kind: "local", status: snapshot.localReady === true ? "ready" : "unknown", models: local,
    message: snapshot.localReady === true ? "A local model is loaded." : "Desktop checks the selected model when it loads.",
  }));
  for (const item of subscriptions) runtimes.push(row({ id: item.id, label: item.label, kind: "subscription", status: item.status, message: item.message, version: item.version, model: item.models?.[0]?.id, models: item.models }));
  for (const item of hosted) runtimes.push(row({ id: `provider:${item.id}`, label: item.label, kind: "hosted", status: item.hasKey ? "unknown" : "not_configured", message: item.hasKey ? "API key configured. Connectivity is checked when you send a request." : `Add a ${item.label} key in Settings → Models.`, model: item.model }));

  // These are deliberately inventory-only. They are not picker choices unless
  // the host supplies an observed row; this prevents advertising a hidden route.
  const observed = snapshot.agentRuntimes || snapshot.runtimeInventory || {};
  const agentRuntimes = Object.fromEntries(Object.keys(AGENT_LABELS).map(id => [id, agentRow(id, observed[id])]));
  const selected = typeof snapshot.selectedAgentRuntime === "string" && Object.hasOwn(agentRuntimes, snapshot.selectedAgentRuntime) ? snapshot.selectedAgentRuntime : null;
  return { version: 1, runtimes, agentRuntimes, ...(selected ? { selectedAgentRuntime: selected } : {}) };
}

function capabilityLines(capability) {
  const f = capability?.features || {};
  const value = (key) => f[key] === "supported" ? "available" : f[key] === "not_exposed" ? "not exposed" : f[key] === "unsupported" ? "not supported" : "unknown";
  const cancellation = f.cancellation === "supported" && f.cancellationScope ? f.cancellationScope : value("cancellation");
  return [
    `Inference ${value("inference")}`, `Streaming ${value("streaming")}`, `Tools ${value("tools")}`,
    `Progress ${value("progress")}`, `Approvals ${value("approvals")}`, `Cancellation: ${cancellation}`,
  ].join(" · ");
}

module.exports = { READINESS, FEATURE, readiness, feature, buildRuntimeCapabilities, capabilityLines };
