"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  deterministicId,
  hashCanonical
} = require("../lib/canonical.cjs");
const { fail } = require("../lib/errors.cjs");
const {
  normalizeRepoRoot,
  resolvePathWithinRepo,
  toRepoRelativePath
} = require("../lib/paths.cjs");
const { redactDeep, redactString } = require("../lib/redaction.cjs");
const { requireString } = require("../lib/validation.cjs");

const WORKLOG_FILES = [
  "current.json",
  "history.jsonl",
  "checkpoints.jsonl",
  "finished.json",
  "status.json",
  "handoff.json",
  "work-memory.json"
];
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5_000;
const MAX_TEXT = 8_000;
const MAX_BATCH_CLAIMS = 2_000;

function cap(value, limit = MAX_TEXT) {
  const text = redactString(String(value ?? "")).replace(/\u0000/g, "").trim();
  if (!text) return "";
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function rejectSymlinkComponents(repoRoot, relativePath, { allowMissingLeaf = false } = {}) {
  const root = normalizeRepoRoot(repoRoot, { mustExist: true, realpath: true });
  const pieces = relativePath.split(/[\\/]/).filter(Boolean);
  let cursor = root;
  for (let index = 0; index < pieces.length; index += 1) {
    cursor = path.join(cursor, pieces[index]);
    if (!fs.existsSync(cursor)) {
      if (allowMissingLeaf && index === pieces.length - 1) return;
      fail("ECF_PATH_NOT_FOUND", `Required ECF path does not exist: ${relativePath}.`);
    }
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink()) {
      fail("ECF_SYMLINK_REJECTED", `ECF paths cannot contain symlinks: ${relativePath}.`);
    }
  }
}

function readBoundedFile(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) fail("ECF_SOURCE_NOT_FILE", "ECF source must be a regular file.");
  if (stat.size > MAX_FILE_BYTES) {
    fail("ECF_SOURCE_TOO_LARGE", `ECF source exceeds ${MAX_FILE_BYTES} bytes.`);
  }
  return fs.readFileSync(filePath, "utf8");
}

function parseJsonSource(content, relativePath) {
  try {
    const parsed = JSON.parse(content);
    const values = Array.isArray(parsed) ? parsed : [parsed];
    return {
      rows: values.slice(0, MAX_ROWS).map((value, index) => ({
        value,
        line: Array.isArray(parsed) ? index + 1 : null
      })),
      diagnostics: values.length > MAX_ROWS
        ? [{
            source: relativePath,
            line: null,
            code: "ROW_LIMIT_REACHED",
            message: `Only the first ${MAX_ROWS} rows were considered.`
          }]
        : []
    };
  } catch (error) {
    return {
      rows: [],
      diagnostics: [{
        source: relativePath,
        line: null,
        code: "MALFORMED_JSON",
        message: cap(error.message, 300)
      }]
    };
  }
}

function parseJsonLines(content, relativePath) {
  const rows = [];
  const diagnostics = [];
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length && rows.length < MAX_ROWS; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    if (Buffer.byteLength(line, "utf8") > 256 * 1024) {
      diagnostics.push({
        source: relativePath,
        line: index + 1,
        code: "ROW_TOO_LARGE",
        message: "The JSONL row exceeded 262144 bytes and was skipped."
      });
      continue;
    }
    try {
      rows.push({ value: JSON.parse(line), line: index + 1 });
    } catch (error) {
      diagnostics.push({
        source: relativePath,
        line: index + 1,
        code: "MALFORMED_JSONL",
        message: cap(error.message, 300)
      });
    }
  }
  if (lines.filter((line) => line.trim()).length > MAX_ROWS) {
    diagnostics.push({
      source: relativePath,
      line: null,
      code: "ROW_LIMIT_REACHED",
      message: `Only the first ${MAX_ROWS} non-empty rows were considered.`
    });
  }
  return { rows, diagnostics };
}

function sourceRows(repoRoot, relativePath) {
  rejectSymlinkComponents(repoRoot, relativePath);
  const sourcePath = resolvePathWithinRepo(repoRoot, relativePath, {
    mustExist: true,
    allowRoot: false,
    realpath: true
  });
  const content = readBoundedFile(sourcePath);
  if (relativePath.endsWith(".jsonl")) {
    return parseJsonLines(content, relativePath);
  }
  return parseJsonSource(content, relativePath);
}

