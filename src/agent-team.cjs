"use strict";
const crypto = require("node:crypto");
const capabilityNames = [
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
];
async function riskFor(role, runId) {
  const roles = ["coordinator", "researcher", "verifier", "writer"];
  if (!roles.includes(role)) throw Error("Unknown agent assignment.");
  const { classifyRisk, verifyRiskDecision } = await import(
    "./risk-fork/risk-classifier.mjs"
  );
  // These are installed text-only roles. Risk Fork requires isolation when no remote attestation is present.
  const decision = classifyRisk({
    request_id: runId + ":" + role,
    tool_name: "workspace_" + role,
    capabilities: Object.fromEntries(
      capabilityNames.map((key) => [key, false]),
    ),
    tool_annotations: { readOnlyHint: true, openWorldHint: false },
    owner_policy: { deny_irreversible: true },
  });
  if (
    !verifyRiskDecision(decision) ||
    decision.blocked ||
    decision.level === "IRREVERSIBLE" ||
    (decision.level === "HIGH" &&
      (decision.action !== "RISK_FORK_REQUIRED" ||
        decision.reasons.some(
          (r) =>
            r.level === "HIGH" && r.code !== "mcp_server_attestation_missing",
        )))
  )
    throw Error("Risk Fork denied the operation.");
  return {
    level: decision.level,
    action: decision.action,
    hash: decision.decision_hash,
    boundary: "chromium-sandbox",
  };
}
async function runTeam({
  goal,
  evidence,
  runner,
  receiptKey,
  signal,
  onChild = () => {},
  isolate,
  supplementalGuidance = "",
}) {
  const children = [];
  const indexed = evidence.map((item,index)=>({...item,citation:"S"+(index+1)}));
  const aliases = new Map(indexed.flatMap(item=>[[item.citation,item],[item.ref,item]]));
  function cited(report) {
    const identifiers = [...report.matchAll(/\[([^\]\n]{1,160})\]/g)].map(m=>m[1]);
    return identifiers.length > 0 && identifiers.every(id=>aliases.has(id));
  }
  async function child(role, parentId, assignment, input) {
    const id = crypto.randomUUID(),
      risk = await riskFor(role, receiptKey),
      startedAt = new Date().toISOString();
    const task = {
      id,
      parentId,
      role,
      assignment,
      model: runner.model,
      risk,
      startedAt,
      status: "running",
    };
    onChild({ ...task });
    try {
      if (typeof isolate !== "function")
        throw Error("Risk Fork requires an isolated renderer.");
      const guidance = supplementalGuidance ? " Supplemental guidance: " + supplementalGuidance.slice(0, 1200) : "";
      let { output, isolation } = await isolate({
        role,
        assignment: assignment + guidance,
        evidence: input,
        runner,
        signal,
      });
      if (
        isolation?.kind !== "chromium-sandbox" ||
        isolation.network !== "denied" ||
        !(isolation.pid > 0)
      )
        throw Error("Child isolation could not be confirmed.");
      task.isolation = isolation;
      if(role === "writer" && indexed.length && !cited(String(output))) {
        const revision = await isolate({
          role, assignment:"Revise the draft. Use only the supplied evidence. Cite each factual point in brackets using its exact citation, e.g. [S1].",
          evidence:{evidence:indexed,draft:String(output).slice(0,2200)},runner,signal,
        });
        if(revision.isolation?.kind!=="chromium-sandbox" || revision.isolation.network!=="denied" || !(revision.isolation.pid>0))
          throw Error("Revision isolation could not be confirmed.");
        task.revisions=1;
        if(cited(String(revision.output)))output=revision.output;
        else {
          task.fallback="evidence-excerpts";
          output="The writer could not verify the draft's citations. Available evidence:\n"+
            indexed.slice(0,3).map(item=>item.title+" ["+item.citation+"]: "+String(item.excerpt).slice(0,230)).join("\n");
        }
      }
      Object.assign(task, {
        output,
        finishedAt: new Date().toISOString(),
        status: "completed",
      });
      children.push(task);
      onChild({ ...task });
      return task;
    } catch (e) {
      onChild({
        ...task,
        status: "failed",
        error: e.message,
        finishedAt: new Date().toISOString(),
      });
      throw e;
    }
  }
  const lead = await child("coordinator", null, goal, indexed);
  let plan = {};
  try {
    plan = JSON.parse(lead.output.replace(/^```(?:json)?\s*|\s*```$/gi, ""));
  } catch {}
  const instruction = (x, defaultText) =>
    typeof x === "string" && x.trim()
      ? x.trim().slice(0, 1000)
      : defaultText + " " + goal;
  const research = await child(
    "researcher",
    lead.id,
    instruction(plan.research, "Find workspace evidence for"),
    indexed,
  );
  const verified = await child(
    "verifier",
    research.id,
    "Check the research against the evidence for " + goal,
    { evidence:indexed, research: research.output },
  );
  const writer = await child(
    "writer",
    lead.id,
    instruction(plan.writing, "Prepare a concise next action and draft for"),
    { evidence, research: research.output, verification: verified.output },
  );
  return {
    children,
    report: writer.output,
    citedSources: indexed.filter(x=>writer.output.includes("["+x.citation+"]")||writer.output.includes("["+x.ref+"]")).map(x=>({citation:x.citation,ref:x.ref})),
    revision:writer.revisions||0,
    fallback:writer.fallback||null,
    review: verified.output,
    model: runner.model,
    planSource:
      typeof plan.research === "string" && typeof plan.writing === "string"
        ? "coordinator"
        : "built-in fallback",
  };
}
module.exports = { runTeam, riskFor };
