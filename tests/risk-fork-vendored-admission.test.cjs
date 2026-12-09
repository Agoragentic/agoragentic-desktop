"use strict";

// Focused regression coverage for the vendored Risk Fork admission helper.
// The desktop ships unmodified Risk Fork sources under src/risk-fork. The
// classifier role gate in src/agent-team.cjs imports that helper, so a stale
// copy silently weakens SkillSpector admission (missing-analyzer coverage and
// normalized-report binding were fixed upstream after the previous pin).
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");
const RISK_FORK_DIR = path.join(ROOT, "src", "risk-fork");
const REVIEWED_UPSTREAM_COMMIT = "8dbab8036d15e026070f31baf2bbaea1452f1f60";
const REVIEWED_ADMISSION_SHA256 = "9cae23b3b5c2e7bd7488ffdaa2061d451b63240d35c3aa9a4384873b73234def";
const CAPABILITY_NAMES = [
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

function sha256Lf(file) {
  return crypto.createHash("sha256")
    .update(fs.readFileSync(file).toString("utf8").replace(/\r\n?/g, "\n"), "utf8")
    .digest("hex");
}

function importModule(name) {
  return import(pathToFileURL(path.join(RISK_FORK_DIR, name)).href);
}

test("vendored Risk Fork admission helper is the reviewed upstream revision", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "component-manifest.json"), "utf8"));
  const riskFork = manifest.vendored.find((tree) => tree.root === "src/risk-fork");
  assert.ok(riskFork, "src/risk-fork must stay in the generated component manifest");
  const admissionFile = riskFork.files.find((entry) => entry.path === "src/risk-fork/skillspector-admission.mjs");
  assert.ok(admissionFile, "the admission helper must stay in the vendored tree");
  assert.equal(admissionFile.sha256Utf8Lf, REVIEWED_ADMISSION_SHA256);
  assert.equal(sha256Lf(path.join(RISK_FORK_DIR, "skillspector-admission.mjs")), REVIEWED_ADMISSION_SHA256);

  const declared = manifest.declaredUpstreamRefs.find(
    (entry) => entry.url.includes("Agoragentic/agoragentic-integrations/tree/"),
  );
  assert.ok(declared, "the Risk Fork upstream declaration must stay in the manifest");
  assert.equal(declared.ref, REVIEWED_UPSTREAM_COMMIT);
  assert.equal(declared.status, "declared-not-source-verified");

  const notices = fs.readFileSync(path.join(ROOT, "THIRD-PARTY-NOTICES.txt"), "utf8");
  assert.ok(notices.includes(`/tree/${REVIEWED_UPSTREAM_COMMIT}/risk-fork`),
    "THIRD-PARTY-NOTICES.txt must declare the same reviewed upstream revision");
});

test("the vendored admission helper fails closed and keeps the desktop role gate working", async () => {
  const admission = await importModule("skillspector-admission.mjs");
  assert.equal(typeof admission.verifySkillSpectorAdmissionEvidence, "function");
  assert.equal(typeof admission.SkillSpectorAdmissionError, "function");
  assert.throws(
    () => admission.verifySkillSpectorAdmissionEvidence(null),
    admission.SkillSpectorAdmissionError,
    "unparseable admission evidence must fail closed",
  );

  const { classifyRisk, verifyRiskDecision } = await importModule("risk-classifier.mjs");
  const decision = classifyRisk({
    request_id: "vendored-admission-test:coordinator",
    tool_name: "workspace_coordinator",
    capabilities: Object.fromEntries(CAPABILITY_NAMES.map((key) => [key, false])),
    tool_annotations: { readOnlyHint: true, openWorldHint: false },
    owner_policy: { deny_irreversible: true },
  });
  assert.equal(verifyRiskDecision(decision), true, "the classifier decision must still verify");
  assert.equal(decision.blocked, false);
  assert.equal(decision.action, "RISK_FORK_REQUIRED");
  assert.match(decision.decision_hash, /^sha256:[a-f0-9]{64}$/);
});