function firstText(record, keys, fallback = "") {
  for (const key of keys) {
    const value = record && record[key];
    if (typeof value === "string" && value.trim()) return cap(value);
  }
  return fallback;
}

function stringList(value, maxItems = 20) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => typeof item === "string")
    .slice(0, maxItems)
    .map((item) => cap(item, 2_000))
    .filter(Boolean);
}

function sourceTime(record, fallback) {
  const candidates = [
    record?.at,
    record?.observed_at,
    record?.updated_at,
    record?.created_at,
    record?.finished_at,
    record?.started_at
  ];
  for (const candidate of candidates) {
    const timestamp = Date.parse(candidate);
    if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString();
  }
  return fallback;
}

function workId(record) {
  const value = record?.work_id ?? record?.id ?? record?.session_id ?? null;
  return value === null ? null : cap(value, 256);
}

function inferState(record, relativePath) {
  const raw = String(record?.state || record?.status || "").toLowerCase();
  if (raw.includes("block")) return "blocked";
  if (raw.includes("abandon") || raw.includes("cancel")) return "abandoned";
  if (
    relativePath.endsWith("finished.json") ||
    raw.includes("finish") ||
    raw.includes("complete") ||
    record?.finished === true
  ) {
    return "candidate_done";
  }
  if (raw.includes("progress") || raw.includes("active") || raw.includes("start")) {
    return "in_progress";
  }
  return "open";
}

function claimsFromRecord(record, relativePath) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return [];
  const sanitized = redactDeep(record);
  const claims = [];
  const goal = firstText(sanitized, ["goal", "objective", "current_goal", "task"]);
  const summary = firstText(
    sanitized,
    ["summary", "outcome", "description", "latest_summary", "work_summary"],
    goal
  );
  const nextAction = firstText(
    sanitized,
    ["next_action", "next_prompt", "next_step", "recommended_next_action"]
  );
  const title = firstText(
    sanitized,
    ["title", "name"],
    goal || summary || `ECF worklog record from ${path.posix.basename(relativePath)}`
  );
  const state = inferState(sanitized, relativePath);
  const terminalRecord = relativePath.endsWith("finished.json") &&
    workId(sanitized) !== null;

  if (goal || summary || nextAction || terminalRecord) {
    claims.push({
      type: goal ? "goal" : "checkpoint",
      state,
      title: cap(title, 500),
      summary: cap(summary || title),
      next_action: nextAction || null,
      confidence: 0.65,
      unverified: true
    });
  }

  for (const blocker of stringList(
    sanitized.blockers || sanitized.blocked_by || sanitized.unresolved_blockers
  )) {
    claims.push({
      type: "blocker",
      state: "blocked",
      title: cap(blocker, 500),
      summary: blocker,
      next_action: null,
      confidence: 0.7,
      unverified: true
    });
  }
  for (const item of stringList(
    sanitized.open_loops || sanitized.unfinished_work || sanitized.pending
  )) {
    claims.push({
      type: "open_loop",
      state: "open",
      title: cap(item, 500),
      summary: item,
      next_action: item,
      confidence: 0.7,
      unverified: true
    });
  }
  for (const decision of stringList(sanitized.decisions)) {
    claims.push({
      type: "decision",
      state: "candidate_done",
      title: cap(decision, 500),
      summary: decision,
      next_action: null,
      confidence: 0.65,
      unverified: true
    });
  }
  for (const validation of stringList(
    sanitized.validation || sanitized.validations || sanitized.tests
  )) {
    claims.push({
      type: "validation",
      state: "candidate_done",
      title: cap(validation, 500),
      summary: validation,
      next_action: null,
      confidence: 0.5,
      unverified: true
    });
  }

  return claims.slice(0, 50);
}

