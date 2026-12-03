"use strict";

const SCHEMA = "agoragentic.agent-os.harness.v1";

function structuralPacketValidation(packet) {
  const errors = [];
  if (!packet || typeof packet !== "object" || Array.isArray(packet))
    return { valid: false, errors: ["packet must be an object"] };
  const required = ["schema", "agent_manifest", "context_policy", "tool_policy", "budget_policy", "approval_policy", "memory_policy", "swarm_policy", "deployment_policy", "public_boundary", "agent_os_export", "agent_os_preview_request"];
  for (const key of required) if (!packet[key]) errors.push(`missing ${key}`);
  if (packet.schema !== SCHEMA) errors.push(`schema must be ${SCHEMA}`);
  if (!packet.agent_manifest?.name || !packet.agent_manifest?.primary_goal) errors.push("agent_manifest.name and primary_goal are required");
  const boundary = packet.public_boundary || {};
  for (const [key, expected] of Object.entries({ no_spend_export: true, hosted_billing: false, cloud_provisioning: false, marketplace_publication: false, hosted_runtime_secrets: false }))
    if (boundary[key] !== expected) errors.push(`public_boundary.${key} must be ${expected}`);
  if (packet.agent_os_export?.preview_endpoint !== "POST /api/hosting/agent-os/preview") errors.push("preview endpoint must be the Agent OS preview endpoint");
  const deployment = packet.agent_os_preview_request?.deployment_packet || {};
  if (deployment.schema !== "agoragentic.micro-ecf.export.v1" || deployment.source !== "public_micro_ecf" || deployment.harness_schema !== SCHEMA) errors.push("deployment packet is not a public Micro ECF preview packet");
  return { valid: errors.length === 0, errors };
}

function packetPolicy(packet) {
  return { schema: "agoragentic.micro-ecf.policy.v1", agent_manifest: packet.agent_manifest, context_policy: packet.context_policy, tool_policy: packet.tool_policy, budget_policy: packet.budget_policy, approval_policy: packet.approval_policy, memory_policy: packet.memory_policy, swarm_policy: packet.swarm_policy, deployment_policy: packet.deployment_policy };
}

async function validatePacketAuthoritative(packet, libraries = null) {
  const structural = structuralPacketValidation(packet);
  if (!structural.valid) return { ...structural, authoritative: false, issues: structural.errors };
  const { micro, harness } = libraries || await Promise.all([import("agoragentic-micro-ecf/src/core.mjs"), import("agoragentic-harness-core")]).then(([m, h]) => ({ micro: m, harness: h }));
  const issues = [];
  try {
    const result = micro.validatePolicy(packetPolicy(packet));
    if (result && result.valid === false) issues.push("micro-ecf-policy-invalid");
  } catch { issues.push("micro-ecf-policy-invalid"); }
  let official = { ok: false, issues: [{ code: "harness-validation-unavailable" }] };
  try {
    const harnessPolicy = { schema: "agoragentic.harness.policy.v1", context_policy: packet.context_policy, tool_policy: packet.tool_policy, budget_policy: packet.budget_policy, approval_policy: packet.approval_policy, deployment_policy: packet.deployment_policy, memory_policy: packet.memory_policy };
    official = harness.runValidation({ agent: { schema: "agoragentic.harness.agent.v1", ...packet.agent_manifest }, policy: harnessPolicy });
    for (const issue of official.issues || []) issues.push(issue.code || "harness-policy-invalid");
  } catch { issues.push("harness-policy-invalid"); }
  return { valid: structural.valid && issues.length === 0 && official.ok !== false, errors: issues, issues, authoritative: true, official };
}

module.exports = { structuralPacketValidation, validatePacketAuthoritative, packetPolicy };
