"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { structuralPacketValidation, validatePacketAuthoritative } = require("./ecosystem-validation.cjs");

// Use the lock-derived inventory even for modules that hide package.json.
function implementationId(name) {
  const entry = require("./component-manifest.json").directDependencies.find(dep => dep.name === name);
  if (!entry?.version) throw Error("Missing component version for " + name);
  return name + "@" + entry.version;
}

const MAX_FILES = 80;
const MAX_BYTES = 512 * 1024;
const MAX_DEPTH = 3;
const MAX_PREVIEW_CHARS = 16000;
const SCHEMA = "agoragentic.agent-os.harness.v1";
const allowed = new Set([".md", ".txt", ".json", ".yaml", ".yml"]);
const ignored = new Set([".git", "node_modules", "vendor", "target", "dist"]);

const clone = (value) => JSON.parse(JSON.stringify(value));
const now = () => new Date().toISOString();
const id = (prefix) => `${prefix}_${crypto.randomUUID()}`;
const text = (value, fallback = "") =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

function ensure(state) {
  if (!state.ecosystem || typeof state.ecosystem !== "object")
    state.ecosystem = {};
  for (const key of ["runs", "evidence", "activity", "releaseAudits"])
    if (!Array.isArray(state.ecosystem[key])) state.ecosystem[key] = [];
  return state.ecosystem;
}

function inRoot(root, candidate) {
  const rootReal = fs.realpathSync(root);
  const candidateReal = fs.realpathSync(candidate);
  return (
    candidateReal === rootReal ||
    candidateReal
      .toLowerCase()
      .startsWith(`${rootReal.toLowerCase()}${path.sep}`)
  );
}

