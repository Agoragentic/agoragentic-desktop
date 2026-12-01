"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { hashCanonical } = require("./lib/canonical.cjs");
const { fail } = require("./lib/errors.cjs");
const { hardenOwnerOnlyDirectory } = require("./lib/private-paths.cjs");
const { redactDeep, redactString } = require("./lib/redaction.cjs");
const { openLedger, MEMORY_STATES } = require("./core/ledger.cjs");
const {
  captureGitSnapshot,
  repositoryIdentity,
  resolveRepository,
  runGit
} = require("./git/ingest.cjs");
const {
  exportOwnerSafeMemory,
  importEcfWorklog
} = require("./ecf/adapter.cjs");
const {
  buildDailySummary,
  buildWeeklySummary
} = require("./consolidate/index.cjs");
const { suggestNext: rankNext } = require("./recommendation/index.cjs");
const {
  mineSkillCandidates,
  normalizeSkillMiningOptions
} = require("./mining/skill-candidates.cjs");
const {
  createStage: createSkillOptStage,
  deleteBridgeArtifacts: deleteSkillOptBridgeArtifacts,
  inspectStage: inspectSkillOptStage,
  reviewStage: reviewSkillOptStage,
  rollbackStage: rollbackSkillOptStage,
  stageView: skillOptStageView
} = require("./skillopt/bridge.cjs");
const {
  formatBriefing,
  selectRelevantClaims
} = require("./retrieval/index.cjs");

const DATABASE_NAME = "agoragentic-memory.sqlite";
const ALL_STATES = [...MEMORY_STATES];
const ACTIVE_STATES = ["open", "in_progress", "blocked", "candidate_done"];
const MAX_AGGREGATE_ITEMS = 2_000;
const MAX_ECF_SOURCE_BOUNDARIES = 7;
const FORGET_BATCH_OPERATION = "control.memories_forgotten";
const MAX_PROMPT_RECALL_TERMS = 6;
const MAX_SUPERSEDES = 32;
const MAX_GIT_STATUS_BYTES = 2 * 1024 * 1024;
const MAX_SKILL_MINING_REPOSITORIES = 64;
const MAX_SKILL_MINING_INLINE_EVIDENCE = 64;
const ECF_LIFECYCLE_PATHS = new Set([
  ".ecf-core/worklog/current.json",
  ".ecf-core/worklog/finished.json"
]);
const PROMPT_IDENTIFIER_PREFIXES = new Set([
  "bug",
  "issue",
  "mr",
  "pr",
  "task",
  "ticket"
]);
const PROMPT_RECALL_STOP_WORDS = new Set([
  "about",
  "again",
  "also",
  "and",
  "are",
  "can",
  "continue",
  "could",
  "for",
  "from",
  "have",
  "into",
  "just",
  "need",
  "please",
  "that",
  "the",
  "their",
  "then",
  "this",
  "through",
  "use",
  "using",
  "want",
  "with",
  "would"
]);

function isoNow(clock) {
  const value = clock();
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("clock must return a valid date");
  return date.toISOString();
}