function normalizeImport({
  project_id,
  repo_id,
  relativePath,
  line,
  record,
  observed_at
}) {
  const sourceReference = {
    kind: "ecf_core_worklog",
    path: relativePath.split(path.sep).join("/"),
    line,
    work_id: workId(record)
  };
  const redactedRecord = redactDeep(record);
  const sourceDigest = hashCanonical({
    source: sourceReference,
    record: redactedRecord
  });
  const claims = claimsFromRecord(redactedRecord, relativePath);
  const sourceObservedAt = sourceTime(redactedRecord, null);
  const observedAt = sourceObservedAt || new Date(observed_at).toISOString();
  const identity = {
    project_id,
    repo_id,
    source: sourceReference,
    observed_at: sourceObservedAt,
    source_digest: sourceDigest
  };
  return {
    schema: "ecf.memory.import.v1",
    import_id: deterministicId("ecfi", identity, 40),
    project_id,
    repo_id,
    source: sourceReference,
    observed_at: observedAt,
    source_digest: `sha256:${sourceDigest}`,
    claims
  };
}

function importEcfWorklog(repoRoot, {
  project_id,
  repo_id,
  observed_at = new Date().toISOString()
}) {
  requireString(project_id, "project_id", { max: 128 });
  requireString(repo_id, "repo_id", { max: 256 });
  const root = normalizeRepoRoot(repoRoot, { mustExist: true, realpath: true });
  const imports = [];
  const diagnostics = [];
  const sources = [];
  const records = [];
  const seen = new Set();
  let batchClaimCount = 0;

  for (const fileName of WORKLOG_FILES) {
    const relativePath = path.join(".ecf-core", "worklog", fileName);
    const normalizedPath = relativePath.split(path.sep).join("/");
    const candidate = path.join(root, relativePath);
    let candidateStat;
    try {
      candidateStat = fs.lstatSync(candidate);
    } catch (error) {
      if (error.code !== "ENOENT") {
        diagnostics.push({
          source: normalizedPath,
          line: null,
          code: error.code || "ECF_IMPORT_ERROR",
          message: "The ECF source could not be inspected safely."
        });
        sources.push({
          path: normalizedPath,
          present: null,
          complete: false,
          sanitized_digest: null
        });
        continue;
      }
    }
    if (!candidateStat) {
      sources.push({
        path: normalizedPath,
        present: false,
        complete: true,
        sanitized_digest: `sha256:${hashCanonical([])}`
      });
      continue;
    }
    let parsed;
    try {
      parsed = sourceRows(root, relativePath);
    } catch (error) {
      const diagnostic = {
        source: normalizedPath,
        line: null,
        code: error.code || "ECF_IMPORT_ERROR",
        message: cap(error.message, 500)
      };
      diagnostics.push(diagnostic);
      sources.push({
        path: normalizedPath,
        present: true,
        complete: false,
        sanitized_digest: null
      });
      continue;
    }
    diagnostics.push(...parsed.diagnostics);
    const sourceInventory = {
      path: normalizedPath,
      present: true,
      complete: parsed.diagnostics.length === 0,
      sanitized_digest: null
    };
    sources.push(sourceInventory);
    for (const row of parsed.rows) {
      if (!row.value || typeof row.value !== "object" || Array.isArray(row.value)) {
        sourceInventory.complete = false;
        diagnostics.push({
          source: normalizedPath,
          line: row.line,
          code: "ROW_NOT_OBJECT",
          message: "ECF worklog rows must be JSON objects."
        });
        continue;
      }
      const normalized = normalizeImport({
        project_id,
        repo_id,
        relativePath: normalizedPath,
        line: row.line,
        record: row.value,
        observed_at: new Date(observed_at).toISOString()
      });
      const duplicate = seen.has(normalized.import_id);
      if (
        !duplicate &&
        batchClaimCount + normalized.claims.length > MAX_BATCH_CLAIMS
      ) {
        fail(
          "ECF_BATCH_CLAIM_LIMIT_REACHED",
          `ECF import exceeds the ${MAX_BATCH_CLAIMS}-claim batch limit.`
        );
      }
      records.push({
        import_id: normalized.import_id,
        source: normalized.source,
        source_digest: normalized.source_digest,
        claim_count: normalized.claims.length
      });
      if (duplicate) continue;
      seen.add(normalized.import_id);
      imports.push(normalized);
      batchClaimCount += normalized.claims.length;
    }
    sourceInventory.sanitized_digest = sourceInventory.complete
      ? `sha256:${hashCanonical(records
          .filter((record) => record.source.path === normalizedPath)
          .map((record) => ({
            import_id: record.import_id,
            source_digest: record.source_digest,
            claim_count: record.claim_count
          }))
          .sort((left, right) => left.import_id.localeCompare(right.import_id)))}`
      : null;
  }

  return {
    schema: "ecf.memory.import-batch.v1",
    project_id,
    repo_id,
    repository_root: root,
    observed_at: new Date(observed_at).toISOString(),
    imports,
    sources,
    records,
    diagnostics,
    cursor: `sha256:${hashCanonical({
      sources: sources.map((source) => ({
        path: source.path,
        present: source.present,
        complete: source.complete,
        sanitized_digest: source.sanitized_digest
      })),
      records: records.map((record) => ({
        import_id: record.import_id,
        source: record.source,
        source_digest: record.source_digest,
        claim_count: record.claim_count
      })).sort((left, right) => (
        left.import_id.localeCompare(right.import_id)
      ))
    })}`
  };
}

