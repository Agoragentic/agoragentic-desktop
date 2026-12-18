"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createEcosystem, validatePacket, scanProject } = require("../src/ecosystem.cjs");
const { validatePacketAuthoritative } = require("../src/ecosystem-validation.cjs");

function fixture(manifest = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agora-eco-"));
  fs.mkdirSync(path.join(root, ".micro-ecf"));
  if (manifest)
    fs.writeFileSync(
      path.join(root, ".micro-ecf", "harness-export.json"),
      JSON.stringify({
        schema: "agoragentic.agent-os-harness.v1",
        agent_manifest: {
          name: "Demo Agent",
          framework: "local",
          primary_goal: "Prepare a bounded preview",
        },
      }),
    );
  fs.writeFileSync(
    path.join(root, "README.md"),
    "# Demo\n\nLocal project documentation.\n",
  );
  return root;
}

function harness(root) {
  let state = {};
  const saved = [];
  const api = createEcosystem({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    pickFolder: async () => root,
    saveMarkdown: async (name, content) => {
      saved.push({ name, content });
      return path.join(root, name);
    },
  });
  return {
    api,
    get state() {
      return state;
    },
    saved,
  };
}

test("validates the no-spend Micro ECF packet boundary", () => {
  const invalid = {
    schema: "agoragentic.agent-os-harness.v1",
    public_boundary: { no_spend_export: false },
  };
  const result = validatePacket(invalid);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((entry) => entry.includes("no_spend_export")));
});

test("runs an offline preview and retains hashes, proof, and receipt", async () => {
  const root = fixture();
  const { api } = harness(root);
  const run = await api("runPreview", { name: "Local Demo" });
  for (const [key, name] of [["microEcf", "agoragentic-micro-ecf"], ["harnessCore", "agoragentic-harness-core"]]) {
    const locked = require("../package-lock.json").packages["node_modules/" + name].version;
    const installed = require("../node_modules/" + name + "/package.json").version;
    assert.equal(installed, locked);
    assert.equal(run.implementation[key], name + "@" + installed);
  }
  assert.equal(run.validation.valid, true);
  assert.equal(run.proof.status, "passed");
  assert.equal(run.receipt.spend.amount_usdc, 0);
  assert.equal(run.receipt.receipt_boundary.router_invocation_created, false);
  assert.equal(
    run.packet.agent_os_preview_request.deployment_packet.source,
    "public_micro_ecf",
  );
  assert.ok(run.project.files.some((file) => file.sha256));
  for (const ref of Object.values(run.packet.micro_ecf_artifacts)) {
    assert.ok(run.artifacts[ref.replace("#/artifacts/", "")]);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test("blocks secret-like local evidence and never stores its value", async () => {
  const root = fixture();
  const marker = "do-not-retain";
  fs.writeFileSync(path.join(root, "notes.md"), `api_key: ${marker}\n`);
  const { api } = harness(root);
  const run = await api("runRiskReport");
  assert.equal(run.assessment.status, "blocked");
  assert.equal(run.proof.status, "passed");
  assert.equal(run.receipt.evidence.proof_status, run.proof.status);
  assert.equal(run.assessment.supplementalClear, false);
  assert.doesNotMatch(JSON.stringify(run.proof), /do-not-retain/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("exports retained evidence through the save dialog", async () => {
  const root = fixture();
  const { api, saved } = harness(root);
  const run = await api("runHarness");
  const result = await api("exportEvidence", { runId: run.id });
  assert.match(result.path, /agoragentic-evidence-/);
  assert.equal(saved.length, 1);
  assert.match(saved[0].content, /local no-spend preview only/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("blocks an incomplete scan and records bounded omission reasons", async () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, "large.md"), "x".repeat(17000));
  fs.mkdirSync(path.join(root, "a", "b", "c", "d"), { recursive: true });
  fs.writeFileSync(path.join(root, "a", "b", "c", "d", "deep.md"), "hidden tail");
  const scanned = scanProject(root);
  assert.equal(scanned.complete, false);
  assert.ok(scanned.omissionCounts.content_preview_truncated >= 1);
  assert.ok(scanned.omissionCounts.max_depth >= 1);
  const { api } = harness(root);
  const run = await api("runPreview");
  assert.equal(run.assessment.status, "blocked");
  assert.equal(run.assessment.scanComplete, false);
  assert.match(run.validation.errors.join(" "), /project-scan-incomplete/);
  assert.equal(run.proof.checks.scan_complete, false);
  assert.ok(run.project.omissions.length >= 2);
  fs.rmSync(root, { recursive: true, force: true });
});

test("blocks the file-count bound instead of presenting a complete receipt", async () => {
  const root = fixture();
  for (let i = 0; i < 90; i++) fs.writeFileSync(path.join(root, `file-${String(i).padStart(3, "0")}.md`), "bounded");
  const scanned = scanProject(root);
  assert.equal(scanned.complete, false);
  assert.ok(scanned.omissionCounts.max_files >= 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test("authoritative validation rejects malformed nested policy", async () => {
  const root = fixture();
  const { api } = harness(root);
  const run = await api("runPreview");
  const malformed = structuredClone(run.packet);
  malformed.tool_policy = {};
  const result = await validatePacketAuthoritative(malformed);
  assert.equal(result.authoritative, true);
  assert.equal(result.valid, false);
  assert.ok(result.errors.length > 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test("direct validatePacket action uses authoritative validation", async () => {
  const root = fixture();
  const { api } = harness(root);
  const run = await api("runPreview");
  const malformed = structuredClone(run.packet);
  malformed.tool_policy = {};
  const result = await api("validatePacket", { packet: malformed });
  assert.equal(result.authoritative, true);
  assert.equal(result.valid, false);
  assert.ok(result.errors.length > 0);
  fs.rmSync(root, { recursive: true, force: true });
});