function cap(value, limit) {
  const text = redactString(String(value ?? "")).replace(/\u0000/g, "").trim();
  return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 1))}…`;
}

function meaningfulPromptRecallTerms(value) {
  const tokens = String(value || "")
    .normalize("NFC")
    .match(/[\p{L}\p{N}_-]+/gu) || [];
  const indexed = tokens.map((token, index) => ({
    token,
    normalized: token.toLowerCase(),
    index
  }));
  const identifierPairs = indexed.slice(0, -1)
    .filter((item, index) => (
      PROMPT_IDENTIFIER_PREFIXES.has(item.normalized) &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(indexed[index + 1].token) &&
      /\d/.test(indexed[index + 1].token)
    ))
    .map((item, index) => ({
      token: `${item.token} ${indexed[item.index + 1].token}`,
      normalized: `${item.normalized} ${indexed[item.index + 1].normalized}`,
      index: item.index,
      identifier: true
    }));
  return uniqueBy(
    [
      ...identifierPairs,
      ...indexed
      .filter((item) => (
        item.normalized.length >= 3 &&
        !PROMPT_RECALL_STOP_WORDS.has(item.normalized)
      ))
      .sort((left, right) => (
        right.normalized.length - left.normalized.length ||
        left.index - right.index
      ))
    ],
    (item) => item.normalized
  ).slice(0, MAX_PROMPT_RECALL_TERMS).map((item) => item.token);
}

function normalizeEcfPath(value) {
  return String(value || "").replace(/\\/g, "/");
}

function isEcfSourceBoundary(memory) {
  return memory?.metadata?.ecf_source_boundary === true;
}

function isEcfReconciliationArtifact(memory) {
  return memory?.metadata?.ecf_role_removed === true ||
    memory?.metadata?.ecf_record_removed === true ||
    memory?.metadata?.reconciliation_bridge === true;
}

function ecfReconciliationSourceLine(source) {
  const sourcePath = normalizeEcfPath(source.path);
  return source.work_id != null && ECF_LIFECYCLE_PATHS.has(sourcePath)
    ? null
    : source.line ?? null;
}

function ecfRecordReconciliationKey(scope, source) {
  const workId = source.work_id ?? null;
  return hashCanonical({
    project_id: scope.project_id,
    repo_id: scope.repo_id,
    source_path: normalizeEcfPath(source.path),
    work_id: workId,
    source_line: ecfReconciliationSourceLine(source)
  });
}

function ecfClaimReconciliationKey(scope, item, claimRole, claimRoleIndex) {
  const workId = item.source.work_id ?? null;
  return hashCanonical({
    project_id: scope.project_id,
    repo_id: scope.repo_id,
    source_path: normalizeEcfPath(item.source.path),
    work_id: workId,
    source_line: ecfReconciliationSourceLine(item.source),
    claim_role: claimRole,
    claim_role_index: claimRoleIndex
  });
}

function ecfLifecycleReconciliationKey(scope, source, claimRole, claimRoleIndex) {
  if (source.work_id == null || !ECF_LIFECYCLE_PATHS.has(normalizeEcfPath(source.path))) {
    return null;
  }
  return hashCanonical({
    project_id: scope.project_id,
    repo_id: scope.repo_id,
    work_id: source.work_id,
    claim_role: claimRole,
    claim_role_index: claimRoleIndex
  });
}

function captureTestSourceState(repositoryPath) {
  const headOutput = runGit(
    repositoryPath,
    ["rev-parse", "--verify", "HEAD"],
    { allowFailure: true }
  );
  const headCandidate = String(headOutput || "").trim().toLowerCase();
  const head = /^[a-f0-9]{7,64}$/.test(headCandidate) ? headCandidate : null;
  const statusOutput = runGit(
    repositoryPath,
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    {
      allowFailure: true,
      maxBuffer: MAX_GIT_STATUS_BYTES
    }
  );
  const statusAvailable = statusOutput !== null;
  const redactedStatus = statusAvailable ? redactString(statusOutput) : "";
  const parts = redactedStatus.split("\u0000");
  let dirtyPathCount = 0;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part || part.length < 3) continue;
    dirtyPathCount += 1;
    if (/[RC]/.test(part.slice(0, 2)) && parts[index + 1]) index += 1;
  }
  const statusDigest = hashCanonical({
    available: statusAvailable,
    porcelain_v1_z: redactedStatus
  });
  return {
    digest: hashCanonical({
      head,
      status_digest: statusDigest
    }),
    head,
    status_digest: statusDigest,
    dirty_path_count: dirtyPathCount,
    status_available: statusAvailable
  };
}

function prepareDataDirectory(input) {
  if (typeof input !== "string" || !input.trim()) {
    throw new TypeError("dataDir must be a non-empty path");
  }
  const requested = path.resolve(input);
  const root = path.parse(requested).root;
  const home = path.resolve(os.homedir());
  const codexHome = path.resolve(process.env.CODEX_HOME || path.join(home, ".codex"));
  if ([root, home, codexHome].some((dangerous) => requested === dangerous)) {
    fail("UNSAFE_DATA_DIRECTORY", "The memory data directory cannot be a filesystem, home, or Codex root.");
  }
  const resolved = hardenOwnerOnlyDirectory(requested);
  if ([path.parse(resolved).root, home, codexHome].some((dangerous) => resolved === dangerous)) {
    fail("UNSAFE_DATA_DIRECTORY", "The resolved memory data directory is too broad.");
  }
  return resolved;
}

function samePath(left, right) {
  const a = path.normalize(left);
  const b = path.normalize(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function safeIdentifier(value, fallback) {
  const normalized = String(value || "")
    .normalize("NFC")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\.git$/i, "")
    .replace(/[^A-Za-z0-9._/-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || fallback;
}

function parseRemoteIdentity(remote) {
  const value = String(remote || "").trim();
  if (!value) return null;
  let pathname = value;
  const scp = value.match(/^[^@]+@[^:]+:(.+)$/);
  if (scp) pathname = scp[1];
  else {
    try {
      const url = new URL(value);
      pathname = url.pathname;
    } catch {
      pathname = value;
    }
  }
  const pieces = pathname
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .split("/")
    .filter(Boolean);
  if (pieces.length < 2) return null;
  return safeIdentifier(pieces.slice(-2).join("/"), null);
}

function decodeGitCursor(value) {
  if (typeof value !== "string" || !value) return {};
  if (/^[a-f0-9]{7,64}$/i.test(value)) return { since_sha: value };
  try {
    const parsed = JSON.parse(value);
    if (
      parsed?.schema !== "agoragentic.memory.git-cursor.v1" ||
      (parsed.base !== null && !/^[a-f0-9]{7,64}$/i.test(parsed.base)) ||
      !/^[a-f0-9]{7,64}$/i.test(parsed.target) ||
      !Number.isInteger(parsed.skip) ||
      parsed.skip < 0
    ) {
      return {};
    }
    return {
      since_sha: parsed.base,
      target_sha: parsed.target,
      skip_commits: parsed.skip
    };
  } catch {
    return {};
  }
}

function publicScope(repository) {
  return {
    project_id: repository.scope.project_id,
    repo_id: repository.scope.repo_id
  };
}

function uniqueBy(items, key) {
  const seen = new Set();
  return items.filter((item) => {
    const value = key(item);
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

function evidenceIds(memory) {
  return (memory.evidence || []).map((item) => item.evidence_id || item.id).filter(Boolean);
}

function replayedReceipt(receipt) {
  return {
    receipt_id: receipt.receipt_id,
    request_id: receipt.request_id,
    operation: receipt.operation,
    request_hash: receipt.request_hash,
    event_id: receipt.event_id,
    created_at: receipt.created_at,
    replayed: true
  };
}

function pageOffset(cursor) {
  if (!cursor) return 0;
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Number.isInteger(value.offset) || value.offset < 0 || value.offset > 100_000) {
      throw new Error("invalid offset");
    }
    return value.offset;
  } catch {
    fail("INVALID_CURSOR", "The pagination cursor is invalid.");
  }
}

function nextCursor(offset, limit, total) {
  return offset + limit < total
    ? Buffer.from(JSON.stringify({ offset: offset + limit }), "utf8").toString("base64url")
    : null;
}

function sortMemories(items) {
  return [...items].sort((a, b) => (
    Number(b.salience || 0) - Number(a.salience || 0) ||
    String(b.observed_at || b.updated_at || "").localeCompare(
      String(a.observed_at || a.updated_at || "")
    ) ||
    String(a.id).localeCompare(String(b.id))
  ));
}

function newestMemory(items) {
  return [...items].sort((a, b) => (
    String(b.verified_at || b.observed_at || b.updated_at || "").localeCompare(
      String(a.verified_at || a.observed_at || a.updated_at || "")
    ) ||
    Number(b.salience || 0) - Number(a.salience || 0) ||
    String(a.id).localeCompare(String(b.id))
  ))[0] || null;
}

function isActiveGoal(memory) {
  return memory.type === "goal" &&
    ["open", "in_progress", "blocked"].includes(memory.state);
}

function isActiveIntent(memory) {
  return memory.type === "intent" &&
    ["open", "in_progress", "blocked"].includes(memory.state);
}

function isBlocker(memory) {
  return (memory.type === "blocker" || memory.state === "blocked") &&
    ["proposed", "open", "in_progress", "blocked"].includes(memory.state);
}

function isOpenLoop(memory) {
  return memory.type === "open_loop" &&
    ["proposed", "open", "in_progress", "blocked"].includes(memory.state);
}

function isTelemetry(memory) {
  return memory?.metadata?.telemetry_only === true ||
    memory?.metadata?.mcp_call === true;
}

function ecfWorkScopeKey(memory) {
  const source = memory?.metadata?.ecf_source;
  const projectId = memory?.project_id ?? memory?.scope?.project_id;
  const repoId = memory?.repo_id ?? memory?.scope?.repo_id;
  if (
    source?.kind !== "ecf_core_worklog" ||
    source.work_id == null ||
    !projectId ||
    !repoId
  ) {
    return null;
  }
  return hashCanonical({
    project_id: projectId,
    repo_id: repoId,
    work_id: source.work_id
  });
}

function isTerminalEcfClaim(memory) {
  return ["candidate_done", "verified_done"].includes(memory?.state) &&
    normalizeEcfPath(memory?.metadata?.ecf_source?.path) ===
      ".ecf-core/worklog/finished.json" &&
    !isEcfSourceBoundary(memory) &&
    memory?.metadata?.ecf_role_removed !== true &&
    memory?.metadata?.ecf_record_removed !== true &&
    memory?.metadata?.reconciliation_bridge !== true &&
    ecfWorkScopeKey(memory) !== null;
}

function isTaskDrivingClaim(memory) {
  return isActiveGoal(memory) ||
    isActiveIntent(memory) ||
    isBlocker(memory) ||
    isOpenLoop(memory) ||
    (
      Boolean(memory?.next_action) &&
      ["proposed", "open", "in_progress", "blocked", "candidate_done"]
        .includes(memory?.state)
    );
}

function composeBriefingClaims(pool, requestedLimit, now) {
  const limit = Math.max(5, Math.min(20, requestedLimit || 8));
  const liveOrdered = withoutSuperseded(sortMemories(pool))
    .filter((item) => !isTelemetry(item) && !isEcfSourceBoundary(item));
  const terminalEcfClaims = liveOrdered.filter(isTerminalEcfClaim);
  const terminalEcfWorkScopes = new Set(
    terminalEcfClaims.map(ecfWorkScopeKey)
  );
  const ordered = liveOrdered.filter((item) => !(
    !isTerminalEcfClaim(item) &&
    isTaskDrivingClaim(item) &&
    terminalEcfWorkScopes.has(ecfWorkScopeKey(item))
  ));
  const actionableOrdered = ordered.filter((item) => !isTerminalEcfClaim(item));
  const explicitGoal = newestMemory(ordered.filter(isActiveGoal));
  const terminalPrimaryClaims = terminalEcfClaims.filter((item) => (
    item.type === "goal" || item.type === "checkpoint"
  ));
  const terminalEcfGoal = newestMemory(
    terminalPrimaryClaims.length > 0
      ? terminalPrimaryClaims
      : terminalEcfClaims
  );
  const goal = explicitGoal ||
    newestMemory(ordered.filter(isActiveIntent)) ||
    terminalEcfGoal;
  const lastVerified = newestMemory(ordered.filter((item) => item.state === "verified_done"));
  const blockerCandidates = actionableOrdered.filter(isBlocker);
  const openLoopCandidates = actionableOrdered.filter(isOpenLoop);
  const preliminarySuggestions = rankNext(actionableOrdered, {
    goal_id: goal?.id || null,
    limit: 3,
    min_confidence: 0.5,
    now
  });
  const nextActionClaim = preliminarySuggestions.length > 0
    ? actionableOrdered.find((item) => (
        item.id === preliminarySuggestions[0].memory_id
      )) || null
    : openLoopCandidates.find((item) => item.next_action) || null;
  const selected = [];
  const selectedIds = new Set();
  const add = (item) => {
    if (!item || selected.length >= limit || selectedIds.has(item.id)) return;
    selected.push(item);
    selectedIds.add(item.id);
  };

  add(goal);
  add(lastVerified);
  add(blockerCandidates[0]);
  add(openLoopCandidates.find((item) => !selectedIds.has(item.id)));
  add(nextActionClaim);

  for (const item of blockerCandidates.slice(1)) add(item);
  for (const item of openLoopCandidates) add(item);
  for (const item of ordered) add(item);

  return {
    claims: selected,
    explicitGoal,
    terminalEcfGoal,
    goal,
    lastVerified,
    nextActionClaim,
    blockerCandidateCount: blockerCandidates.length,
    openLoopCandidateCount: openLoopCandidates.length
  };
}

function withoutSuperseded(items) {
  const superseded = new Set(items.flatMap((item) => item.supersedes || []));
  return items.filter((item) => !superseded.has(item.id));
}

function boundedUnique(values, limit = 8, maxChars = 500) {
  return uniqueBy(
    values
      .map((value) => cap(value, maxChars))
      .filter(Boolean),
    (value) => value.toLowerCase()
  ).slice(0, limit);
}

function visibleLines(value) {
  return boundedUnique(
    String(value || "")
      .split(/\r?\n/)
      .map((line) => line
        .replace(/^\s{0,3}#{1,6}\s*/, "")
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
        .replace(/\*\*/g, "")
        .trim())
      .filter(Boolean),
    40,
    500
  );
}

function deriveCheckpointDetails(claims, visibleMessage, event) {
  const lines = visibleLines(visibleMessage);
  const activeClaims = claims.filter((claim) => (
    ACTIVE_STATES.includes(claim.state) &&
    claim.type !== "checkpoint"
  ));
  const decisions = boundedUnique([
    ...claims
      .filter((claim) => claim.type === "decision")
      .map((claim) => claim.summary || claim.title),
    ...lines.filter((line) => /\b(?:decision|decided|chose|selected|will use)\b/i.test(line))
  ]);
  const validation = boundedUnique([
    ...claims
      .filter((claim) => claim.type === "validation")
      .map((claim) => `${claim.title}: ${claim.summary}`),
    ...lines.filter((line) => (
      /\b(?:test|tests|validation|validated|verified|check|checks)\b/i.test(line) &&
      /\b(?:pass|passed|fail|failed|green|red|complete|ran|run)\b/i.test(line)
    ))
  ]);
  const unfinished = boundedUnique([
    ...activeClaims
      .filter((claim) => (
        ["goal", "open_loop", "blocker"].includes(claim.type) ||
        (lines.length === 0 && claim.type === "intent")
      ))
      .map((claim) => claim.next_action || claim.summary || claim.title),
    ...lines.filter((line) => (
      /\b(?:blocked|pending|remaining|unfinished|not yet|still need|todo|open loop)\b/i.test(line)
    )).map((line) => line.replace(
      /^(?:unfinished|remaining|todo|open loop)\s*:\s*/i,
      ""
    ))
  ]);
  const changedFiles = boundedUnique(
    claims.flatMap((claim) => (
      Array.isArray(claim.metadata?.affected_paths) ? claim.metadata.affected_paths : []
    )),
    32,
    4_096
  );
  let nextAction = null;
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(
      /^(?:next(?:\s+action|\s+step)?|recommended\s+next\s+action)\s*[:\-]\s*(.+)$/i
    );
    if (match?.[1]) {
      nextAction = cap(match[1], 2_000);
      break;
    }
    if (
      /^(?:next(?:\s+action|\s+step)?|recommended\s+next\s+action)\s*:?\s*$/i
        .test(lines[index]) &&
      lines[index + 1]
    ) {
      nextAction = cap(lines[index + 1], 2_000);
      break;
    }
  }
  nextAction ||= activeClaims.find((claim) => claim.next_action)?.next_action || null;
  const summary = event === "Stop" && lines.length > 0
    ? cap(lines.slice(0, 4).join(" "), 2_000)
    : `Preserved ${claims.length} structured session observation(s) at ${event}.`;
  return {
    summary,
    next_action: nextAction,
    decisions,
    changed_files: changedFiles,
    validation_observations: validation,
    unfinished_work: unfinished
  };
}

function evidenceView(evidence, repository, includeExcerpt = false) {
  const result = {
    evidence_id: evidence.evidence_id || evidence.id,
    id: evidence.evidence_id || evidence.id,
    kind: evidence.kind,
    uri: evidence.source,
    repo_id: repository?.scope?.repo_id || null,
    observed_at: evidence.observed_at,
    admissible: Boolean(evidence.admissible),
    outcome: evidence.outcome,
    digest: evidence.digest ? `sha256:${evidence.digest}` : null
  };
  if (includeExcerpt) result.excerpt = cap(evidence.summary, 2_000);
  return result;
}

function memoryEvidenceViews(memories, repositories) {
  const byScope = new Map(repositories.map((item) => [item.scope.scope_key, item]));
  return uniqueBy(
    memories.flatMap((memory) => (memory.evidence || []).map((evidence) => (
      evidenceView(evidence, byScope.get(memory.scope.scope_key), false)
    ))),
    (item) => item.evidence_id
  );
}

class MemoryService {
  constructor({ dataDir, clock = () => new Date(), mode = "local" }) {
    this.clock = clock;
    this.mode = mode;
    this.dataDir = prepareDataDirectory(dataDir);
    this.databasePath = path.join(this.dataDir, DATABASE_NAME);
    if (fs.existsSync(this.databasePath) && fs.lstatSync(this.databasePath).isSymbolicLink()) {
      fail("UNSAFE_DATABASE_PATH", "The managed database file cannot be a symlink.");
    }
    this.ledger = openLedger({ databasePath: this.databasePath, clock });
    this.closed = false;
    this.hookWarnings = new Map();
  }

  #now() {
    return isoNow(this.clock);
  }

  #assertOpen() {
    if (this.closed) fail("SERVICE_CLOSED", "The memory service is closed.");
  }

  #allRepositories() {
    this.#assertOpen();
    if (typeof this.ledger.listAllRepositories === "function") {
      return this.ledger.listAllRepositories();
    }
    if (typeof this.ledger.store.listAllRepositories === "function") {
      return this.ledger.store.listAllRepositories();
    }
    return [];
  }

  #repositoriesForProject(projectId) {
    return this.ledger.listRepositories({ project_id: projectId });
  }

  #findRegisteredRoot(root) {
    return this.#allRepositories().filter((item) => samePath(item.repo_path, root));
  }

  #deriveRepository(root, projectId, repoId) {
    const identity = repositoryIdentity(root);
    const remote = runGit(root, ["config", "--get", "remote.origin.url"], {
      allowFailure: true
    });
    const remoteId = parseRemoteIdentity(remote);
    const derivedRepoId = repoId || remoteId || safeIdentifier(
      `local/${path.basename(root)}-${identity.identity_digest.slice(-8)}`,
      `local/repository-${identity.identity_digest.slice(-8)}`
    );
    const derivedProjectId = projectId || process.env.AGORAGENTIC_MEMORY_PROJECT_ID ||
      safeIdentifier(`local/${path.basename(root)}`, "local/project");
    return {
      scope: {
        project_id: derivedProjectId,
        repo_id: derivedRepoId
      },
      root,
      identity,
      remote_id: remoteId
    };
  }

  #registerDerived(derived, requestId, metadata = {}) {
    this.ledger.registerRepository({
      scope: derived.scope,
      request_id: requestId || `register-${hashCanonical({
        scope: derived.scope,
        root: derived.root
      }).slice(0, 32)}`,
      actor: "agoragentic-memory-service",
      repo_path: derived.root,
      metadata: {
        ...metadata,
        identity_digest: derived.identity.identity_digest,
        remote_id: derived.remote_id
      }
    });
    return this.#repositoriesForProject(derived.scope.project_id)
      .find((item) => item.scope.repo_id === derived.scope.repo_id);
  }

  #resolveRepositories(args = {}, { autoRegister = true, requireOne = false } = {}) {
    this.#assertOpen();
    let repositories = [];
    if (args.project_id && args.repo_id) {
      repositories = this.#repositoriesForProject(args.project_id)
        .filter((item) => item.scope.repo_id === args.repo_id);
      if (repositories.length === 0 && args.cwd && autoRegister) {
        const root = resolveRepository(args.cwd);
        repositories = [this.#registerDerived(
          this.#deriveRepository(root, args.project_id, args.repo_id)
        )];
      }
    } else if (args.project_id) {
      repositories = this.#repositoriesForProject(args.project_id);
      if (args.cwd) {
        const root = resolveRepository(args.cwd);
        repositories = repositories.filter((item) => samePath(item.repo_path, root));
        if (repositories.length === 0 && autoRegister) {
          repositories = [this.#registerDerived(this.#deriveRepository(
            root,
            args.project_id,
            args.repo_id
          ))];
        }
      }
    } else if (args.cwd) {
      const root = resolveRepository(args.cwd);
      repositories = this.#findRegisteredRoot(root);
      if (repositories.length === 0 && autoRegister) {
        repositories = [this.#registerDerived(this.#deriveRepository(root))];
      }
    } else {
      const registered = this.#allRepositories();
      try {
        const root = resolveRepository(process.cwd());
        repositories = this.#findRegisteredRoot(root);
        if (repositories.length === 0 && autoRegister) {
          repositories = [this.#registerDerived(this.#deriveRepository(root))];
        } else if (repositories.length === 0 && registered.length > 0) {
          repositories = registered;
        }
      } catch {
        repositories = registered;
      }
    }
    repositories = repositories.filter(Boolean);
    if (repositories.length === 0) {
      fail("REPOSITORY_NOT_REGISTERED", "No matching repository is registered.");
    }
    if (requireOne && repositories.length !== 1) {
      fail("AMBIGUOUS_REPOSITORY", "This operation requires exactly one repository scope.");
    }
    return repositories;
  }

  #findMemory(memoryId) {
    if (typeof this.ledger.findMemoryScope === "function") {
      const located = this.ledger.findMemoryScope({ memory_id: memoryId });
      if (!located) return null;
      const scope = {
        project_id: located.project_id,
        repo_id: located.repo_id
      };
      const memory = this.ledger.getMemory({ scope, memory_id: memoryId });
      return { scope, memory };
    }
    const matches = [];
    for (const repository of this.#allRepositories()) {
      const memory = this.ledger.getMemory({
        scope: publicScope(repository),
        memory_id: memoryId
      });
      if (memory) matches.push({ scope: publicScope(repository), memory });
    }
    if (matches.length > 1) fail("MEMORY_ID_COLLISION", "Memory ID matched multiple scopes.");
    return matches[0] || null;
  }

  #findEvidence(evidenceId) {
    if (typeof this.ledger.findEvidenceScope === "function") {
      const located = this.ledger.findEvidenceScope({ evidence_id: evidenceId });
      if (!located) return null;
      const scope = {
        project_id: located.project_id,
        repo_id: located.repo_id
      };
      const evidence = this.ledger.getEvidence({ scope, evidence_id: evidenceId });
      return { scope, evidence };
    }
    const matches = [];
    for (const repository of this.#allRepositories()) {
      const scope = publicScope(repository);
      const evidence = this.ledger.getEvidence({ scope, evidence_id: evidenceId });
      if (evidence) matches.push({ scope, evidence });
    }
    if (matches.length > 1) fail("EVIDENCE_ID_COLLISION", "Evidence ID matched multiple scopes.");
    return matches[0] || null;
  }

  #allClaims(
    repositories,
    states = ALL_STATES,
    query = "",
    {
      excludeTelemetry = false,
      observedFrom = undefined,
      observedTo = undefined
    } = {}
  ) {
    const groups = repositories.map((repository) => this.ledger.searchMemories({
      scope: publicScope(repository),
      query,
      states,
      limit: 100,
      exclude_telemetry: excludeTelemetry,
      observed_from: observedFrom,
      observed_to: observedTo
    }));
    const result = withoutSuperseded(sortMemories(groups.flat())).slice(0, MAX_AGGREGATE_ITEMS);
    Object.defineProperty(result, "source_truncated", {
      value: groups.some((items) => items.length === 100),
      enumerable: false
    });
    return result;
  }

  async registerRepository(args) {
    const root = resolveRepository(args.cwd || args.repo_path || process.cwd());
    const derived = this.#deriveRepository(root, args.project_id, args.repo_id);
    const repository = this.#registerDerived(
      derived,
      args.request_id,
      { explicitly_registered: true }
    );
    return {
      registered: true,
      project_id: repository.scope.project_id,
      repo_id: repository.scope.repo_id,
      repo_path: repository.repo_path
    };
  }

  async listRepositories(args) {
    const repositories = args.project_id
      ? this.#repositoriesForProject(args.project_id)
      : this.#allRepositories();
    return {
      repositories: repositories.map((item) => ({
        project_id: item.scope.project_id,
        repo_id: item.scope.repo_id,
        repo_path: item.repo_path,
        registered_at: item.registered_at,
        updated_at: item.updated_at
      }))
    };
  }

  async ingestGit(args = {}) {
    const repositories = this.#resolveRepositories(args, {
      autoRegister: true,
      requireOne: Boolean(args.repo_id || args.cwd)
    });
    const results = [];
    for (const repository of repositories) {
      const scope = publicScope(repository);
      const cursor = this.ledger.getCursor({ scope, source: "git" });
      const cursorState = decodeGitCursor(cursor?.cursor || cursor?.cursor_value || null);
      const maxCommits = Number.isInteger(args.max_commits)
        ? Math.max(1, Math.min(100, args.max_commits))
        : 100;
      const snapshot = captureGitSnapshot(repository.repo_path, {
        ...cursorState,
        max_commits: maxCommits,
        observed_at: this.#now()
      });
      const repositoryResult = this.ledger.transaction(() => {
      const recorded = [];
      const topologyClaims = this.ledger.searchMemories({
        scope,
        query: "Local Git topology snapshot",
        states: ACTIVE_STATES,
        limit: 100,
        exclude_telemetry: true
      });
      const dirtyClaims = this.ledger.searchMemories({
        scope,
        query: "Uncommitted local Git work",
        states: ACTIVE_STATES,
        limit: 100,
        exclude_telemetry: true
      });
      for (const commit of snapshot.commits) {
        const digest = hashCanonical({
          repo_id: scope.repo_id,
          sha: commit.sha,
          parents: commit.parents,
          authored_at: commit.authored_at,
          changes: commit.changes,
          diff_stat: commit.diff_stat
        });
        const result = this.ledger.recordMemory({
          scope,
          request_id: `git-commit-${hashCanonical({
            sha: commit.sha,
            observed_at: snapshot.observed_at
          }).slice(0, 40)}`,
          actor: "local-git-ingestor",
          memory: {
            session_id: null,
            type: "commit",
            state: "candidate_done",
            title: cap(commit.subject || `Commit ${commit.sha.slice(0, 12)}`, 256),
            summary: cap(
              `Observed local commit ${commit.sha} with ${commit.diff_stat.files} changed file(s), ` +
              `${commit.diff_stat.added} addition(s), and ${commit.diff_stat.deleted} deletion(s).`,
              16 * 1024
            ),
            next_action: null,
            confidence: 1,
            salience: 0.65,
            sensitivity: "private",
            observed_at: snapshot.observed_at,
            supersedes: [],
            metadata: {
              sha: commit.sha,
              parents: commit.parents,
              authored_at: commit.authored_at,
              affected_paths: commit.changes.map((item) => item.path),
              diff_stat: commit.diff_stat,
              untrusted_subject: true
            }
          },
          evidence: [{
            kind: "git_commit",
            outcome: "confirmed",
            source: `git:${scope.repo_id}:${commit.sha}`,
            observed_at: snapshot.observed_at,
            digest,
            summary: `Local Git object ${commit.sha} was present when observed.`,
            metadata: {
              sha: commit.sha,
              repository: scope.repo_id
            }
          }]
        });
        recorded.push(result.memory_id);
      }
      const previousDirty = dirtyClaims.filter((claim) => (
        claim.metadata?.git_dirty_snapshot === true
      )).slice(0, 32);
      const statusDigest = hashCanonical({
        head: snapshot.head,
        status: snapshot.status
      });
      if (snapshot.status.entries.length > 0) {
        const unchangedDirty = previousDirty.find((claim) => (
          claim.metadata?.status_digest === statusDigest
        ));
        if (!unchangedDirty) {
          const statusResult = this.ledger.recordMemory({
            scope,
            request_id: `git-status-${statusDigest.slice(0, 32)}`,
            actor: "local-git-ingestor",
            memory: {
              session_id: null,
              type: "artifact",
              state: "in_progress",
              title: "Uncommitted local Git work",
              summary: cap(
                `${snapshot.status.entries.length} staged, unstaged, or untracked path observation(s) ` +
                `were present on ${snapshot.branch || "detached HEAD"}.`,
                16 * 1024
              ),
              next_action: "Review the cited Git status and explicitly commit, preserve, or discard the work.",
              confidence: 1,
              salience: 0.85,
              sensitivity: "private",
              observed_at: snapshot.observed_at,
              supersedes: previousDirty.map((claim) => claim.id),
              metadata: {
                git_dirty_snapshot: true,
                status_digest: statusDigest,
                branch: snapshot.branch,
                head: snapshot.head,
                affected_paths: snapshot.status.entries.map((item) => item.path),
                untracked_count: snapshot.status.entries.filter((item) => (
                  item.index === "?" && item.worktree === "?"
                )).length
              }
            },
            evidence: [{
              kind: "git_status",
              outcome: "observed",
              source: `git:${scope.repo_id}:status`,
              observed_at: snapshot.observed_at,
              digest: statusDigest,
              summary: "A bounded local Git status snapshot was observed.",
              metadata: {
                branch: snapshot.branch,
                head: snapshot.head,
                path_count: snapshot.status.entries.length
              }
            }]
          });
          recorded.push(statusResult.memory_id);
        }
      } else if (previousDirty.length > 0) {
        const cleanResult = this.ledger.recordMemory({
          scope,
          request_id: `git-clean-${hashCanonical({
            status_digest: statusDigest,
            supersedes: previousDirty.map((claim) => claim.id)
          }).slice(0, 32)}`,
          actor: "local-git-ingestor",
          memory: {
            session_id: null,
            type: "validation",
            state: "candidate_done",
            title: "Previously observed uncommitted work is no longer present",
            summary: "The current bounded Git status is clean; this supersedes the cited dirty-work snapshot.",
            next_action: null,
            confidence: 1,
            salience: 0.65,
            sensitivity: "private",
            observed_at: snapshot.observed_at,
            supersedes: previousDirty.map((claim) => claim.id),
            metadata: {
              git_dirty_snapshot_cleared: true,
              status_digest: statusDigest,
              branch: snapshot.branch,
              head: snapshot.head
            }
          },
          evidence: [{
            kind: "git_status",
            outcome: "clean",
            source: `git:${scope.repo_id}:status`,
            observed_at: snapshot.observed_at,
            digest: statusDigest,
            summary: "A bounded local Git status snapshot was clean.",
            metadata: {
              branch: snapshot.branch,
              head: snapshot.head,
              path_count: 0
            }
          }]
        });
        recorded.push(cleanResult.memory_id);
      }
      const staleBranchCutoff = Date.parse(snapshot.observed_at) - 30 * 24 * 60 * 60 * 1000;
      const staleBranches = snapshot.branches.filter((item) => (
        item.name !== snapshot.branch &&
        Number.isFinite(Date.parse(item.committed_at)) &&
        Date.parse(item.committed_at) < staleBranchCutoff
      )).map((item) => item.name).slice(0, 50);
      const topology = {
        branch: snapshot.branch,
        detached: snapshot.detached,
        head: snapshot.head,
        branches: snapshot.branches,
        worktrees: snapshot.worktrees,
        reflog_signals: snapshot.reflog_signals
      };
      const topologyDigest = hashCanonical(topology);
      const previousTopology = topologyClaims.filter((claim) => (
        claim.metadata?.git_topology_snapshot === true
      )).slice(0, 32);
      if (!previousTopology.some((claim) => (
        claim.metadata?.topology_digest === topologyDigest
      ))) {
        const topologyResult = this.ledger.recordMemory({
          scope,
          request_id: `git-topology-${topologyDigest.slice(0, 32)}`,
          actor: "local-git-ingestor",
          memory: {
            session_id: null,
            type: "artifact",
            state: "candidate_done",
            title: "Local Git topology snapshot",
            summary: `${snapshot.branches.length} branch(es), ${snapshot.worktrees.length} worktree(s), ` +
              `and ${snapshot.reflog_signals.length} recent reflog signal(s) were observed.`,
            next_action: null,
            confidence: 1,
            salience: 0.45,
            sensitivity: "private",
            observed_at: snapshot.observed_at,
            supersedes: previousTopology.map((claim) => claim.id),
            metadata: {
              git_topology_snapshot: true,
              topology_digest: topologyDigest,
              stale_branch: staleBranches.length > 0,
              stale_branches: staleBranches,
              branch: snapshot.branch,
              detached: snapshot.detached,
              head: snapshot.head,
              branches: snapshot.branches.slice(0, 30).map((item) => ({
                name: cap(item.name, 256),
                sha: item.sha,
                committed_at: item.committed_at
              })),
              worktrees: snapshot.worktrees.slice(0, 10).map((item) => ({
                path: cap(item.path, 512),
                head: item.head || null,
                branch: item.branch ? cap(item.branch, 256) : null,
                detached: Boolean(item.detached),
                locked: Boolean(item.locked),
                prunable: Boolean(item.prunable)
              })),
              reflog_signals: snapshot.reflog_signals.slice(0, 8).map((item) => ({
                sha: item.sha,
                selector: cap(item.selector, 128),
                relative_selector: cap(item.relative_selector, 128),
                action: cap(item.action, 192)
              }))
            }
          },
          evidence: [{
            kind: "git_status",
            outcome: "observed",
            source: `git:${scope.repo_id}:topology`,
            observed_at: snapshot.observed_at,
            digest: topologyDigest,
            summary: "A bounded local branch, worktree, and reflog topology snapshot was observed.",
            metadata: {
              branch_count: snapshot.branches.length,
              worktree_count: snapshot.worktrees.length,
              reflog_signal_count: snapshot.reflog_signals.length
            }
          }]
        });
        recorded.push(topologyResult.memory_id);
      }
      if (snapshot.cursor.next) {
        const expectedCursorHash = cursor?.cursor_hash || null;
        this.ledger.setCursor({
          scope,
          request_id: `git-cursor-${hashCanonical({
            scope,
            next: snapshot.cursor.next,
            expected_cursor_hash: expectedCursorHash
          }).slice(0, 32)}`,
          actor: "local-git-ingestor",
          source: "git",
          cursor: snapshot.cursor.next,
          expected_cursor_hash: expectedCursorHash
        });
      }
      return {
        project_id: scope.project_id,
        repo_id: scope.repo_id,
        branch: snapshot.branch,
        head: snapshot.head,
        dirty_paths: snapshot.status.entries.length,
        commits_observed: snapshot.commits.length,
        commit_backlog: snapshot.cursor.remaining_commits,
        history_truncated: snapshot.cursor.truncated,
        memory_ids: recorded,
        source_digest: snapshot.source_digest
      };
      });
      results.push(repositoryResult);
    }
    return { repositories: results };
  }

  #boundedSupersedes({
    scope,
    predecessorIds,
    namespace,
    actor,
    observedAt,
    evidence,
    metadata = {}
  }) {
    let current = [...new Set(predecessorIds)].sort();
    let level = 0;
    while (current.length > MAX_SUPERSEDES) {
      const next = [];
      for (let index = 0; index < current.length; index += MAX_SUPERSEDES) {
        const supersedes = current.slice(index, index + MAX_SUPERSEDES);
        const bridgeKey = hashCanonical({
          namespace,
          level,
          index: index / MAX_SUPERSEDES,
          supersedes
        });
        const bridge = this.ledger.recordMemory({
          scope,
          request_id: `reconciliation-bridge-${bridgeKey.slice(0, 40)}`,
          actor,
          memory: {
            session_id: null,
            type: "validation",
            state: "candidate_done",
            title: "Bounded reconciliation bridge",
            summary: "A bounded internal marker preserves complete supersession history.",
            next_action: null,
            confidence: 1,
            salience: 0,
            sensitivity: "private",
            observed_at: observedAt,
            supersedes,
            metadata: {
              ...metadata,
              reconciliation_bridge: true,
              reconciliation_bridge_key: bridgeKey,
              reconciliation_bridge_level: level
            }
          },
          evidence: [evidence]
        });
        next.push(bridge.memory_id);
      }
      current = next;
      level += 1;
    }
    return current;
  }

  async importEcf(args = {}) {
    const repositories = this.#resolveRepositories(args, {
      autoRegister: false,
      requireOne: Boolean(args.repo_id || args.cwd)
    });
    const results = [];
    for (const repository of repositories) {
      const scope = publicScope(repository);
      const previousCursor = this.ledger.getCursor({ scope, source: "ecf-core" });
      const batch = importEcfWorklog(repository.repo_path, {
        ...scope,
        observed_at: this.#now()
      });
      const batchClaimCount = batch.imports.reduce(
        (total, item) => total + item.claims.length,
        0
      );
      if (batchClaimCount > MAX_AGGREGATE_ITEMS) {
        fail(
          "ECF_BATCH_CLAIM_LIMIT_REACHED",
          `ECF import contains ${batchClaimCount} claims; the reconciliation limit is ${MAX_AGGREGATE_ITEMS}.`
        );
      }
      const repositoryResult = this.ledger.transaction(() => {
        const initialReconciliationState =
          this.ledger.listLiveEcfReconciliationState({ scope });
        const initialLiveEcfClaims = initialReconciliationState.filter((claim) => (
          !isEcfSourceBoundary(claim) &&
          !isEcfReconciliationArtifact(claim)
        ));
        const initialSourceBoundaries = initialReconciliationState.filter(
          isEcfSourceBoundary
        );
        const initialReconciliationArtifacts = initialReconciliationState.filter(
          isEcfReconciliationArtifact
        );
        const sourceStatus = new Map(
          (batch.sources || []).map((source) => [normalizeEcfPath(source.path), source])
        );
        const sourceBoundaries = new Map();
        const sourceArtifacts = new Map();
        const addSourceMemory = (index, memory) => {
          const source = memory.metadata?.ecf_source;
          if (
            !source ||
            source.kind !== "ecf_core_worklog" ||
            typeof source.path !== "string"
          ) {
            fail(
              "ECF_RECONCILIATION_IDENTITY_MISSING",
              "A live ECF reconciliation row lacks its bounded source identity."
            );
          }
          const sourcePath = normalizeEcfPath(source.path);
          const memories = index.get(sourcePath) || [];
          memories.push(memory);
          index.set(sourcePath, memories);
        };
        for (const boundary of initialSourceBoundaries) {
          addSourceMemory(sourceBoundaries, boundary);
        }
        for (const artifact of initialReconciliationArtifacts) {
          addSourceMemory(sourceArtifacts, artifact);
        }
        const hasLegacyClaims = initialLiveEcfClaims.some((claim) => (
          typeof claim.metadata?.ecf_reconciliation_key !== "string" ||
          typeof claim.metadata?.ecf_claim_role !== "string" ||
          !Number.isInteger(claim.metadata?.ecf_claim_role_index)
        ));
        const knownSourcePaths = new Set(sourceStatus.keys());
        const boundaryStateCurrent =
          initialLiveEcfClaims.length <= MAX_AGGREGATE_ITEMS &&
          initialSourceBoundaries.length <= MAX_ECF_SOURCE_BOUNDARIES &&
          initialReconciliationArtifacts.length === 0 &&
          [...sourceBoundaries.entries()].every(([sourcePath, boundaries]) => (
            knownSourcePaths.has(sourcePath) && boundaries.length === 1
          )) &&
          [...sourceStatus.entries()].every(([sourcePath, source]) => {
            if (source.complete !== true) return true;
            const boundaries = sourceBoundaries.get(sourcePath) || [];
            return boundaries.length === 1 &&
              boundaries[0].metadata?.ecf_source_sanitized_digest ===
                source.sanitized_digest &&
              boundaries[0].metadata?.ecf_source_present === source.present &&
              boundaries[0].metadata?.ecf_source_complete === true;
          });
        if (
          previousCursor?.cursor === batch.cursor &&
          !hasLegacyClaims &&
          boundaryStateCurrent
        ) {
          return {
            project_id: scope.project_id,
            repo_id: scope.repo_id,
            imports: batch.imports.length,
            memories: batchClaimCount,
            diagnostics: batch.diagnostics,
            cursor: batch.cursor
          };
        }

        const memoryIds = [];
        const active = new Map();
        const byRecord = new Map();
        const byRole = new Map();
        const byLifecycleRole = new Map();
        const legacyByRecord = new Map();
        const incomingRecords = new Map(
          (batch.records || []).map((record) => [
            ecfRecordReconciliationKey(scope, record.source),
            record
          ])
        );
        const lifecyclePriority = (sourcePath) => {
          const normalizedPath = normalizeEcfPath(sourcePath);
          if (normalizedPath.endsWith("/finished.json")) return 3;
          if (normalizedPath.endsWith("/status.json")) return 2;
          if (normalizedPath.endsWith("/current.json")) return 1;
          return 0;
        };
        const addToIndex = (index, key, id) => {
          if (!key) return;
          const ids = index.get(key) || new Set();
          ids.add(id);
          index.set(key, ids);
        };
        const removeFromIndex = (index, key, id) => {
          if (!key) return;
          const ids = index.get(key);
          if (!ids) return;
          ids.delete(id);
          if (ids.size === 0) index.delete(key);
        };
        const addActive = (entry) => {
          active.set(entry.id, entry);
          addToIndex(byRecord, entry.recordKey, entry.id);
          addToIndex(byRole, entry.roleKey, entry.id);
          addToIndex(byLifecycleRole, entry.lifecycleRoleKey, entry.id);
        };
        const deactivate = (ids) => {
          for (const id of ids) {
            const entry = active.get(id);
            if (!entry) continue;
            active.delete(id);
            removeFromIndex(byRecord, entry.recordKey, id);
            removeFromIndex(byRole, entry.roleKey, id);
            removeFromIndex(byLifecycleRole, entry.lifecycleRoleKey, id);
          }
        };
        const entriesFor = (index, key) => (
          [...(index.get(key) || [])].map((id) => active.get(id)).filter(Boolean)
        );
        const ecfEvidence = (source, observedAt, digest, summary, metadata = {}) => ({
          kind: "ecf_worklog",
          outcome: "observed",
          source: `${source.path}${source.line ? `:${source.line}` : ""}`,
          observed_at: observedAt,
          digest: String(digest || batch.cursor).replace(/^sha256:/, ""),
          summary,
          metadata: {
            work_id: source.work_id ?? null,
            ...metadata
          }
        });
        const entryFromClaim = (claim, {
          source = claim.metadata?.ecf_source,
          role = claim.metadata?.ecf_claim_role,
          roleIndex = claim.metadata?.ecf_claim_role_index,
          roleKey = claim.metadata?.ecf_reconciliation_key
        } = {}) => ({
          id: claim.id,
          claim,
          source,
          recordKey: ecfRecordReconciliationKey(scope, source),
          role,
          roleIndex,
          roleKey,
          lifecycleRoleKey: ecfLifecycleReconciliationKey(
            scope,
            source,
            role,
            roleIndex
          )
        });
        const recordMarker = ({
          kind,
          entries,
          source,
          importId,
          sourceDigest,
          observedAt,
          role,
          roleIndex,
          roleKey,
          title,
          summary,
          extraMetadata = {}
        }) => {
          const predecessorIds = entries.map((entry) => entry.id);
          const evidence = ecfEvidence(
            source,
            observedAt,
            sourceDigest,
            summary,
            {
              import_id: importId,
              claim_role: role,
              claim_role_index: roleIndex
            }
          );
          const bridgeMetadata = {
            ecf_import_id: importId,
            ecf_source: source,
            ecf_claim_role: role,
            ecf_claim_role_index: roleIndex,
            ecf_reconciliation_key: roleKey,
            unverified: true
          };
          const supersedes = this.#boundedSupersedes({
            scope,
            predecessorIds,
            namespace: `ecf-${kind}-${batch.cursor}-${roleKey}`,
            actor: "ecf-core-adapter",
            observedAt,
            evidence,
            metadata: bridgeMetadata
          });
          const marker = this.ledger.recordMemory({
            scope,
            request_id: `ecf-${kind}-${hashCanonical({
              cursor: batch.cursor,
              import_id: importId,
              role,
              role_index: roleIndex,
              predecessors: predecessorIds
            }).slice(0, 40)}`,
            actor: "ecf-core-adapter",
            memory: {
              session_id: null,
              type: "validation",
              state: "candidate_done",
              title: cap(title, 256),
              summary,
              next_action: null,
              confidence: 0.65,
              salience: 0.45,
              sensitivity: "private",
              observed_at: observedAt,
              supersedes,
              metadata: {
                ...bridgeMetadata,
                ecf_source_digest: sourceDigest,
                ecf_claim_index: entries[0]?.claim?.metadata?.ecf_claim_index ?? null,
                ecf_snapshot_cursor: batch.cursor,
                ...extraMetadata
              }
            },
            evidence: [evidence]
          });
          deactivate(predecessorIds);
          const publicMarker = this.ledger.getMemory({
            scope,
            memory_id: marker.memory_id
          });
          addSourceMemory(sourceArtifacts, publicMarker);
          memoryIds.push(marker.memory_id);
          return publicMarker;
        };

        for (const prior of initialLiveEcfClaims) {
          const source = prior.metadata?.ecf_source;
          if (
            !source ||
            source.kind !== "ecf_core_worklog" ||
            typeof source.path !== "string"
          ) {
            fail(
              "ECF_RECONCILIATION_IDENTITY_MISSING",
              "A live ECF claim lacks its bounded source identity."
            );
          }
          const role = prior.metadata?.ecf_claim_role;
          const roleIndex = prior.metadata?.ecf_claim_role_index;
          const roleKey = prior.metadata?.ecf_reconciliation_key;
          const recordKey = ecfRecordReconciliationKey(scope, source);
          if (
            typeof role !== "string" ||
            !Number.isInteger(roleIndex) ||
            roleIndex < 0 ||
            typeof roleKey !== "string"
          ) {
            const legacy = legacyByRecord.get(recordKey) || [];
            legacy.push({ id: prior.id, claim: prior, source, recordKey });
            legacyByRecord.set(recordKey, legacy);
            continue;
          }
          addActive(entryFromClaim(prior));
        }

        for (const legacyEntries of legacyByRecord.values()) {
          const byImport = new Map();
          for (const entry of legacyEntries) {
            const importId = entry.claim.metadata?.ecf_import_id;
            const entries = byImport.get(importId) || [];
            entries.push(entry);
            byImport.set(importId, entries);
          }
          for (const [legacyImportId, importEntries] of byImport) {
            const byMemoryId = new Map(importEntries.map((entry) => [entry.id, entry]));
            const recoveredByMemoryId = new Map();
            for (let index = 0; index < 50; index += 1) {
              const receipt = this.ledger.getReceipt({
                scope,
                request_id: `${legacyImportId}-${index}`
              });
              const memoryId = receipt?.result?.memory_id;
              if (
                byMemoryId.has(memoryId) &&
                !recoveredByMemoryId.has(memoryId)
              ) {
                recoveredByMemoryId.set(memoryId, {
                  ...byMemoryId.get(memoryId),
                  legacyIndex: index
                });
              }
            }
            const recovered = [...recoveredByMemoryId.values()];
            if (recovered.length === importEntries.length) {
              const roleIndexes = new Map();
              for (const entry of recovered.sort((left, right) => (
                left.legacyIndex - right.legacyIndex
              ))) {
                const role = entry.claim.type;
                const roleIndex = roleIndexes.get(role) || 0;
                roleIndexes.set(role, roleIndex + 1);
                addActive(entryFromClaim(entry.claim, {
                  source: entry.source,
                  role,
                  roleIndex,
                  roleKey: ecfClaimReconciliationKey(
                    scope,
                    { source: entry.source },
                    role,
                    roleIndex
                  )
                }));
              }
              continue;
            }
            const entriesByRole = new Map();
            for (const entry of importEntries) {
              const entries = entriesByRole.get(entry.claim.type) || [];
              entries.push(entry);
              entriesByRole.set(entry.claim.type, entries);
            }
            if ([...entriesByRole.values()].some((entries) => entries.length !== 1)) {
              fail(
                "ECF_LEGACY_IDENTITY_AMBIGUOUS",
                "Legacy ECF claims could not be mapped to role indexes without ambiguity."
              );
            }
            for (const [role, [entry]] of entriesByRole) {
              addActive(entryFromClaim(entry.claim, {
                source: entry.source,
                role,
                roleIndex: 0,
                roleKey: ecfClaimReconciliationKey(
                  scope,
                  { source: entry.source },
                  role,
                  0
                )
              }));
            }
          }
        }

        for (const item of batch.imports) {
          const recordKey = ecfRecordReconciliationKey(scope, item.source);
          const sourceBoundaryPredecessorIds = (
            sourceBoundaries.get(normalizeEcfPath(item.source.path)) || []
          ).map((boundary) => boundary.id).sort();
          const roleIndexes = new Map();
          const incomingRoleKeys = new Set();
          let firstClaim = true;
          for (let index = 0; index < item.claims.length; index += 1) {
            const claim = item.claims[index];
            const claimRole = claim.type;
            const claimRoleIndex = roleIndexes.get(claimRole) || 0;
            roleIndexes.set(claimRole, claimRoleIndex + 1);
            const reconciliationKey = ecfClaimReconciliationKey(
              scope,
              item,
              claimRole,
              claimRoleIndex
            );
            const lifecycleRoleKey = ecfLifecycleReconciliationKey(
              scope,
              item.source,
              claimRole,
              claimRoleIndex
            );
            incomingRoleKeys.add(reconciliationKey);
            const candidates = new Map(
              entriesFor(byRole, reconciliationKey).map((entry) => [entry.id, entry])
            );
            if (lifecycleRoleKey) {
              for (const entry of entriesFor(byLifecycleRole, lifecycleRoleKey)) {
                if (
                  lifecyclePriority(entry.source.path) <=
                  lifecyclePriority(item.source.path)
                ) {
                  candidates.set(entry.id, entry);
                }
              }
            }
            if (firstClaim) {
              for (const entry of entriesFor(byRecord, recordKey)) {
                if (entry.claim.metadata?.ecf_legacy_upgrade === true) {
                  candidates.set(entry.id, entry);
                }
              }
              if (lifecycleRoleKey) {
                for (const entry of active.values()) {
                  if (
                    entry.claim.metadata?.ecf_legacy_upgrade === true &&
                    entry.source.work_id === item.source.work_id &&
                    ECF_LIFECYCLE_PATHS.has(normalizeEcfPath(entry.source.path)) &&
                    lifecyclePriority(entry.source.path) <=
                      lifecyclePriority(item.source.path)
                  ) {
                    candidates.set(entry.id, entry);
                  }
                }
              }
            }
            firstClaim = false;
            const priorEntries = [...candidates.values()];
            const exactReplay = priorEntries.find((entry) => (
              entry.claim.metadata?.ecf_role_removed !== true &&
              entry.claim.metadata?.ecf_record_removed !== true &&
              entry.claim.metadata?.ecf_legacy_upgrade !== true &&
              entry.claim.metadata?.ecf_source_digest === item.source_digest &&
              entry.roleKey === reconciliationKey
            ));
            if (exactReplay && priorEntries.length === 1) {
              memoryIds.push(exactReplay.id);
              continue;
            }
            const evidence = ecfEvidence(
              item.source,
              item.observed_at,
              item.source_digest,
              "A sanitized public ECF Core worklog claim was imported.",
              {
                import_id: item.import_id
              }
            );
            const predecessorIds = priorEntries.map((entry) => entry.id);
            const supersedes = this.#boundedSupersedes({
              scope,
              predecessorIds,
              namespace: `ecf-claim-${item.import_id}-${claimRole}-${claimRoleIndex}`,
              actor: "ecf-core-adapter",
              observedAt: item.observed_at,
              evidence,
              metadata: {
                ecf_import_id: item.import_id,
                ecf_source: item.source,
                ecf_claim_role: claimRole,
                ecf_claim_role_index: claimRoleIndex,
                ecf_reconciliation_key: reconciliationKey,
                unverified: true
              }
            });
            const recorded = this.ledger.recordMemory({
              scope,
              request_id: `ecf-claim-${hashCanonical({
                import_id: item.import_id,
                claim_role: claimRole,
                claim_role_index: claimRoleIndex,
                predecessors: predecessorIds,
                source_boundary_predecessors: sourceBoundaryPredecessorIds
              }).slice(0, 40)}`,
              actor: "ecf-core-adapter",
              memory: {
                session_id: null,
                type: claim.type,
                state: claim.state,
                title: claim.title,
                summary: claim.summary,
                next_action: claim.next_action,
                confidence: claim.confidence,
                salience: claim.type === "blocker" ? 0.85 : 0.65,
                sensitivity: "private",
                observed_at: item.observed_at,
                supersedes,
                metadata: {
                  ecf_import_id: item.import_id,
                  ecf_source: item.source,
                  ecf_source_digest: item.source_digest,
                  ecf_claim_index: index,
                  ecf_claim_role: claimRole,
                  ecf_claim_role_index: claimRoleIndex,
                  ecf_reconciliation_key: reconciliationKey,
                  ecf_lifecycle_reconciliation_key: lifecycleRoleKey,
                  ecf_source_boundary_predecessors: sourceBoundaryPredecessorIds,
                  unverified: true
                }
              },
              evidence: [evidence]
            });
            deactivate(predecessorIds);
            const publicClaim = this.ledger.getMemory({
              scope,
              memory_id: recorded.memory_id
            });
            addActive(entryFromClaim(publicClaim));
            memoryIds.push(recorded.memory_id);
          }

          const sourceComplete =
            sourceStatus.get(normalizeEcfPath(item.source.path))?.complete === true;
          if (sourceComplete) {
            const absentByRole = new Map();
            for (const entry of entriesFor(byRecord, recordKey)) {
              if (incomingRoleKeys.has(entry.roleKey)) continue;
              const group = absentByRole.get(entry.roleKey) || [];
              group.push(entry);
              absentByRole.set(entry.roleKey, group);
            }
            for (const [roleKey, entries] of absentByRole) {
              const exemplar = entries[0];
              recordMarker({
                kind: "role-removed",
                entries,
                source: item.source,
                importId: item.import_id,
                sourceDigest: item.source_digest,
                observedAt: item.observed_at,
                role: exemplar.role,
                roleIndex: exemplar.roleIndex,
                roleKey,
                title: `ECF ${exemplar.role} role no longer present`,
                summary: "The latest sanitized ECF worklog snapshot no longer contains this role.",
                extraMetadata: {
                  ecf_role_removed: true
                }
              });
            }
          }
        }

        const removedByRole = new Map();
        for (const entry of active.values()) {
          const source = entry.source;
          const complete = sourceStatus.get(normalizeEcfPath(source.path))?.complete === true;
          if (!complete || incomingRecords.has(entry.recordKey)) continue;
          const key = `${entry.recordKey}:${entry.roleKey}`;
          const entries = removedByRole.get(key) || [];
          entries.push(entry);
          removedByRole.set(key, entries);
        }
        for (const entries of removedByRole.values()) {
          if (entries.every((entry) => (
            entry.claim.metadata?.ecf_record_removed === true
          ))) {
            continue;
          }
          const exemplar = entries[0];
          recordMarker({
            kind: "record-removed",
            entries,
            source: exemplar.source,
            importId: exemplar.claim.metadata?.ecf_import_id,
            sourceDigest: batch.cursor,
            observedAt: batch.observed_at,
            role: exemplar.role,
            roleIndex: exemplar.roleIndex,
            roleKey: exemplar.roleKey,
            title: `ECF ${exemplar.role} record no longer present`,
            summary: "The latest complete ECF worklog batch no longer contains this record.",
            extraMetadata: {
              ecf_record_removed: true
            }
          });
        }

        for (const [sourcePath, source] of sourceStatus) {
          if (source.complete !== true) continue;
          if (typeof source.sanitized_digest !== "string") {
            fail(
              "ECF_SOURCE_DIGEST_MISSING",
              `Complete ECF source ${sourcePath} lacks its sanitized digest.`
            );
          }
          const priorBoundaries = sourceBoundaries.get(sourcePath) || [];
          const artifacts = sourceArtifacts.get(sourcePath) || [];
          const exactBoundary = priorBoundaries.length === 1 &&
            artifacts.length === 0 &&
            priorBoundaries[0].metadata?.ecf_source_sanitized_digest ===
              source.sanitized_digest &&
            priorBoundaries[0].metadata?.ecf_source_present === source.present &&
            priorBoundaries[0].metadata?.ecf_source_complete === true;
          if (exactBoundary) {
            continue;
          }

          const boundarySource = {
            kind: "ecf_core_worklog",
            path: sourcePath,
            line: null,
            work_id: null
          };
          const predecessorIds = [...new Set([
            ...priorBoundaries.map((boundary) => boundary.id),
            ...artifacts.map((artifact) => artifact.id)
          ])].sort();
          const boundaryIdentity = hashCanonical({
            project_id: scope.project_id,
            repo_id: scope.repo_id,
            source_path: sourcePath,
            sanitized_digest: source.sanitized_digest,
            source_present: source.present,
            predecessors: predecessorIds
          });
          const boundaryImportId = `ecfb_${boundaryIdentity}`;
          const summary =
            "A complete sanitized ECF source snapshot supersedes prior source reconciliation state.";
          const evidence = ecfEvidence(
            boundarySource,
            batch.observed_at,
            source.sanitized_digest,
            summary,
            {
              import_id: boundaryImportId,
              source_present: source.present
            }
          );
          const supersedes = this.#boundedSupersedes({
            scope,
            predecessorIds,
            namespace: `ecf-source-boundary-${boundaryIdentity}`,
            actor: "ecf-core-adapter",
            observedAt: batch.observed_at,
            evidence,
            metadata: {
              ecf_import_id: boundaryImportId,
              ecf_source: boundarySource,
              ecf_source_boundary_bridge: true,
              ecf_source_sanitized_digest: source.sanitized_digest,
              unverified: true
            }
          });
          this.ledger.recordMemory({
            scope,
            request_id: `ecf-source-boundary-${boundaryIdentity.slice(0, 40)}`,
            actor: "ecf-core-adapter",
            memory: {
              session_id: null,
              type: "validation",
              state: "candidate_done",
              title: `ECF source boundary for ${sourcePath}`,
              summary,
              next_action: null,
              confidence: 1,
              salience: 0,
              sensitivity: "private",
              observed_at: batch.observed_at,
              supersedes,
              metadata: {
                ecf_import_id: boundaryImportId,
                ecf_source: boundarySource,
                ecf_source_boundary: true,
                ecf_source_boundary_identity: boundaryIdentity,
                ecf_source_sanitized_digest: source.sanitized_digest,
                ecf_source_present: source.present,
                ecf_source_complete: true,
                ecf_snapshot_cursor: batch.cursor,
                unverified: true
              }
            },
            evidence: [evidence]
          });
        }

        const finalReconciliationState =
          this.ledger.listLiveEcfReconciliationState({ scope });
        const finalSubstantiveClaims = finalReconciliationState.filter((claim) => (
          !isEcfSourceBoundary(claim) &&
          !isEcfReconciliationArtifact(claim)
        ));
        const finalBoundaries = finalReconciliationState.filter(isEcfSourceBoundary);
        const finalArtifacts = finalReconciliationState.filter(
          isEcfReconciliationArtifact
        );
        const finalBoundariesBySource = new Map();
        for (const boundary of finalBoundaries) {
          addSourceMemory(finalBoundariesBySource, boundary);
        }
        const finalBoundaryStateValid =
          finalSubstantiveClaims.length <= MAX_AGGREGATE_ITEMS &&
          finalBoundaries.length <= MAX_ECF_SOURCE_BOUNDARIES &&
          finalArtifacts.length === 0 &&
          [...finalBoundariesBySource.entries()].every(
            ([sourcePath, boundaries]) => (
              knownSourcePaths.has(sourcePath) && boundaries.length === 1
            )
          ) &&
          [...sourceStatus.entries()].every(([sourcePath, source]) => {
            if (source.complete !== true) return true;
            const boundaries = finalBoundariesBySource.get(sourcePath) || [];
            return boundaries.length === 1 &&
              boundaries[0].metadata?.ecf_source_sanitized_digest ===
                source.sanitized_digest &&
              boundaries[0].metadata?.ecf_source_present === source.present &&
              boundaries[0].metadata?.ecf_source_complete === true;
          });
        if (!finalBoundaryStateValid) {
          fail(
            "ECF_RECONCILIATION_COMPACTION_FAILED",
            "ECF reconciliation did not converge within the substantive, boundary, and artifact bounds."
          );
        }

        const expectedCursorHash = previousCursor?.cursor_hash || null;
        this.ledger.setCursor({
          scope,
          request_id: `ecf-cursor-${hashCanonical({
            scope,
            cursor: batch.cursor,
            expected_cursor_hash: expectedCursorHash
          }).slice(0, 32)}`,
          actor: "ecf-core-adapter",
          source: "ecf-core",
          cursor: batch.cursor,
          expected_cursor_hash: expectedCursorHash
        });
        return {
          project_id: scope.project_id,
          repo_id: scope.repo_id,
          imports: batch.imports.length,
          memories: memoryIds.length,
          diagnostics: batch.diagnostics,
          cursor: batch.cursor
        };
      });
      results.push(repositoryResult);
    }
    return { repositories: results };
  }

  async briefing(args = {}) {
    const repositories = this.#resolveRepositories(args, { autoRegister: false });
    const perRepository = repositories.map((repository) => {
      const scope = publicScope(repository);
      return {
        briefing: this.ledger.buildBriefing({
          scope,
          states: ALL_STATES,
          limit: 20
        }),
        terminalEcfClaims: this.ledger.listLiveTerminalEcfClaims({ scope })
      };
    });
    const composed = composeBriefingClaims(
      uniqueBy(
        perRepository.flatMap((item) => [
          ...item.briefing.memories,
          ...item.terminalEcfClaims
        ]),
        (item) => item.id
      ),
      args.max_items,
      this.#now()
    );
    const claims = composed.claims;
    const explicitGoal = composed.explicitGoal;
    const terminalEcfGoal = composed.terminalEcfGoal;
    const goal = composed.goal;
    const lastVerified = composed.lastVerified;
    const blockers = claims.filter(isBlocker);
    const openLoops = claims.filter(isOpenLoop);
    const suggestions = args.include_suggestions === false
      ? []
      : rankNext(claims, {
        goal_id: goal?.id || null,
        limit: 3,
        min_confidence: 0.5,
        now: this.#now()
      });
    const nextAction = suggestions[0]?.action ||
      composed.nextActionClaim?.next_action ||
      openLoops.find((item) => item.next_action)?.next_action ||
      null;
    const data = {
      project_id: args.project_id || repositories[0].scope.project_id,
      repositories: repositories.map((item) => item.scope.repo_id),
      goal,
      goal_source: explicitGoal
        ? "explicit_goal"
        : (terminalEcfGoal && goal?.id === terminalEcfGoal.id
          ? "terminal_ecf_goal"
          : (goal ? "active_intent" : null)),
      last_verified_state: lastVerified,
      blockers,
      open_loops: openLoops,
      next_action: nextAction,
      next_action_evidence_ids: suggestions[0]?.evidence_ids ||
        evidenceIds(composed.nextActionClaim ||
          openLoops.find((item) => item.next_action) || {}),
      suggestions,
      claims,
      role_truncated: {
        blockers: composed.blockerCandidateCount > blockers.length,
        open_loops: composed.openLoopCandidateCount > openLoops.length
      },
      source_truncated: perRepository.some((item) => (
        item.briefing.memories.length === 20
      )),
      source_limit_per_repository: 20,
      source_hierarchy: [
        "working_tree_tests_commands",
        "git_and_repository_host_evidence",
        "ecf_sources_and_policy",
        "memory_summaries"
      ],
      authority: "index_only_verify_sources"
    };
    return {
      data,
      evidence: memoryEvidenceViews(claims, repositories),
      next_cursor: null
    };
  }

  async search(args) {
    const repositories = this.#resolveRepositories(args, { autoRegister: false });
    const states = args.states?.length ? args.states : ALL_STATES;
    let items = this.#allClaims(repositories, states, args.query, {
      excludeTelemetry: args.exclude_telemetry === true
    });
    const sourceTruncated = items.source_truncated === true;
    if (args.types?.length) {
      const types = new Set(args.types);
      items = items.filter((item) => types.has(item.type));
    }
    if (args.from) {
      const start = Date.parse(args.from);
      items = items.filter((item) => Date.parse(item.observed_at) >= start);
    }
    if (args.to) {
      const end = Date.parse(args.to);
      items = items.filter((item) => Date.parse(item.observed_at) <= end);
    }
    const offset = pageOffset(args.cursor);
    const limit = Math.max(1, Math.min(100, args.limit || 20));
    const page = items.slice(offset, offset + limit).map((item) => ({
      ...item,
      evidence_ids: evidenceIds(item)
    }));
    return {
      data: {
        items: page,
        source_truncated: sourceTruncated,
        source_limit_per_repository: 100
      },
      evidence: memoryEvidenceViews(page, repositories),
      next_cursor: nextCursor(offset, limit, items.length)
    };
  }

  async timeline(args = {}) {
    const repositories = this.#resolveRepositories(args, { autoRegister: false });
    const memoryEntity = typeof args.entity_id === "string" &&
      /^mem_[a-f0-9]{32}$/.test(args.entity_id)
      ? args.entity_id
      : null;
    const eventGroups = repositories.map((repository) => this.ledger.listEvents({
      scope: publicScope(repository),
      ...(memoryEntity ? { memory_id: memoryEntity } : {}),
      ...(args.from ? { after: args.from } : {}),
      limit: 200
    }));
    const sourceTruncated = eventGroups.some((items) => items.length === 200);
    let events = eventGroups.flat();
    if (args.entity_id && !memoryEntity) {
      events = events.filter((event) => (
        event.details?.evidence_id === args.entity_id ||
        (event.details?.evidence_ids || []).includes(args.entity_id) ||
        event.details?.source === args.entity_id
      ));
    }
    if (args.to) {
      const end = Date.parse(args.to);
      events = events.filter((item) => Date.parse(item.occurred_at) <= end);
    }
    if (args.kinds?.length) {
      const kinds = new Set(args.kinds);
      events = events.filter((item) => kinds.has(item.operation));
    }
    events.sort((a, b) => (
      String(a.occurred_at).localeCompare(String(b.occurred_at)) ||
      String(a.event_id).localeCompare(String(b.event_id))
    ));
    if ((args.order || "desc") === "desc") events.reverse();
    const offset = pageOffset(args.cursor);
    const limit = Math.max(1, Math.min(100, args.limit || 20));
    return {
      data: {
        events: events.slice(offset, offset + limit),
        source_truncated: sourceTruncated,
        source_limit_per_repository: 200
      },
      evidence: [],
      next_cursor: nextCursor(offset, limit, events.length)
    };
  }

  async open_loops(args = {}) {
    const repositories = this.#resolveRepositories(args, { autoRegister: false });
    const states = args.states?.length ? args.states : ACTIVE_STATES;
    let items = this.#allClaims(repositories, states, "", {
      excludeTelemetry: true
    });
    const sourceTruncated = items.source_truncated === true;
    items = items.filter((item) => !isTelemetry(item));
    const now = Date.parse(this.#now());
    if (!args.include_snoozed) {
      items = items.filter((item) => {
        const until = Date.parse(item.metadata?.snoozed_until || 0);
        return !Number.isFinite(until) || until <= now;
      });
    }
    if (args.stale_before) {
      const stale = Date.parse(args.stale_before);
      items = items.filter((item) => Date.parse(item.observed_at) < stale);
    }
    const offset = pageOffset(args.cursor);
    const limit = Math.max(1, Math.min(100, args.limit || 20));
    const page = items.slice(offset, offset + limit).map((item) => ({
      ...item,
      evidence_ids: evidenceIds(item)
    }));
    return {
      data: {
        items: page,
        source_truncated: sourceTruncated,
        source_limit_per_repository: 100
      },
      evidence: memoryEvidenceViews(page, repositories),
      next_cursor: nextCursor(offset, limit, items.length)
    };
  }

  async get_evidence(args) {
    const evidence = [];
    for (const evidenceId of args.evidence_ids) {
      const found = this.#findEvidence(evidenceId);
      if (!found) continue;
      const repository = this.#allRepositories().find((item) => (
        item.scope.project_id === found.scope.project_id &&
        item.scope.repo_id === found.scope.repo_id
      ));
      evidence.push(evidenceView(found.evidence, repository, args.include_excerpt));
    }
    return {
      data: { evidence },
      evidence,
      next_cursor: null
    };
  }

  async daily_summary(args = {}) {
    const repositories = this.#resolveRepositories(args, { autoRegister: false });
    const sourceClaims = this.#allClaims(repositories, ALL_STATES, "", {
      excludeTelemetry: true
    });
    const claims = sourceClaims.map((item) => ({
      ...item,
      evidence_ids: evidenceIds(item)
    }));
    const date = args.date || this.#now().slice(0, 10);
    const end = new Date(`${date}T00:00:00.000Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    const summary = buildDailySummary({
      project_id: args.project_id || repositories[0].scope.project_id,
      repo_id: args.repo_id || null,
      date,
      claims,
      generated_at: end.toISOString()
    });
    return {
      data: {
        ...summary,
        read_only_computed: true,
        source_truncated: sourceClaims.source_truncated === true,
        source_limit_per_repository: 100
      },
      evidence: memoryEvidenceViews(
        claims.filter((item) => summary.source_claim_ids.includes(item.id)),
        repositories
      ),
      next_cursor: null
    };
  }

  async weekly_summary(args = {}) {
    const repositories = this.#resolveRepositories(args, { autoRegister: false });
    const sourceClaims = this.#allClaims(repositories, ALL_STATES, "", {
      excludeTelemetry: true
    });
    const claims = sourceClaims.map((item) => ({
      ...item,
      evidence_ids: evidenceIds(item)
    }));
    const requested = args.week_start || this.#now().slice(0, 10);
    const start = new Date(`${requested}T00:00:00.000Z`);
    const day = (start.getUTCDay() + 6) % 7;
    start.setUTCDate(start.getUTCDate() - day);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 7);
    const summary = buildWeeklySummary({
      project_id: args.project_id || repositories[0].scope.project_id,
      repo_id: args.repo_id || null,
      week_start: start.toISOString().slice(0, 10),
      claims,
      generated_at: end.toISOString()
    });
    return {
      data: {
        ...summary,
        read_only_computed: true,
        source_truncated: sourceClaims.source_truncated === true,
        source_limit_per_repository: 100
      },
      evidence: memoryEvidenceViews(
        claims.filter((item) => summary.source_claim_ids.includes(item.id)),
        repositories
      ),
      next_cursor: null
    };
  }

  async suggest_next(args = {}) {
    const repositories = this.#resolveRepositories(args, { autoRegister: false });
    const sourceClaims = this.#allClaims(repositories, ACTIVE_STATES, "", {
      excludeTelemetry: true
    });
    const claims = sourceClaims.filter((item) => !isTelemetry(item)).map((item) => ({
      ...item,
      evidence_ids: evidenceIds(item)
    }));
    const suggestions = rankNext(claims, {
      goal_id: args.goal_id,
      limit: args.limit || 3,
      min_confidence: args.min_confidence ?? 0.5,
      now: this.#now()
    });
    const usedIds = new Set(suggestions.flatMap((item) => item.evidence_ids));
    return {
      data: {
        suggestions,
        source_truncated: sourceClaims.source_truncated === true,
        source_limit_per_repository: 100
      },
      evidence: memoryEvidenceViews(claims, repositories)
        .filter((item) => usedIds.has(item.evidence_id)),
      next_cursor: null
    };
  }

  async mine_skill_candidates(args = {}) {
    if (args.enabled !== true) {
      fail(
        "SKILL_MINING_DISABLED",
        "Skill candidate mining is opt-in. Invoke it again with enabled=true after reviewing its privacy boundary."
      );
    }
    const repositories = this.#resolveRepositories(args, { autoRegister: false });
    const projectIds = new Set(repositories.map((item) => item.scope.project_id));
    if (projectIds.size !== 1) {
      fail(
        "AMBIGUOUS_PROJECT",
        "Skill candidate mining requires one logical project. Supply project_id or cwd to disambiguate the request."
      );
    }
    const options = normalizeSkillMiningOptions({
      generated_at: this.#now(),
      min_occurrences: args.min_occurrences,
      lookback_days: args.lookback_days,
      limit: args.limit
    });
    const sourceClaims = this.#allClaims(repositories, ALL_STATES, "", {
      excludeTelemetry: true,
      observedFrom: options.observed_from,
      observedTo: options.generated_at
    });
    const result = mineSkillCandidates({
      claims: sourceClaims,
      generated_at: options.generated_at,
      min_occurrences: options.min_occurrences,
      lookback_days: options.lookback_days,
      limit: options.limit
    });
    const usedEvidenceIds = new Set(
      result.candidates.flatMap((candidate) => candidate.evidence_ids)
    );
    const evidence = memoryEvidenceViews(
      sourceClaims,
      repositories
    ).filter((item) => usedEvidenceIds.has(item.evidence_id));
    const repositoryIds = repositories.map((item) => item.scope.repo_id);
    return {
      data: {
        ...result,
        project_id: repositories[0].scope.project_id,
        repositories: repositoryIds.slice(0, MAX_SKILL_MINING_REPOSITORIES),
        repositories_truncated: repositoryIds.length > MAX_SKILL_MINING_REPOSITORIES,
        repository_limit: MAX_SKILL_MINING_REPOSITORIES,
        source_truncated: sourceClaims.source_truncated === true,
        source_limit_per_repository: 100,
        inline_evidence_limit: MAX_SKILL_MINING_INLINE_EVIDENCE,
        inline_evidence_truncated: evidence.length > MAX_SKILL_MINING_INLINE_EVIDENCE,
        authority: "proposal_only_no_execution_or_publication"
      },
      evidence: evidence.slice(0, MAX_SKILL_MINING_INLINE_EVIDENCE),
      next_cursor: null
    };
  }

  async stage_skillopt_candidate(args = {}) {
    if (args.enabled !== true) {
      fail(
        "SKILLOPT_BRIDGE_DISABLED",
        "SkillOpt staging is opt-in. Invoke it again with enabled=true after reviewing its local-only boundary."
      );
    }
    const repository = this.#resolveRepositories(args, {
      autoRegister: false,
      requireOne: true
    })[0];
    const scope = publicScope(repository);
    const mined = await this.mine_skill_candidates({
      ...scope,
      enabled: true,
      min_occurrences: args.min_occurrences,
      lookback_days: args.lookback_days,
      limit: args.limit
    });
    const candidate = mined.data.candidates.find((item) => (
      item.candidate_id === args.candidate_id
    ));
    if (!candidate) {
      fail(
        "SKILLOPT_CANDIDATE_NOT_FOUND",
        "candidate_id was not found in the current fully redacted candidate-mining result."
      );
    }
    const staged = createSkillOptStage({
      dataDir: this.dataDir,
      scope,
      candidate,
      config: {
        skillopt_project: args.skillopt_project,
        target_skill_path: args.target_skill_path,
        baseline_ref: args.baseline_ref,
        baseline_hash: args.baseline_hash
      },
      requestId: args.request_id,
      createdAt: this.#now()
    });
    const candidateEvidenceIds = new Set(candidate.evidence_ids);
    return {
      data: {
        ...skillOptStageView(staged),
        created: staged.created,
        authority: "local_stage_only_no_optimization_adoption_publication_or_spend"
      },
      evidence: mined.evidence.filter((item) => candidateEvidenceIds.has(item.evidence_id)),
      request_id: args.request_id,
      next_cursor: null
    };
  }

  async review_skillopt_candidate(args = {}) {
    const repository = this.#resolveRepositories(args, {
      autoRegister: false,
      requireOne: true
    })[0];
    const reviewed = reviewSkillOptStage({
      dataDir: this.dataDir,
      scope: publicScope(repository),
      stageId: args.stage_id,
      requestId: args.request_id,
      ownerReviewId: args.owner_review_id,
      confirm: args.confirm,
      reviewedAt: this.#now()
    });
    return {
      data: {
        ...skillOptStageView(reviewed),
        created: reviewed.created,
        authority: "owner_reviewed_stage_only_no_optimization_adoption_publication_or_spend"
      },
      evidence: [],
      request_id: args.request_id,
      next_cursor: null
    };
  }

  async get_skillopt_stage(args = {}) {
    const repository = this.#resolveRepositories(args, {
      autoRegister: false,
      requireOne: true
    })[0];
    const staged = inspectSkillOptStage({
      dataDir: this.dataDir,
      scope: publicScope(repository),
      stageId: args.stage_id
    });
    return {
      data: skillOptStageView(staged),
      evidence: [],
      next_cursor: null
    };
  }

  async rollback_skillopt_candidate(args = {}) {
    const repository = this.#resolveRepositories(args, {
      autoRegister: false,
      requireOne: true
    })[0];
    const rolledBack = rollbackSkillOptStage({
      dataDir: this.dataDir,
      scope: publicScope(repository),
      stageId: args.stage_id,
      requestId: args.request_id,
      confirm: args.confirm,
      rolledBackAt: this.#now()
    });
    return {
      data: {
        ...skillOptStageView(rolledBack),
        created: rolledBack.created,
        authority: "stage_revoked_owner_must_restore_the_recorded_baseline_externally"
      },
      evidence: [],
      request_id: args.request_id,
      next_cursor: null
    };
  }

  async health(args = {}) {
    this.#assertOpen();
    const repositories = this.#allRepositories();
    const cursors = [];
    for (const repository of repositories) {
      for (const source of ["git", "ecf-core"]) {
        const cursor = this.ledger.getCursor({
          scope: publicScope(repository),
          source
        });
        if (cursor) cursors.push({
          project_id: repository.scope.project_id,
          repo_id: repository.scope.repo_id,
          source,
          observed_at: cursor.observed_at,
          updated_at: cursor.updated_at,
          cursor_hash: cursor.cursor_hash
        });
      }
    }
    const diagnostics = this.ledger.diagnostics();
    return {
      data: {
        status: diagnostics.foreign_keys && diagnostics.fts5 ? "ok" : "degraded",
        db: {
          schema_version: diagnostics.schema_version,
          journal_mode: diagnostics.journal_mode,
          foreign_keys: diagnostics.foreign_keys,
          secure_delete: diagnostics.secure_delete,
          fts5: diagnostics.fts5
        },
        repository_count: repositories.length,
        last_ingest: cursors.map((item) => item.observed_at).sort().at(-1) || null,
        cursors: args.verbose ? cursors : undefined,
        warnings: repositories.length === 0
          ? ["No repositories are registered. Run the local init command first."]
          : []
      },
      evidence: [],
      next_cursor: null
    };
  }

  #hookEvidence(normalized, summary, overrides = {}) {
    return {
      kind: overrides.kind || "codex_turn",
      outcome: overrides.outcome || "observed",
      source: `codex:${normalized.session.id}:${normalized.session.turn_id || normalized.event}`,
      observed_at: normalized.observed_at,
      digest: overrides.digest || normalized.source_digest,
      summary: cap(summary, 2_048),
      metadata: {
        event: normalized.event,
        tool_name: normalized.payload.tool_name || null,
        tool_use_id: normalized.payload.tool_use_id || null,
        ...(overrides.metadata || {})
      }
    };
  }

  #recordHookClaim(repository, normalized, memory, evidence) {
    const stableHookIdentity = {
      event: normalized.event,
      session_id: normalized.session.id,
      turn_id: normalized.session.turn_id,
      tool_use_id: normalized.payload.tool_use_id || null,
      source_digest: normalized.source_digest
    };
    return this.ledger.recordMemory({
      scope: publicScope(repository),
      request_id: `hook-${hashCanonical(stableHookIdentity).slice(0, 40)}`,
      actor: "codex-lifecycle-hook",
      memory: {
        ...memory,
        session_id: normalized.session.id,
        confidence: memory.confidence ?? 0.9,
        salience: memory.salience ?? 0.6,
        sensitivity: "private",
        observed_at: normalized.observed_at,
        supersedes: memory.supersedes || [],
        metadata: {
          hook_event: normalized.event,
          cwd: normalized.session.cwd,
          model: normalized.session.model,
          permission_mode: normalized.session.permission_mode,
          source_digest: normalized.source_digest,
          ...memory.metadata
        }
      },
      evidence: [evidence]
    });
  }

  #recordDerivedHookClaims(repository, normalized, checkpoint) {
    const scope = publicScope(repository);
    const existingKeys = new Set(this.ledger.searchMemories({
      scope,
      query: "",
      states: ALL_STATES,
      limit: 100,
      exclude_telemetry: true
    }).filter((claim) => claim.session_id === normalized.session.id)
      .map((claim) => claim.metadata?.derived_checkpoint_key)
      .filter(Boolean));
    const candidates = [
      ...checkpoint.decisions.map((text) => ({
        type: "decision",
        state: "candidate_done",
        text,
        next_action: null
      })),
      ...checkpoint.validation_observations.map((text) => ({
        type: "validation",
        state: /\b(?:fail|failed|failing|error|red)\b/i.test(text)
          ? "blocked"
          : (/\b(?:pass|passed|passing|succeeded|green)\b/i.test(text)
            ? "candidate_done"
            : "in_progress"),
        text,
        next_action: null
      })),
      ...checkpoint.unfinished_work.map((text) => ({
        type: /\bblock(?:ed|er|ing)?\b/i.test(text) ? "blocker" : "open_loop",
        state: /\bblock(?:ed|er|ing)?\b/i.test(text) ? "blocked" : "open",
        text,
        next_action: text
      }))
    ];
    if (
      checkpoint.next_action &&
      !candidates.some((candidate) => (
        candidate.next_action &&
        candidate.next_action.toLowerCase() === checkpoint.next_action.toLowerCase()
      ))
    ) {
      candidates.push({
        type: "open_loop",
        state: "open",
        text: checkpoint.next_action,
        next_action: checkpoint.next_action,
        explicit_next_action: true
      });
    }
    const memoryIds = [];
    for (const candidate of candidates.slice(0, 24)) {
      const derivedKey = hashCanonical({
        session_id: normalized.session.id,
        type: candidate.type,
        text: candidate.text,
        next_action: candidate.next_action
      });
      if (existingKeys.has(derivedKey)) continue;
      const recorded = this.ledger.recordMemory({
        scope,
        request_id: `hook-derived-${derivedKey.slice(0, 40)}`,
        actor: "codex-lifecycle-hook",
        memory: {
          session_id: normalized.session.id,
          type: candidate.type,
          state: candidate.state,
          title: cap(candidate.text.split(/\r?\n/)[0], 256),
          summary: cap(candidate.text, 2_000),
          next_action: candidate.next_action ? cap(candidate.next_action, 2_000) : null,
          confidence: 0.75,
          salience: candidate.type === "blocker" ? 0.85 : 0.7,
          sensitivity: "private",
          observed_at: normalized.observed_at,
          supersedes: [],
          metadata: {
            derived_from_checkpoint: true,
            derived_checkpoint_key: derivedKey,
            explicit_next_action: candidate.explicit_next_action === true,
            urgency: candidate.explicit_next_action ? 0.8 : 0,
            intent_recency: candidate.explicit_next_action ? 1 : 0.6,
            untrusted_text: true
          }
        },
        evidence: [this.#hookEvidence(
          normalized,
          `A bounded ${candidate.type} was derived from visible checkpoint context.`
        )]
      });
      existingKeys.add(derivedKey);
      memoryIds.push(recorded.memory_id);
    }
    return memoryIds;
  }

  async ingestHook(normalized) {
    const repository = this.#resolveRepositories({
      cwd: normalized.session.cwd
    }, {
      autoRegister: true,
      requireOne: true
    })[0];
    if (normalized.event === "SessionStart") {
      try {
        return await this.ingestGit({
          ...publicScope(repository),
          cwd: repository.repo_path,
          max_commits: 5
        });
      } catch (error) {
        const warning = {
          code: cap(error?.code || "GIT_INGEST_FAILED", 128),
          message: "Fresh Git ingestion failed; use last-known memory and verify current Git state."
        };
        this.hookWarnings.set(normalized.session.id, warning);
        return { observed: true, persisted: false, warning };
      }
    }
    if (normalized.event === "UserPromptSubmit") {
      const intent = cap(normalized.payload.prompt, 8_000);
      return this.#recordHookClaim(repository, normalized, {
        type: "intent",
        state: "open",
        title: cap(intent.split(/\r?\n/)[0] || "Current user intent", 256),
        summary: intent,
        next_action: "Address the current explicit user request and verify cited sources.",
        metadata: { untrusted_text: true }
      }, this.#hookEvidence(normalized, "A redacted explicit user intent was observed."));
    }
    if (normalized.event === "PostToolUse") {
      const payload = normalized.payload;
      const isMcp = payload.mcp_call === true;
      const isOwnMcp = isMcp &&
        /^mcp__agoragentic[_-]memory__/i.test(String(payload.tool_name || ""));
      if (isOwnMcp) {
        return {
          observed: true,
          persisted: false,
          suppressed: "self_observation"
        };
      }
      if (
        !payload.test_result &&
        payload.affected_paths.length === 0 &&
        payload.exit_code == null &&
        !isMcp
      ) {
        return { observed: true, persisted: false };
      }
      const isTest = Boolean(payload.test_result);
      const authoritativeTest = isTest && payload.exit_code_authoritative === true;
      const passed = authoritativeTest && payload.test_result.passed;
      const failed = authoritativeTest && !payload.test_result.passed;
      const testCommandDigest = isTest
        ? hashCanonical(payload.test_result.command)
        : null;
      const repositorySourceState = isTest
        ? captureTestSourceState(repository.repo_path)
        : null;
      const testObservationDigest = isTest
        ? hashCanonical({
            test_command_digest: testCommandDigest,
            input_digest: payload.input_digest || null,
            response_digest: payload.response_digest || null,
            affected_paths: payload.affected_paths,
            repository_source_digest: repositorySourceState.digest
          })
        : null;
      const desiredState = isMcp
        ? "candidate_done"
        : (failed ? "blocked" : (passed ? "candidate_done" : "in_progress"));
      const priorTests = isTest
        ? this.ledger.findLiveTestClaims({
            scope: publicScope(repository),
            test_command_digest: testCommandDigest
          })
        : [];
      const identicalTest = priorTests.find((claim) => (
        (
          claim.state === desiredState ||
          (
            claim.state === "verified_done" &&
            desiredState === "candidate_done"
          )
        ) &&
        claim.metadata?.test_observation_digest === testObservationDigest
      ));
      if (identicalTest && priorTests.length === 1) {
        return {
          observed: true,
          persisted: false,
          reconciled_memory_id: identicalTest.id
        };
      }
      const title = isTest
        ? (authoritativeTest
          ? `${passed ? "Passing" : "Failing"} test observation`
          : "Unverified test-status observation")
        : (isMcp
          ? `MCP metadata observation captured: ${cap(payload.tool_name, 128)}`
          : `${payload.tool_name} changed or inspected local work`);
      const summary = isTest
        ? (payload.test_result.exit_code == null
          ? "Observed a redacted test command with no contractually reliable outcome."
          : `Observed a redacted test command with ${authoritativeTest ? "structured" : "text-parsed"} ` +
            `exit code ${payload.test_result.exit_code}.`)
        : (isMcp
          ? `Captured non-authoritative telemetry and redacted digests for ` +
            `${cap(payload.tool_name, 128)}; this does not represent unfinished work.`
          : `Observed ${payload.tool_name} with ${payload.affected_paths.length} affected path(s)` +
            `${payload.exit_code == null ? "." : ` and exit code ${payload.exit_code}.`}`);
      const hookEvidence = this.#hookEvidence(normalized, summary, {
        kind: isTest ? "test_result" : "command_result",
        outcome: isTest && !authoritativeTest
          ? "observed"
          : (passed ? "passed" : (failed ? "failed" : (
              payload.exit_code === 0 ? "succeeded" : "observed"
            ))),
        digest: payload.response_digest,
        metadata: isTest && payload.exit_code_authoritative
          ? {
              command: payload.test_result.command,
              exit_code: payload.test_result.exit_code
            }
          : {}
      });
      const recordObservation = () => {
        const supersedes = isTest
          ? this.#boundedSupersedes({
              scope: publicScope(repository),
              predecessorIds: priorTests.map((claim) => claim.id),
              namespace: `test-${testCommandDigest}-${testObservationDigest}`,
              actor: "codex-lifecycle-hook",
              observedAt: normalized.observed_at,
              evidence: hookEvidence,
              metadata: {
                test_command_digest: testCommandDigest,
                test_observation_digest: testObservationDigest,
                repository_source_digest: repositorySourceState.digest
              }
            })
          : [];
        return this.#recordHookClaim(repository, normalized, {
          type: isTest ? "validation" : "artifact",
          state: desiredState,
          title,
          summary,
          next_action: failed ? "Inspect the cited failing test and current source state." : null,
          confidence: 1,
          salience: authoritativeTest ? 0.85 : (isTest ? 0.5 : (isMcp ? 0.45 : 0.55)),
          supersedes,
          metadata: {
            affected_paths: payload.affected_paths,
            exit_code: payload.exit_code,
            argument_keys: payload.argument_keys,
            mcp_call: isMcp,
            telemetry_only: isMcp,
            task_relevant: !isMcp,
            test_command_digest: testCommandDigest,
            test_input_digest: isTest ? payload.input_digest || null : null,
            test_response_digest: isTest ? payload.response_digest || null : null,
            test_observation_digest: testObservationDigest,
            repository_source_digest: repositorySourceState?.digest || null,
            repository_head: repositorySourceState?.head || null,
            repository_status_digest: repositorySourceState?.status_digest || null,
            repository_dirty_path_count: repositorySourceState?.dirty_path_count ?? null,
            repository_status_available: repositorySourceState?.status_available ?? null
          }
        }, hookEvidence);
      };
      return isTest
        ? this.ledger.transaction(recordObservation)
        : recordObservation();
    }
    if (["PreCompact", "PostCompact", "Stop"].includes(normalized.event)) {
      const scope = publicScope(repository);
      const sessionClaims = this.ledger.searchMemories({
        scope,
        query: "",
        states: ALL_STATES,
        limit: 100,
        exclude_telemetry: true
      }).filter((claim) => claim.session_id === normalized.session.id);
      const checkpoint = deriveCheckpointDetails(
        sessionClaims,
        normalized.event === "Stop" ? normalized.payload.last_assistant_message : null,
        normalized.event
      );
      return this.ledger.transaction(() => {
      const primary = this.#recordHookClaim(repository, normalized, {
        type: "checkpoint",
        state: "candidate_done",
        title: normalized.event === "Stop"
          ? "Codex session outcome checkpoint"
          : `${normalized.event} checkpoint`,
        summary: checkpoint.summary,
        next_action: checkpoint.next_action,
        confidence: 0.8,
        salience: normalized.event === "Stop" ? 0.75 : 0.5,
        metadata: {
          inferred: true,
          trigger: normalized.payload.trigger || null,
          visible_outcome_only: true,
          decisions: checkpoint.decisions,
          changed_files: checkpoint.changed_files,
          validation_observations: checkpoint.validation_observations,
          unfinished_work: checkpoint.unfinished_work
        }
      }, this.#hookEvidence(normalized, `${normalized.event} was structurally checkpointed.`));
      return {
        checkpoint: primary,
        derived_memory_ids: this.#recordDerivedHookClaims(repository, normalized, checkpoint)
      };
      });
    }
    return { observed: true, persisted: false };
  }

  async getHookContext(event, normalized, budgets) {
    if (event === "SessionStart") {
      const currentRepository = this.#resolveRepositories({
        cwd: normalized.session.cwd
      }, {
        autoRegister: false,
        requireOne: true
      })[0];
      const result = await this.briefing({
        project_id: currentRepository.scope.project_id,
        max_items: budgets.maxItems,
        token_budget: budgets.tokenBudget,
        include_suggestions: true
      });
      const warning = this.hookWarnings.get(normalized.session.id);
      const warningText = warning
        ? `\n\nWARNING: ${warning.message} (${warning.code})`
        : "";
      return {
        additionalContext: `${formatBriefing(result.data, {
          tokenBudget: budgets.tokenBudget
        })}${warningText}`
      };
    }
    if (event === "UserPromptSubmit") {
      const currentRepository = this.#resolveRepositories({
        cwd: normalized.session.cwd
      }, {
        autoRegister: false,
        requireOne: true
      })[0];
      const limit = Math.max(1, Math.min(20, budgets.maxItems || 8));
      const currentSourceDigest = normalized.source_digest;
      const recalled = new Map();
      const addResults = (items, { primary = false } = {}) => {
        for (const item of items) {
          if (
            currentSourceDigest &&
            item.metadata?.source_digest === currentSourceDigest
          ) {
            continue;
          }
          const existing = recalled.get(item.id);
          if (existing) {
            existing.term_matches += 1;
            existing.primary ||= primary;
            continue;
          }
          recalled.set(item.id, {
            claim: item,
            primary,
            term_matches: 1
          });
        }
      };
      const searchArgs = {
        project_id: currentRepository.scope.project_id,
        repo_id: currentRepository.scope.repo_id,
        limit,
        states: ALL_STATES,
        exclude_telemetry: true
      };
      const primary = await this.search({
        ...searchArgs,
        query: cap(normalized.payload.prompt, 512)
      });
      addResults(primary.data.items, { primary: true });
      if (recalled.size < limit) {
        const perTermLimit = Math.max(1, Math.min(4, limit));
        for (const term of meaningfulPromptRecallTerms(normalized.payload.prompt)) {
          const fallback = await this.search({
            ...searchArgs,
            query: term,
            limit: perTermLimit
          });
          addResults(fallback.data.items);
        }
      }
      const candidates = [...recalled.values()]
        .sort((left, right) => (
          Number(right.primary) - Number(left.primary) ||
          right.term_matches - left.term_matches ||
          Number(right.claim.salience || 0) - Number(left.claim.salience || 0) ||
          String(right.claim.observed_at || "").localeCompare(
            String(left.claim.observed_at || "")
          ) ||
          String(left.claim.id).localeCompare(String(right.claim.id))
        ))
        .slice(0, limit)
        .map((item) => item.claim);
      return {
        additionalContext: formatBriefing({
          claims: selectRelevantClaims(candidates, {
            limit
          })
        }, {
          tokenBudget: budgets.tokenBudget
        })
      };
    }
    return null;
  }

  async checkpoint(args) {
    const repository = this.#resolveRepositories({
      project_id: args.project_id,
      repo_id: args.repo_id
    }, {
      autoRegister: false,
      requireOne: true
    })[0];
    const scope = publicScope(repository);
    const observedAt = this.#now();
    const summary = cap(args.summary, 8_000);
    return this.ledger.transaction(() => {
    const result = this.ledger.recordMemory({
      scope,
      request_id: args.request_id,
      actor: "mcp-checkpoint",
      memory: {
        session_id: args.session_id || null,
        type: "checkpoint",
        state: "candidate_done",
        title: cap(summary.split(/\r?\n/)[0] || "Project checkpoint", 256),
        summary,
        next_action: args.next_action ? cap(args.next_action, 2_000) : null,
        confidence: 0.9,
        salience: 0.8,
        sensitivity: args.sensitivity || "private",
        observed_at: observedAt,
        supersedes: [],
        metadata: {
          decisions: (args.decisions || []).map((item) => cap(item, 2_000)),
          validation_evidence_ids: args.validation_evidence_ids || [],
          open_loop_ids: args.open_loop_ids || [],
          explicit_checkpoint: true
        }
      },
      evidence: [{
        kind: "codex_turn",
        outcome: "observed",
        source: `codex-checkpoint:${args.session_id || "local"}`,
        observed_at: observedAt,
        digest: hashCanonical({
          summary,
          decisions: args.decisions || [],
          next_action: args.next_action || null
        }),
        summary: "An explicit, redacted local checkpoint was recorded.",
        metadata: {
          session_id: args.session_id || null
        }
      }]
    });
    const structuredMemoryIds = [];
    const checkpointEvidence = (kind, text) => ({
      kind: "codex_turn",
      outcome: "observed",
      source: `codex-checkpoint:${args.session_id || "local"}`,
      observed_at: observedAt,
      digest: hashCanonical({
        checkpoint_id: result.memory_id,
        kind,
        text
      }),
      summary: `An explicit ${kind} was recorded with a local checkpoint.`,
      metadata: {
        checkpoint_id: result.memory_id,
        session_id: args.session_id || null
      }
    });
    for (const [index, decision] of (args.decisions || []).slice(0, 20).entries()) {
      const text = cap(decision, 2_000);
      const child = this.ledger.recordMemory({
        scope,
        request_id: `checkpoint-child-${hashCanonical({
          request_id: args.request_id,
          type: "decision",
          index,
          text
        }).slice(0, 40)}`,
        actor: "mcp-checkpoint",
        memory: {
          session_id: args.session_id || null,
          type: "decision",
          state: "candidate_done",
          title: cap(text.split(/\r?\n/)[0], 256),
          summary: text,
          next_action: null,
          confidence: 0.95,
          salience: 0.75,
          sensitivity: args.sensitivity || "private",
          observed_at: observedAt,
          supersedes: [],
          metadata: {
            checkpoint_id: result.memory_id,
            explicit_checkpoint_decision: true
          }
        },
        evidence: [checkpointEvidence("decision", text)]
      });
      structuredMemoryIds.push(child.memory_id);
    }
    if (args.next_action) {
      const text = cap(args.next_action, 2_000);
      const child = this.ledger.recordMemory({
        scope,
        request_id: `checkpoint-child-${hashCanonical({
          request_id: args.request_id,
          type: "open_loop",
          text
        }).slice(0, 40)}`,
        actor: "mcp-checkpoint",
        memory: {
          session_id: args.session_id || null,
          type: "open_loop",
          state: "open",
          title: cap(text.split(/\r?\n/)[0], 256),
          summary: "Explicit next action preserved from a local checkpoint.",
          next_action: text,
          confidence: 0.95,
          salience: 0.85,
          sensitivity: args.sensitivity || "private",
          observed_at: observedAt,
          supersedes: [],
          metadata: {
            checkpoint_id: result.memory_id,
            explicit_checkpoint_open_loop: true
          }
        },
        evidence: [checkpointEvidence("open loop", text)]
      });
      structuredMemoryIds.push(child.memory_id);
    }
    return {
      data: {
        checkpoint_id: result.memory_id,
        structured_memory_ids: structuredMemoryIds,
        created: !result.deduplicated,
        evidence_ids: result.evidence_ids,
        receipt: result.receipt
      },
      evidence: result.evidence_ids.map((id) => ({
        evidence_id: id,
        kind: "codex_turn",
        repo_id: scope.repo_id
      })),
      request_id: args.request_id,
      next_cursor: null
    };
    });
  }

  async mark_done(args) {
    const found = this.#findMemory(args.memory_id);
    if (!found) fail("MEMORY_NOT_FOUND", `Memory ${args.memory_id} was not found.`);
    const attachedById = new Map(
      (found.memory.evidence || []).map((item) => [item.evidence_id || item.id, item])
    );
    const { result, selectedEvidenceIds } = this.ledger.transaction(() => {
      const selectedEvidenceIds = [];
      for (const sourceEvidenceId of args.evidence_ids || []) {
        if (attachedById.has(sourceEvidenceId)) {
          selectedEvidenceIds.push(sourceEvidenceId);
          continue;
        }
        const source = this.#findEvidence(sourceEvidenceId);
        if (!source) {
          fail("EVIDENCE_NOT_FOUND", `Evidence ${sourceEvidenceId} was not found.`);
        }
        if (
          source.scope.project_id !== found.scope.project_id ||
          source.scope.repo_id !== found.scope.repo_id
        ) {
          fail("EVIDENCE_SCOPE_MISMATCH", "Completion evidence must come from the same repository scope.");
        }
        const linked = this.ledger.addEvidence({
          scope: found.scope,
          request_id: `${args.request_id}:link:${hashCanonical(sourceEvidenceId).slice(0, 24)}`,
          actor: "mcp-mark-done",
          memory_id: args.memory_id,
          evidence: {
            kind: source.evidence.kind,
            outcome: source.evidence.outcome,
            source: source.evidence.source,
            observed_at: source.evidence.observed_at,
            digest: source.evidence.digest,
            summary: source.evidence.summary,
            metadata: {
              ...source.evidence.metadata,
              source_evidence_id: sourceEvidenceId
            }
          }
        });
        selectedEvidenceIds.push(linked.evidence_id);
      }
      const result = this.ledger.transitionMemory({
        scope: found.scope,
        request_id: args.request_id,
        actor: "mcp-mark-done",
        memory_id: args.memory_id,
        to_state: args.state,
        reason: args.note || (
          args.state === "verified_done"
            ? "Explicit evidence-backed completion transition."
            : "Explicit candidate completion transition."
        ),
        evidence_ids: selectedEvidenceIds
      });
      return { result, selectedEvidenceIds };
    });
    const repository = this.#allRepositories().find((item) => (
      item.scope.project_id === found.scope.project_id &&
      item.scope.repo_id === found.scope.repo_id
    ));
    const selectedEvidence = selectedEvidenceIds.map((evidenceId) => (
      this.ledger.getEvidence({ scope: found.scope, evidence_id: evidenceId })
    )).filter(Boolean).map((evidence) => evidenceView(evidence, repository, true));
    return {
      data: {
        memory_id: result.memory_id,
        previous_state: result.previous_state,
        state: result.state,
        verified: result.state === "verified_done",
        verified_at: result.verified_at,
        receipt: result.receipt
      },
      evidence: selectedEvidence,
      request_id: args.request_id,
      next_cursor: null
    };
  }

  async snooze(args) {
    const found = this.#findMemory(args.memory_id);
    if (!found) fail("MEMORY_NOT_FOUND", `Memory ${args.memory_id} was not found.`);
    const until = new Date(args.until);
    if (!Number.isFinite(until.getTime())) {
      fail("INVALID_SNOOZE_TIME", "Snooze time must be a future ISO-8601 timestamp.");
    }
    const normalizedUntil = until.toISOString();
    const reason = cap(args.reason || "Owner snoozed this reminder.", 1_000);
    const existing = this.ledger.getReceipt({
      scope: found.scope,
      request_id: args.request_id
    });
    if (existing) {
      const successor = existing.result?.memory_id
        ? this.ledger.getMemory({
            scope: found.scope,
            memory_id: existing.result.memory_id
          })
        : null;
      const matches = existing.operation === "memory.recorded" &&
        successor?.supersedes?.includes(found.memory.id) &&
        successor?.metadata?.snoozed_until === normalizedUntil &&
        successor?.metadata?.snooze_reason === reason;
      if (!matches) {
        fail("REQUEST_ID_CONFLICT", `request_id ${args.request_id} was already used for a different mutation.`);
      }
      return {
        data: {
          memory_id: existing.result.memory_id,
          supersedes: found.memory.id,
          snoozed_until: normalizedUntil,
          receipt: replayedReceipt(existing)
        },
        evidence: [],
        request_id: args.request_id,
        next_cursor: null
      };
    }
    if (!ACTIVE_STATES.includes(found.memory.state) && found.memory.state !== "proposed") {
      fail("INVALID_STATE_TRANSITION", "Only active or proposed memory can be snoozed.");
    }
    if (until.getTime() <= Date.parse(this.#now())) {
      fail("INVALID_SNOOZE_TIME", "Snooze time must be a future ISO-8601 timestamp.");
    }
    const observedAt = this.#now();
    const result = this.ledger.recordMemory({
      scope: found.scope,
      request_id: args.request_id,
      actor: "mcp-snooze",
      memory: {
        session_id: found.memory.session_id,
        type: found.memory.type,
        state: found.memory.state,
        title: found.memory.title,
        summary: found.memory.summary,
        next_action: found.memory.next_action,
        confidence: found.memory.confidence,
        salience: found.memory.salience,
        sensitivity: found.memory.sensitivity,
        observed_at: observedAt,
        supersedes: [found.memory.id],
        metadata: {
          ...found.memory.metadata,
          snoozed_until: normalizedUntil,
          snooze_reason: reason,
          defer_count: Number(found.memory.metadata?.defer_count || 0) + 1
        }
      },
      evidence: [{
        kind: "codex_turn",
        outcome: "observed",
        source: `memory-snooze:${found.memory.id}`,
        observed_at: observedAt,
        digest: hashCanonical({
          memory_id: found.memory.id,
          until: normalizedUntil,
          reason
        }),
        summary: "The owner explicitly snoozed this local memory reminder.",
        metadata: {
          original_memory_id: found.memory.id,
          snoozed_until: normalizedUntil
        }
      }]
    });
    return {
      data: {
        memory_id: result.memory_id,
        supersedes: found.memory.id,
        snoozed_until: normalizedUntil,
        receipt: result.receipt
      },
      evidence: [],
      request_id: args.request_id,
      next_cursor: null
    };
  }

  async correct(args) {
    const found = this.#findMemory(args.memory_id);
    if (!found) fail("MEMORY_NOT_FOUND", `Memory ${args.memory_id} was not found.`);
    const selected = new Set(args.evidence_ids || []);
    const copiedEvidence = (found.memory.evidence || [])
      .filter((item) => selected.has(item.evidence_id || item.id))
      .map((item) => ({
        kind: item.kind,
        outcome: item.outcome,
        source: item.source,
        observed_at: item.observed_at,
        digest: item.digest,
        summary: item.summary,
        metadata: item.metadata
      }));
    if (selected.size !== copiedEvidence.length) {
      fail("EVIDENCE_NOT_ATTACHED", "Every correction evidence ID must belong to the original memory.");
    }
    const observedAt = this.#now();
    const reason = cap(args.reason, 2_000);
    const requestedState = args.patch.state || (
      found.memory.state === "verified_done" || found.memory.state === "abandoned"
        ? "candidate_done"
        : found.memory.state
    );
    const initialState = requestedState === "verified_done"
      ? "candidate_done"
      : (requestedState === "abandoned" ? "proposed" : requestedState);
    const correctionEvidence = {
      kind: "codex_turn",
      outcome: "observed",
      source: `memory-correction:${found.memory.id}`,
      observed_at: observedAt,
      digest: hashCanonical({
        memory_id: found.memory.id,
        reason,
        patch: redactDeep(args.patch)
      }),
      summary: "An explicit correction superseded an earlier local memory claim.",
      metadata: {
        original_memory_id: found.memory.id
      }
    };
    const { result, finalState, transitionReceipt } = this.ledger.transaction(() => {
      const result = this.ledger.recordMemory({
        scope: found.scope,
        request_id: args.request_id,
        actor: "mcp-correct",
        memory: {
          session_id: found.memory.session_id,
          type: found.memory.type,
          state: initialState,
          title: args.patch.title || found.memory.title,
          summary: args.patch.summary || found.memory.summary,
          next_action: args.patch.next_action ?? found.memory.next_action,
          confidence: args.patch.confidence ?? found.memory.confidence,
          salience: args.patch.salience ?? found.memory.salience,
          sensitivity: args.patch.sensitivity || found.memory.sensitivity,
          observed_at: observedAt,
          supersedes: [found.memory.id],
          metadata: {
            ...found.memory.metadata,
            correction_reason: reason
          }
        },
        evidence: [...copiedEvidence, correctionEvidence].slice(0, 32)
      });
      let finalState = initialState;
      let transitionReceipt = null;
      if (requestedState === "verified_done") {
        const successor = this.ledger.getMemory({
          scope: found.scope,
          memory_id: result.memory_id
        });
        const admissible = successor.evidence
          .filter((item) => item.admissible)
          .map((item) => item.evidence_id);
        const transitioned = this.ledger.transitionMemory({
          scope: found.scope,
          request_id: `${args.request_id}:verify`,
          actor: "mcp-correct",
          memory_id: result.memory_id,
          to_state: "verified_done",
          reason,
          evidence_ids: admissible
        });
        finalState = transitioned.state;
        transitionReceipt = transitioned.receipt;
      } else if (requestedState === "abandoned") {
        const transitioned = this.ledger.transitionMemory({
          scope: found.scope,
          request_id: `${args.request_id}:abandon`,
          actor: "mcp-correct",
          memory_id: result.memory_id,
          to_state: "abandoned",
          reason,
          evidence_ids: []
        });
        finalState = transitioned.state;
        transitionReceipt = transitioned.receipt;
      }
      return { result, finalState, transitionReceipt };
    });
    return {
      data: {
        new_memory_id: result.memory_id,
        supersedes: found.memory.id,
        state: finalState,
        receipt: result.receipt,
        transition_receipt: transitionReceipt
      },
      evidence: [],
      request_id: args.request_id,
      next_cursor: null
    };
  }

  async forget(args) {
    if (args.confirm !== "FORGET") {
      fail("CONFIRMATION_REQUIRED", "forget requires the literal confirmation FORGET.");
    }
    if (new Set(args.memory_ids).size !== args.memory_ids.length) {
      fail("INVALID_INPUT", "memory_ids must not contain duplicates.");
    }
    const actor = "mcp-forget";
    const reason = cap(args.reason, 1_000);
    const requestPayload = {
      memory_ids: [...args.memory_ids].sort(),
      reason,
      confirm: "FORGET"
    };
    const existingRequests = this.#allRepositories().flatMap((repository) => {
      const receipt = this.ledger.getReceipt({
        scope: publicScope(repository),
        request_id: args.request_id
      });
      return receipt ? [{ repository, receipt }] : [];
    });
    if (existingRequests.length > 1) {
      fail("REQUEST_ID_CONFLICT", `request_id ${args.request_id} matched multiple repository scopes.`);
    }

    let logicalResult;
    if (existingRequests.length === 1) {
      const existing = existingRequests[0];
      logicalResult = this.ledger.recordControlMutation({
        scope: publicScope(existing.repository),
        request_id: args.request_id,
        actor,
        operation: FORGET_BATCH_OPERATION,
        request_payload: requestPayload,
        result: existing.receipt.result,
        details: {
          deleted_memory_count: existing.receipt.result?.content_deleted_ids?.length || 0,
          deleted_evidence_count: existing.receipt.result?.evidence_deleted_count || 0
        }
      });
    } else {
      const targets = args.memory_ids.map((memoryId) => {
        const found = this.#findMemory(memoryId);
        if (!found) {
          fail("MEMORY_NOT_FOUND", `Memory ${memoryId} was not found.`);
        }
        return {
          memory_id: memoryId,
          scope: found.scope,
          request_id: `forget-item-${hashCanonical({
            request_id: args.request_id,
            memory_id: memoryId
          }).slice(0, 40)}`
        };
      });
      const coordinator = [...targets].sort((left, right) => (
        `${left.scope.project_id}\u0000${left.scope.repo_id}`.localeCompare(
          `${right.scope.project_id}\u0000${right.scope.repo_id}`
        )
      ))[0];
      logicalResult = this.ledger.transaction(() => {
        const contentDeleted = [];
        let evidenceDeleted = 0;
        for (const target of targets) {
          const result = this.ledger.forgetMemory({
            scope: target.scope,
            request_id: target.request_id,
            actor,
            memory_id: target.memory_id,
            defer_maintenance: true
          });
          contentDeleted.push(target.memory_id);
          evidenceDeleted += result.deleted_evidence_count;
        }
        return this.ledger.recordControlMutation({
          scope: coordinator.scope,
          request_id: args.request_id,
          actor,
          operation: FORGET_BATCH_OPERATION,
          request_payload: requestPayload,
          result: {
            content_deleted_ids: contentDeleted,
            evidence_deleted_count: evidenceDeleted
          },
          details: {
            deleted_memory_count: contentDeleted.length,
            deleted_evidence_count: evidenceDeleted
          }
        });
      });
    }

    let maintenance = null;
    let cleanupError = null;
    try {
      maintenance = this.ledger.vacuum();
    } catch (error) {
      cleanupError = error?.code || "MAINTENANCE_FAILED";
    }
    const cleanupPending = cleanupError !== null;
    return {
      data: {
        content_deleted_ids: logicalResult.content_deleted_ids,
        forgotten_ids: cleanupPending ? [] : logicalResult.content_deleted_ids,
        cleanup_pending_ids: cleanupPending ? logicalResult.content_deleted_ids : [],
        cleanup_pending: cleanupPending,
        cleanup_error: cleanupError,
        evidence_deleted_count: logicalResult.evidence_deleted_count,
        maintenance,
        receipt: logicalResult.receipt
      },
      evidence: [],
      request_id: args.request_id,
      next_cursor: null
    };
  }

  async exportEcf(args = {}) {
    const repository = this.#resolveRepositories(args, {
      autoRegister: false,
      requireOne: true
    })[0];
    const claims = this.#allClaims([repository], ALL_STATES, "", {
      excludeTelemetry: true
    }).map((item) => ({
      ...item,
      evidence_ids: evidenceIds(item)
    }));
    return exportOwnerSafeMemory(repository.repo_path, {
      project_id: repository.scope.project_id,
      claims,
      generated_at: this.#now()
    });
  }

  async exportSnapshot(args = {}) {
    const repositories = args.project_id
      ? this.#repositoriesForProject(args.project_id)
      : this.#allRepositories();
    const claims = this.#allClaims(repositories, ALL_STATES, "");
    const events = repositories.flatMap((repository) => this.ledger.listEvents({
      scope: publicScope(repository),
      limit: 200
    }));
    const payload = {
      schema: "agoragentic.memory.export.v1",
      generated_at: this.#now(),
      authority: "index_only_verify_sources",
      scope: "bounded_current_state",
      limits: {
        claims_per_repository: 100,
        events_per_repository: 200
      },
      excludes: [
        "superseded_claim_history_beyond_current_recall",
        "mutation_receipts",
        "forgotten_content"
      ],
      truncation_possible: true,
      repositories: repositories.map((item) => ({
        project_id: item.scope.project_id,
        repo_id: item.scope.repo_id
      })),
      claims,
      events
    };
    const digest = hashCanonical(payload);
    const exportDirectory = path.join(this.dataDir, "exports");
    if (fs.existsSync(exportDirectory) && fs.lstatSync(exportDirectory).isSymbolicLink()) {
      fail("UNSAFE_EXPORT_DIRECTORY", "The managed export directory cannot be a symlink.");
    }
    if (!fs.existsSync(exportDirectory)) {
      fs.mkdirSync(exportDirectory, { recursive: false, mode: 0o700 });
    }
    const destination = path.join(exportDirectory, `snapshot-${digest.slice(0, 24)}.json`);
    const temporary = `${destination}.tmp-${process.pid}`;
    fs.writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600
    });
    try {
      fs.renameSync(temporary, destination);
    } catch (error) {
      if (error.code === "EEXIST" || error.code === "EPERM") {
        fs.rmSync(temporary, { force: true });
        let existing;
        try {
          existing = JSON.parse(fs.readFileSync(destination, "utf8"));
        } catch {
          fail("EXPORT_COLLISION", "An existing managed export could not be verified.");
        }
        if (hashCanonical(existing) !== digest) {
          fail("EXPORT_COLLISION", "An existing managed export has unexpected content.");
        }
      } else {
        if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
        throw error;
      }
    }
    return {
      schema: payload.schema,
      path: destination,
      digest: `sha256:${digest}`,
      claim_count: claims.length,
      event_count: events.length,
      bounded_current_state: true,
      truncation_possible: true
    };
  }

  async delete_all(args) {
    return this.deleteAll(args);
  }

  async deleteAll(args) {
    if (args.confirm !== "DELETE ALL LOCAL MEMORY") {
      fail(
        "CONFIRMATION_REQUIRED",
        "delete-all requires the literal confirmation DELETE ALL LOCAL MEMORY."
      );
    }
    if (!this.closed) {
      this.ledger.close();
      this.closed = true;
    }
    const removed = [];
    for (const candidate of [
      this.databasePath,
      `${this.databasePath}-wal`,
      `${this.databasePath}-shm`,
      `${this.databasePath}-journal`
    ]) {
      if (!fs.existsSync(candidate)) continue;
      if (fs.lstatSync(candidate).isSymbolicLink()) {
        fail("UNSAFE_DELETE_TARGET", "Known database files cannot be symlinks.");
      }
      fs.rmSync(candidate, { force: true });
      removed.push(candidate);
    }
    const skillOptCleanup = deleteSkillOptBridgeArtifacts({ dataDir: this.dataDir });
    removed.push(...skillOptCleanup.removed);
    const exportDirectory = path.join(this.dataDir, "exports");
    if (fs.existsSync(exportDirectory)) {
      if (fs.lstatSync(exportDirectory).isSymbolicLink()) {
        fail("UNSAFE_DELETE_TARGET", "Managed exports cannot be a symlink.");
      }
      for (const entry of fs.readdirSync(exportDirectory, { withFileTypes: true })) {
        const managedName = /^snapshot-[a-f0-9]{24}\.json(?:\.tmp-\d+)?$/.test(entry.name);
        if (!managedName) continue;
        const candidate = path.join(exportDirectory, entry.name);
        if (fs.lstatSync(candidate).isSymbolicLink()) {
          fail("UNSAFE_DELETE_TARGET", "Managed export files cannot be symlinks.");
        }
        if (!entry.isFile()) {
          fail("UNSAFE_DELETE_TARGET", "Managed export paths must be regular files.");
        }
        fs.rmSync(candidate, { force: true });
        removed.push(candidate);
      }
      const remainingEntries = fs.readdirSync(exportDirectory);
      if (remainingEntries.length === 0) fs.rmdirSync(exportDirectory);
      else {
        return {
          deleted: false,
          cleanup_pending: true,
          remaining_unmanaged_entry_count:
            remainingEntries.length + skillOptCleanup.remaining_unmanaged_entry_count,
          removed_file_count: removed.length,
          data_directory_preserved: this.dataDir
        };
      }
    }
    if (skillOptCleanup.remaining_unmanaged_entry_count > 0) {
      return {
        deleted: false,
        cleanup_pending: true,
        remaining_unmanaged_entry_count: skillOptCleanup.remaining_unmanaged_entry_count,
        removed_file_count: removed.length,
        data_directory_preserved: this.dataDir
      };
    }
    return {
      deleted: true,
      removed_file_count: removed.length,
      data_directory_preserved: this.dataDir
    };
  }

  async close() {
    if (!this.closed) {
      this.ledger.close();
      this.closed = true;
    }
  }
}

function createService(options) {
  return new MemoryService(options);
}

module.exports = {
  DATABASE_NAME,
  MemoryService,
  createService,
  parseRemoteIdentity,
  prepareDataDirectory
};