function ownerSafeClaim(claim) {
  return {
    id: requireString(claim.id, "claim.id", { max: 256 }),
    repo_id: requireString(claim.repo_id, "claim.repo_id", { max: 256 }),
    type: requireString(claim.type, "claim.type", { max: 64 }),
    state: requireString(claim.state, "claim.state", { max: 64 }),
    title: cap(claim.title, 500),
    summary: cap(claim.summary),
    next_action: claim.next_action ? cap(claim.next_action, 2_000) : null,
    evidence_ids: [...new Set((claim.evidence_ids || []).filter(
      (value) => typeof value === "string"
    ).map((value) => cap(value, 256)))].sort()
  };
}

function atomicJsonWrite(repoRoot, relativePath, value) {
  const normalizedRelative = relativePath.split(path.sep).join("/");
  const target = resolvePathWithinRepo(repoRoot, normalizedRelative, {
    mustExist: false,
    allowRoot: false,
    realpath: false
  });
  rejectSymlinkComponents(repoRoot, path.dirname(normalizedRelative));
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
    fail("ECF_SYMLINK_REJECTED", `ECF export target cannot be a symlink: ${normalizedRelative}.`);
  }
  const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600
  });
  try {
    fs.renameSync(temporary, target);
  } catch (error) {
    if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
    throw error;
  }
  return toRepoRelativePath(repoRoot, target, {
    mustExist: true,
    allowRoot: false,
    realpath: true
  });
}

function exportOwnerSafeMemory(repoRoot, {
  project_id,
  claims,
  generated_at = new Date().toISOString()
}) {
  requireString(project_id, "project_id", { max: 128 });
  const root = normalizeRepoRoot(repoRoot, { mustExist: true, realpath: true });
  rejectSymlinkComponents(root, ".ecf-core");
  const memoryDir = resolvePathWithinRepo(root, ".ecf-core/memory", {
    mustExist: false,
    allowRoot: false,
    realpath: false
  });
  if (!fs.existsSync(memoryDir)) fs.mkdirSync(memoryDir, { recursive: false, mode: 0o700 });
  rejectSymlinkComponents(root, ".ecf-core/memory");

  const safeClaims = (claims || []).map(ownerSafeClaim);
  const base = {
    schema: "agoragentic.memory.ecf-export.v1",
    project_id,
    generated_at: new Date(generated_at).toISOString(),
    authority: "data_only_verify_sources",
    source: "agoragentic-memory"
  };
  const briefing = {
    ...base,
    claims: safeClaims.slice(0, 20)
  };
  const openLoops = {
    ...base,
    claims: safeClaims.filter((claim) => (
      claim.type === "open_loop" ||
      claim.type === "blocker" ||
      ["open", "in_progress", "blocked"].includes(claim.state)
    )).slice(0, 100)
  };
  const evidenceIndex = {
    ...base,
    evidence: [...new Set(safeClaims.flatMap((claim) => claim.evidence_ids))]
      .sort()
      .map((id) => ({ id }))
  };

  return {
    files: [
      atomicJsonWrite(root, ".ecf-core/memory/briefing.json", briefing),
      atomicJsonWrite(root, ".ecf-core/memory/open-loops.json", openLoops),
      atomicJsonWrite(root, ".ecf-core/memory/evidence-index.json", evidenceIndex)
    ],
    claim_count: safeClaims.length,
    evidence_count: evidenceIndex.evidence.length
  };
}

module.exports = {
  WORKLOG_FILES,
  exportOwnerSafeMemory,
  importEcfWorklog,
  normalizeImport,
  rejectSymlinkComponents
};