function scanProject(folder) {
  const root = fs.realpathSync(folder);
  if (!fs.lstatSync(folder).isDirectory())
    throw new Error("Choose a project folder.");
  const files = [];
  const omissionCounts = Object.create(null);
  const omissions = [];
  const addOmission = (reason, relative, details = {}) => {
    omissionCounts[reason] = (omissionCounts[reason] || 0) + 1;
    if (omissions.length < 32) omissions.push({ reason, path: relative || ".", ...details });
  };
  function walk(current, depth) {
    const currentRelative = path.relative(root, current).replaceAll(path.sep, "/") || ".";
    if (depth > MAX_DEPTH) { addOmission("max_depth", currentRelative); return; }
    if (files.length >= MAX_FILES) { addOmission("max_files", currentRelative); return; }
    for (const entry of fs
      .readdirSync(current, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= MAX_FILES) { addOmission("max_files", path.relative(root, current).replaceAll(path.sep, "/") || "."); break; }
      if (ignored.has(entry.name) || entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (
        !entry.isFile() ||
        !allowed.has(path.extname(entry.name).toLowerCase())
      )
        continue;
      const stat = fs.statSync(full);
      const relative = path.relative(root, full).replaceAll(path.sep, "/");
      if (stat.size > MAX_BYTES) { addOmission("max_bytes", relative, { bytes: stat.size }); continue; }
      if (!inRoot(root, full)) { addOmission("outside_root", relative); continue; }
      const buffer = fs.readFileSync(full);
      const content = buffer.toString("utf8");
      const preview = content.slice(0, MAX_PREVIEW_CHARS);
      if (content.length > MAX_PREVIEW_CHARS) addOmission("content_preview_truncated", relative, { chars: MAX_PREVIEW_CHARS, bytes: stat.size });
      files.push({
        path: relative,
        bytes: stat.size,
        sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
        content: preview,
        scanContent: content,
      });
    }
  }
  walk(root, 0);
  const omissionTotal = Object.values(omissionCounts).reduce((sum, count) => sum + count, 0);
  return { root, files, complete: omissionTotal === 0, omissionCounts, omissions, limits: { maxFiles: MAX_FILES, maxBytes: MAX_BYTES, maxDepth: MAX_DEPTH, maxPreviewChars: MAX_PREVIEW_CHARS } };
}

function validatePacket(packet) {
  return structuralPacketValidation(packet);
}

function manifestFrom(files) {
  const names = [
    ".micro-ecf/harness-export.json",
    ".ecf-core/agent-os-harness.json",
    ".agoragentic/agent-os-harness.json",
  ];
  for (const name of names) {
    const item = files.find((file) => file.path === name);
    if (!item) continue;
    try {
      return { path: name, value: JSON.parse(item.content) };
    } catch {
      return { path: name, value: null, error: "malformed JSON" };
    }
  }
  return null;
}

async function officialLibraries() {
  const [micro, harness] = await Promise.all([
    import("agoragentic-micro-ecf/src/core.mjs"),
    import("agoragentic-harness-core"),
  ]);
  return { micro, harness };
}

async function packetFor(project, options = {}) {
  const { micro } = await officialLibraries();
  const manifest = manifestFrom(project.files);
  const source = manifest?.value || {};
  const agent = source.agent_manifest || {};
  const name = text(
    options.name,
    text(agent.name, path.basename(project.root)),
  );
  const goal = text(
    options.goal,
    text(agent.primary_goal, "Prepare a bounded local agent preview"),
  );
  const policy = micro.createDefaultPolicy(name);
  policy.agent_manifest.primary_goal = goal;
  policy.agent_manifest.framework = text(
    agent.framework,
    policy.agent_manifest.framework,
  );
  policy.agent_manifest.runtime_shape = text(
    agent.runtime_shape,
    policy.agent_manifest.runtime_shape,
  );
  micro.validatePolicy(policy);
  const refs = Object.fromEntries(
    [
      "source_map",
      "policy_summary",
      "context_packet",
      "deployment_preview",
    ].map((key) => [key, "#/artifacts/" + key]),
  );
  const sourceMap = {
    sources: project.files.map((file) => ({
      id: file.path,
      path: file.path,
      hash: file.sha256,
      type: path.extname(file.path).slice(1),
      citation_id: file.path,
      provenance: "desktop-local-file",
    })),
  };
  const artifacts = {
    policy,
    source_map: sourceMap,
    policy_summary: micro.buildPolicySummary(policy),
    context_packet: micro.buildContextPacket(policy, sourceMap),
    deployment_preview: micro.buildDeploymentPreview(policy, refs),
  };
  const packet = micro.buildHarnessPacket(policy, {
    policyPath: "#/artifacts/policy",
    artifactRefs: refs,
  });
  return { packet, artifacts };
}

async function proofFor(project, packet, options = {}, packetValidation = null) {
  const { harness } = await officialLibraries();
  const policy = {
    schema: "agoragentic.harness.policy.v1",
    context_policy: packet.context_policy,
    tool_policy: packet.tool_policy,
    budget_policy: packet.budget_policy,
    approval_policy: packet.approval_policy,
    deployment_policy: packet.deployment_policy,
    memory_policy: packet.memory_policy,
  };
  const agent = {
    schema: "agoragentic.harness.agent.v1",
    ...packet.agent_manifest,
  };
  const harnessProject = { agent, policy };
  const officialValidation = packetValidation?.official || harness.runValidation(harnessProject);
  const proof = harness.createLocalProof(harnessProject, {
    created_at: options.created_at,
  });
  if (project.complete === false) {
    proof.status = "blocked";
    proof.checks = { ...(proof.checks || {}), scan_complete: false };
  }
  const receipt = harness.createLocalReceipt(harnessProject, proof, {
    created_at: options.created_at,
  });
  const supplementalScan = harness.trapScan(
    project.files.map((file) => file.scanContent ?? file.content).join("\n"),
  );
  return { proof, receipt, officialValidation, supplementalScan };
}

function markdown(run) {
  return [
    `# Local ecosystem evidence`,
    ``,
    `- Run: ${run.id}`,
    `- Observed: ${run.observedAt}`,
    `- Project: ${run.project.root}`,
    `- Desktop assessment: ${run.assessment?.status || run.proof.status}`,
    `- Authority: local no-spend preview only`,
    ``,
    `## Agent`,
    ``,
    `- Name: ${run.packet.agent_manifest.name}`,
    `- Goal: ${run.packet.agent_manifest.primary_goal}`,
    ``,
    `## Validation`,
    ``,
    `- Packet valid: ${run.validation.valid}`,
    `- Files inspected: ${run.project.files.length}`,
    `- Trap scan clear: ${run.proof.checks.trap_scan_clear}`,
    ``,
    "```json",
    JSON.stringify(
      {
        files: run.project.files,
        packet: run.packet,
        artifacts: run.artifacts,
        proof: run.proof,
        receipt: run.receipt,
        assessment: run.assessment,
        supplemental: run.supplemental,
      },
      null,
      2,
    ),
    "```",
    "",
  ].join("\n");
}

function createEcosystem({ getState, updateState, pickFolder, saveMarkdown, openExternal }) {
  if (
    typeof getState !== "function" ||
    typeof updateState !== "function" ||
    typeof pickFolder !== "function"
  )
    throw new Error("Ecosystem requires state and folder picker");
  return async (action, payload = {}) => {
    const state = getState();
    const store = ensure(state);
    if (action === "searchIntegrations") return require("./integration-discovery.cjs").searchIntegrations(payload);
    if (action === "openIntegrationGuide") {
      const guide = require("./integration-discovery.cjs").integrationGuide(payload?.id);
      if (typeof openExternal !== "function") throw Error("Opening integration guides is unavailable.");
      await openExternal(guide.url);
      return guide;
    }
    if (action === "snapshot") return clone(store);
    if (action === "validatePacket") return validatePacketAuthoritative(payload.packet);
    if (
      action === "runPreview" ||
      action === "runHarness" ||
      action === "runRiskReport"
    ) {
      const chosen = await pickFolder();
      if (!chosen) return { cancelled: true };
      const project = scanProject(chosen);
      const { packet, artifacts } = await packetFor(project, payload);
      const packetValidation = await validatePacketAuthoritative(packet);
      const evidence = await proofFor(project, packet, payload, packetValidation);
      const validation = {
        valid: project.complete !== false && packetValidation.valid && evidence.officialValidation.ok,
        errors: [...new Set([
          ...packetValidation.errors,
          ...(project.complete === false ? ["project-scan-incomplete"] : []),
          ...(evidence.officialValidation.issues || []).map((issue) => issue.code),
        ])],
      };
      const proof = evidence.proof;
      const assessment = {
        status:
          validation.valid && !evidence.supplementalScan.blocked
            ? proof.status
            : "blocked",
        packetValid: packetValidation.valid,
        scanComplete: project.complete !== false,
        supplementalClear: !evidence.supplementalScan.blocked,
      };
      const run = {
        id: id("eco"),
        observedAt: now(),
        mode:
          action === "runRiskReport"
            ? "supplemental-local-risk-inspection"
            : action === "runHarness"
              ? "harness-core-official"
              : "micro-ecf-official",
        implementation: {
          microEcf: implementationId("agoragentic-micro-ecf"),
          harnessCore: implementationId("agoragentic-harness-core"),
        },
        project: {
          root: project.root,
          files: project.files.map(({ path: filePath, bytes, sha256 }) => ({
            path: filePath,
            bytes,
            sha256,
          })),
          complete: project.complete !== false,
          omissions: project.omissions || [],
          omissionCounts: project.omissionCounts || {},
          limits: project.limits || null,
        },
        packet,
        artifacts,
        validation,
        officialValidation: evidence.officialValidation,
        proof,
        assessment,
        receipt: evidence.receipt,
        supplemental: {
          trapScan: evidence.supplementalScan,
          note: "Bounded desktop inspection; not an independent Risk Fork execution.",
        },
        manifest: manifestFrom(project.files)?.path || null,
      };
      updateState((next) => {
        const target = ensure(next);
        target.runs.push(run);
        target.runs=target.runs.slice(-40);
        target.evidence.unshift({
          id: run.id,
          title: `${run.mode}: ${packet.agent_manifest.name}`,
          observedAt: run.observedAt,
          status: assessment.status,
          scope: "local selected folder; no-spend preview",
          runId: run.id,
        });
        target.evidence=target.evidence.slice(0,40);
        target.activity.unshift({ at: run.observedAt, action, runId: run.id });
        target.activity=target.activity.slice(0,100);
        return run;
      });
      return clone(run);
    }
    if (action === "classifyRisk") {
      const capabilities = {
        read_file: { filesystem_read: true },
        write_file: { filesystem_write: true },
        publish: { publication: true },
        spend: { wallet_or_payment: true },
        send_message: { communication: true },
      };
      if (!Object.hasOwn(capabilities, payload.operation))
        throw new Error("Choose an operation to assess.");
      const { classifyRisk, verifyRiskDecision } = await import(
        "./risk-fork/risk-classifier.mjs"
      );
      const decision = classifyRisk({
        request_id: id("assessment"),
        mcp_phase: "tools/call",
        tool_name: payload.operation,
        capabilities: capabilities[payload.operation],
      });
      if (!verifyRiskDecision(decision))
        throw new Error("Risk Fork decision verification failed.");
      updateState((s) => {
        const e = ensure(s);
        e.decisions ??= [];
        e.decisions.unshift(decision);
        e.decisions = e.decisions.slice(0, 30);
      });
      return decision;
    }
    // Release readiness, with agoragentic-premortem-golden-loop: a read-only audit of the folder you pick (premortem
    // risks, Golden Loop stages, suggested fixes). It never applies fixes or writes into the folder, and makes no
    // network calls; the full report is kept here and can be saved as Markdown.
    if (action === "runReleaseAudit") {
      const chosen = await pickFolder();
      if (!chosen) return { cancelled: true };
      const core = await import("agoragentic-premortem-golden-loop/src/core.mjs");
      const a = await core.runAudit({ repo: chosen, skipNetwork: true });
      const p = a.effective_audit.premortem, g = a.effective_audit.golden_loop;
      const audit = {
        id: "rel_" + require("node:crypto").randomUUID().slice(0, 12), observedAt: new Date().toISOString(), folder: path.basename(chosen), root: chosen,
        // The verdict comes from the folder itself; the plan premortem part needs a plan, which a folder check has none of.
        status: a.doctor?.status === "blocked" ? "blocked" : a.effective_audit.receipt?.pass ? "ready" : "needs_fixes", score: p.summary?.score ?? null,
        risks: (p.risks || []).slice(0, 8).map((r) => ({ severity: r.severity, title: String(r.title || r.id).slice(0, 160), evidence: (r.evidence || []).slice(0, 3).map((e) => String(e).slice(0, 200)), more: Math.max(0, (r.evidence || []).length - 3) })),
        stages: (g.stages || []).map((s) => ({ id: s.id, status: s.status })),
        // The plan also lists existing documents. Only offer outstanding work.
        fixes: (a.healing?.plan?.actions || [])
          .filter(action => action.type === "create_file")
          .slice(0, 8).map(x => ({
            title: String(x.title || x.id).slice(0, 120),
            target: String(x.target || "").slice(0, 160),
            reason: String(x.reason || "").slice(0, 240),
          })),
        markdown: core.renderAuditSummaryMarkdown(a).slice(0, 60000),
      };
      updateState((next) => { const target = ensure(next); target.releaseAudits.unshift(audit); target.releaseAudits = target.releaseAudits.slice(0, 5); });
      return clone(audit);
    }
    if (action === "exportReleaseAudit") {
      if (typeof saveMarkdown !== "function") throw new Error("Markdown export is unavailable");
      const audit = store.releaseAudits.find((item) => item.id === payload.auditId);
      if (!audit) throw new Error("That release check is gone.");
      const saved = await saveMarkdown(`release-check-${audit.folder.replace(/[^\w.-]+/g, "-")}.md`, audit.markdown);
      return saved ? { path: saved } : { cancelled: true };
    }
    if (action === "exportEvidence") {
      if (typeof saveMarkdown !== "function")
        throw new Error("Markdown export is unavailable");
      const run = store.runs.find((item) => item.id === payload.runId);
      if (!run) throw new Error("Evidence run not found");
      const saved = await saveMarkdown(
        `agoragentic-evidence-${run.id}.md`,
        markdown(run),
      );
      return saved ? { path: saved } : { cancelled: true };
    }
    throw new Error(`Unknown ecosystem action: ${action}`);
  };
}

async function prepareProjectNoteContext(task,sources) {
  const selected={root:task.root,files:sources.map(s=>({path:s.name,content:s.excerpt,sha256:s.sha256,bytes:s.bytes}))};
  const built=await packetFor(selected,{name:"Agoragentic project note",goal:task.objective});
  const packetValidation=await validatePacketAuthoritative(built.packet);
  if(!packetValidation.valid)throw Error("Micro ECF or Harness could not validate this local context policy.");
  const proof=await proofFor(selected,built.packet,{},packetValidation);
  if(!proof.officialValidation.ok || proof.supplementalScan.blocked || proof.status === "blocked")
    throw Error("Harness review held this task. Review the selected excerpts or revise the goal.");
  const packet=built.artifacts.context_packet;
  const citations=packet.citations.map(c=>({name:c.path,sha256:c.hash}));
  if(citations.length!==sources.length || !sources.every(s=>citations.some(c=>c.name===s.name && c.sha256===s.sha256)))
    throw Error("Context citations no longer match the selected sources.");
  return {schema:"agoragentic.desktop.project-context.v1",citations,proofId:proof.proof.proof_id,
    policyReceipt:proof.receipt.receipt_id,classification:"local-governance",sourceCount:sources.length};
}
module.exports = { createEcosystem, validatePacket, scanProject, prepareProjectNoteContext };
