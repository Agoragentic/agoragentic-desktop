'use strict';

const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { hashCanonical } = require('../lib/canonical.cjs');
const { fail } = require('../lib/errors.cjs');
const {
  hardenOwnerOnlyDirectory,
  hardenOwnerOnlyFileIfExists,
} = require('../lib/private-paths.cjs');
const { assertNoRawCapture, redactString } = require('../lib/redaction.cjs');

const STAGE_SCHEMA = 'agoragentic.memory.skillopt-stage.v1';
const CLAIM_SCHEMA = 'agoragentic.memory.skillopt-finalization-claim.v1';
const REVIEW_SCHEMA = 'agoragentic.memory.skillopt-review.v1';
const ROLLBACK_SCHEMA = 'agoragentic.memory.skillopt-rollback.v1';
const TASK_SCHEMA = 'agoragentic.memory.skillopt-reviewed-task.v1';
const EVALUATION_RECEIPT_SCHEMA = 'agoragentic.memory.skillopt-evaluation-receipt.v1';
const STAGE_ID = /^skillopt_stage_[a-f0-9]{32}$/;
const CANDIDATE_ID = /^skill_[a-f0-9]{32}$/;
const MEMORY_ID = /^mem_[a-f0-9]{32}$/;
const SHA256 = /^sha256:[a-f0-9]{64}$/;
const SAFE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TASKS = 64;

function digest(value) {
  return `sha256:${hashCanonical(value)}`;
}

function requireIsoTimestamp(value, label) {
  const normalized = boundedString(value, label, 64);
  if (Number.isNaN(Date.parse(normalized))) {
    fail('INVALID_SKILLOPT_INPUT', `${label} must be an ISO-8601 timestamp.`);
  }
  return normalized;
}

function runTestHook(hooks, name, context) {
  const callback = hooks?.[name];
  if (callback === undefined) return;
  if (typeof callback !== 'function') {
    fail('INVALID_SKILLOPT_INPUT', `${name} must be a function when supplied for an internal bridge test.`);
  }
  callback(context);
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function boundedString(value, label, maximum = 512) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    fail('INVALID_SKILLOPT_INPUT', `${label} must be a non-empty string of at most ${maximum} characters.`);
  }
  const normalized = redactString(value).replace(/\u0000/g, '').trim();
  if (!normalized) {
    fail('INVALID_SKILLOPT_INPUT', `${label} became empty after redaction.`);
  }
  return normalized;
}

function safeIdentifier(value, label) {
  const normalized = boundedString(value, label, 128);
  if (!SAFE_IDENTIFIER.test(normalized)) {
    fail('INVALID_SKILLOPT_INPUT', `${label} must be a bounded opaque identifier.`);
  }
  return normalized;
}

function normalizeScope(scope) {
  if (!isPlainObject(scope)) {
    fail('INVALID_SKILLOPT_INPUT', 'A project and repository scope is required.');
  }
  return {
    project_id: safeIdentifier(scope.project_id, 'project_id'),
    repo_id: safeIdentifier(scope.repo_id, 'repo_id'),
  };
}

function normalizeTargetSkillPath(value) {
  const normalized = boundedString(value, 'target_skill_path', 512).replaceAll('\\', '/');
  if (
    path.posix.isAbsolute(normalized) ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split('/').includes('..') ||
    /[\u0000-\u001f\u007f]/.test(normalized) ||
    !/SKILL\.md$/i.test(normalized)
  ) {
    fail(
      'INVALID_SKILLOPT_TARGET',
      'target_skill_path must be a relative SKILL.md path without parent traversal.',
    );
  }
  return normalized;
}

function normalizeHash(value, label) {
  const normalized = boundedString(value, label, 72).toLowerCase();
  if (!SHA256.test(normalized)) {
    fail('INVALID_SKILLOPT_INPUT', `${label} must be a sha256: digest.`);
  }
  return normalized;
}

function normalizeStageId(value) {
  const normalized = boundedString(value, 'stage_id', 64).toLowerCase();
  if (!STAGE_ID.test(normalized)) {
    fail('SKILLOPT_STAGE_NOT_FOUND', 'stage_id is not a recognized SkillOpt bridge stage.');
  }
  return normalized;
}

function normalizeIdList(value, label, pattern, { minimum = 1, maximum = MAX_TASKS } = {}) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    fail(
      'INVALID_SKILLOPT_CANDIDATE',
      `${label} must contain ${minimum}-${maximum} opaque identifier(s).`,
    );
  }
  const normalized = value.map((item) => boundedString(item, label, 128));
  if (new Set(normalized).size !== normalized.length || !normalized.every((item) => pattern.test(item))) {
    fail('INVALID_SKILLOPT_CANDIDATE', `${label} must contain unique canonical identifiers.`);
  }
  return normalized;
}

function normalizeCandidate(candidate) {
  if (!isPlainObject(candidate)) {
    fail('INVALID_SKILLOPT_CANDIDATE', 'A mined Skill candidate is required.');
  }
  assertNoRawCapture(candidate, '$.skillopt_candidate');
  if (
    candidate.provenance_truncated === true ||
    candidate.repo_ids_truncated === true ||
    candidate.source_claim_ids_truncated === true ||
    candidate.evidence_ids_truncated === true
  ) {
    fail(
      'SKILLOPT_PROVENANCE_TRUNCATED',
      'A candidate with truncated provenance cannot be staged for external evaluation.',
    );
  }
  const candidateId = boundedString(candidate.candidate_id, 'candidate_id', 64).toLowerCase();
  if (!CANDIDATE_ID.test(candidateId)) {
    fail('INVALID_SKILLOPT_CANDIDATE', 'candidate_id is not a canonical mined Skill candidate.');
  }
  const triggerTerms = normalizeIdList(
    candidate.trigger_terms,
    'trigger_terms',
    /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u,
    { minimum: 1, maximum: 12 },
  );
  const sourceClaimIds = normalizeIdList(
    candidate.source_claim_ids,
    'source_claim_ids',
    MEMORY_ID,
    { minimum: 2, maximum: MAX_TASKS },
  );
  const evidenceIds = normalizeIdList(
    candidate.evidence_ids,
    'evidence_ids',
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/,
    { minimum: 1, maximum: MAX_TASKS },
  );
  const repoIds = normalizeIdList(
    candidate.repo_ids,
    'repo_ids',
    /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}$/,
    { minimum: 1, maximum: MAX_TASKS },
  );
  const supportCount = Number(candidate.support_count);
  const occurrenceCount = Number(candidate.distinct_occurrence_count);
  if (!Number.isInteger(supportCount) || supportCount < sourceClaimIds.length) {
    fail('INVALID_SKILLOPT_CANDIDATE', 'candidate support_count must cover every retained source claim.');
  }
  if (!Number.isInteger(occurrenceCount) || occurrenceCount < 2) {
    fail('INVALID_SKILLOPT_CANDIDATE', 'candidate distinct_occurrence_count must be at least two.');
  }
  const slug = safeIdentifier(candidate.slug || candidateId, 'candidate_slug');
  const projection = {
    candidate_id: candidateId,
    slug,
    trigger_terms: triggerTerms,
    support_count: supportCount,
    distinct_occurrence_count: occurrenceCount,
    repo_ids: repoIds,
    source_claim_ids: sourceClaimIds,
    evidence_ids: evidenceIds,
  };
  return {
    ...projection,
    candidate_hash: `sha256:${hashCanonical(projection)}`,
  };
}

function normalizeStageConfig(config) {
  if (!isPlainObject(config)) {
    fail('INVALID_SKILLOPT_INPUT', 'SkillOpt stage configuration is required.');
  }
  assertNoRawCapture(config, '$.skillopt_stage_config');
  return {
    skillopt_project: safeIdentifier(config.skillopt_project, 'skillopt_project'),
    target_skill_path: normalizeTargetSkillPath(config.target_skill_path),
    baseline: {
      ref: boundedString(config.baseline_ref, 'baseline_ref', 512),
      hash: normalizeHash(config.baseline_hash, 'baseline_hash'),
    },
  };
}

function ensurePrivateDirectory(parent, name, label, { create = true } = {}) {
  const resolvedParent = path.resolve(parent);
  const target = path.resolve(resolvedParent, name);
  if (path.dirname(target) !== resolvedParent) {
    fail('UNSAFE_SKILLOPT_PATH', `The ${label} path escaped the managed data directory.`);
  }
  if (fs.existsSync(target)) {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      fail('UNSAFE_SKILLOPT_PATH', `The ${label} directory must be a regular directory, not a link.`);
    }
  } else if (!create) {
    return null;
  } else {
    try {
      fs.mkdirSync(target, { recursive: false, mode: 0o700 });
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        fail('UNSAFE_SKILLOPT_PATH', `The ${label} directory must be a regular directory, not a link.`);
      }
    }
  }
  return hardenOwnerOnlyDirectory(target);
}

function managedFile(directory, filename, label) {
  const resolvedDirectory = path.resolve(directory);
  const target = path.resolve(resolvedDirectory, filename);
  if (path.dirname(target) !== resolvedDirectory) {
    fail('UNSAFE_SKILLOPT_PATH', `The ${label} path escaped its managed directory.`);
  }
  return target;
}

function layoutFor(dataDir, { create = true } = {}) {
  const root = ensurePrivateDirectory(dataDir, 'skillopt', 'SkillOpt bridge', { create });
  if (!root) return null;
  return {
    root,
    stages: ensurePrivateDirectory(root, 'stages', 'SkillOpt stage', { create }),
    claims: ensurePrivateDirectory(root, 'claims', 'SkillOpt finalization claim', { create }),
    rollbackClaims: ensurePrivateDirectory(root, 'rollback-claims', 'SkillOpt rollback-operation claim', { create }),
    reviews: ensurePrivateDirectory(root, 'reviews', 'SkillOpt review', { create }),
    rollbacks: ensurePrivateDirectory(root, 'rollbacks', 'SkillOpt rollback', { create }),
    tasks: ensurePrivateDirectory(root, 'tasks', 'SkillOpt task', { create }),
    receipts: ensurePrivateDirectory(root, 'receipts', 'SkillOpt receipt', { create }),
  };
}

function readJson(file, label) {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail('UNSAFE_SKILLOPT_PATH', `The ${label} must be a regular file, not a link.`);
  }
  if (stat.size > MAX_FILE_BYTES) {
    fail('SKILLOPT_ARTIFACT_TOO_LARGE', `The ${label} exceeds the bounded private artifact size.`);
  }
  hardenOwnerOnlyFileIfExists(file, label);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isPlainObject(parsed)) throw new Error('not an object');
    return parsed;
  } catch {
    fail('SKILLOPT_ARTIFACT_CORRUPT', `The ${label} could not be parsed as a managed structured artifact.`);
  }
}

function readOptionalJson(file, label) {
  if (!fs.existsSync(file)) return null;
  return readJson(file, label);
}

function writeOnce(file, payload, label, { beforeFinalize } = {}) {
  assertNoRawCapture(payload, `$.${label.replace(/[^a-z0-9]+/gi, '_')}`);
  const encoded = `${JSON.stringify(payload, null, 2)}\n`;
  if (Buffer.byteLength(encoded, 'utf8') > MAX_FILE_BYTES) {
    fail('SKILLOPT_ARTIFACT_TOO_LARGE', `The ${label} exceeds the bounded private artifact size.`);
  }
  const existing = readOptionalJson(file, label);
  if (existing) {
    if (hashCanonical(existing) !== hashCanonical(payload)) {
      fail('SKILLOPT_ARTIFACT_CONFLICT', `The managed ${label} already exists with different content.`);
    }
    return { path: file, created: false, payload: existing };
  }
  const temporary = `${file}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, encoded, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    if (beforeFinalize !== undefined && typeof beforeFinalize !== 'function') {
      fail('INVALID_SKILLOPT_INPUT', 'beforeFinalize must be a function when supplied for an internal bridge test.');
    }
    beforeFinalize?.({ file, label, temporary });
    // link is create-only: unlike rename, it cannot replace an existing immutable record.
    fs.linkSync(temporary, file);
    fs.unlinkSync(temporary);
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (error?.code === 'EEXIST') {
      const concurrent = readOptionalJson(file, label);
      if (concurrent && hashCanonical(concurrent) === hashCanonical(payload)) {
        if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
        return { path: file, created: false, payload: concurrent };
      }
      if (concurrent) {
        if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
        fail('SKILLOPT_ARTIFACT_CONFLICT', `The managed ${label} already exists with different content.`);
      }
    }
    if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
    throw error;
  }
  hardenOwnerOnlyFileIfExists(file, label);
  return { path: file, created: true, payload };
}

function stageFile(layout, stageId) {
  return managedFile(layout.stages, `${stageId}.json`, 'SkillOpt stage artifact');
}

function claimFile(layout, stageId) {
  return managedFile(layout.claims, `${stageId}.json`, 'SkillOpt finalization claim');
}

function writableClaimFile(layout, stageId) {
  if (!layout.claims) {
    layout.claims = ensurePrivateDirectory(
      layout.root,
      'claims',
      'SkillOpt finalization claim',
      { create: true },
    );
  }
  return claimFile(layout, stageId);
}

function rollbackClaimFile(layout, stageId) {
  return managedFile(layout.rollbackClaims, `${stageId}.json`, 'SkillOpt rollback-operation claim');
}

function writableRollbackClaimFile(layout, stageId) {
  if (!layout.rollbackClaims) {
    layout.rollbackClaims = ensurePrivateDirectory(
      layout.root,
      'rollback-claims',
      'SkillOpt rollback-operation claim',
      { create: true },
    );
  }
  return rollbackClaimFile(layout, stageId);
}

function reviewFile(layout, stageId) {
  return managedFile(layout.reviews, `${stageId}.json`, 'SkillOpt review artifact');
}

function rollbackFile(layout, stageId) {
  return managedFile(layout.rollbacks, `${stageId}.json`, 'SkillOpt rollback artifact');
}

function taskFile(layout, stageId) {
  return managedFile(layout.tasks, `${stageId}.json`, 'SkillOpt task artifact');
}

function receiptFile(layout, stageId) {
  return managedFile(layout.receipts, `${stageId}.json`, 'SkillOpt evaluation receipt');
}

function validateStage(stage, expectedScope) {
  if (!isPlainObject(stage) || stage.schema !== STAGE_SCHEMA || !STAGE_ID.test(stage.stage_id || '')) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The managed stage does not match the expected bridge schema.');
  }
  const scope = normalizeScope(stage.scope);
  if (
    expectedScope &&
    (scope.project_id !== expectedScope.project_id || scope.repo_id !== expectedScope.repo_id)
  ) {
    fail('SKILLOPT_STAGE_SCOPE_MISMATCH', 'The requested stage belongs to a different project or repository.');
  }
  const candidate = normalizeCandidate(stage.candidate);
  const config = normalizeStageConfig({
    skillopt_project: stage.skillopt_project,
    target_skill_path: stage.target_skill_path,
    baseline_ref: stage.baseline?.ref,
    baseline_hash: stage.baseline?.hash,
  });
  if (stage.candidate?.candidate_hash !== candidate.candidate_hash) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The staged candidate provenance hash is inconsistent.');
  }
  return { ...stage, scope, candidate, ...config };
}

function taskSplit(index, length) {
  if (index === length - 1) return 'test';
  if (length >= 3 && index === length - 2) return 'val';
  return 'train';
}

function buildTaskArtifact(stage) {
  const tasks = stage.candidate.source_claim_ids.map((memoryId, index, all) => ({
    id: `memory-${memoryId.slice(4)}`,
    project: stage.skillopt_project,
    intent: `Refine the owner-reviewed procedure represented by ${stage.stage_id}.`,
    context_excerpt:
      'A redacted, evidence-linked Memory candidate was selected. This task intentionally excludes transcripts, tool output, repository contents, and credentials.',
    system: '',
    attempted_solution: '',
    outcome: 'unknown',
    reference_kind: 'none',
    reference: '',
    judge: {},
    tags: ['agoragentic-memory', 'reviewed-candidate'],
    source_sessions: [],
    split: taskSplit(index, all.length),
    origin: 'redacted_memory_candidate',
    derived_from: '',
    skill_hint: stage.candidate.slug,
  }));
  return {
    schema: TASK_SCHEMA,
    skillopt_wire_format: 'skillopt_sleep.tasks.v1',
    compatibility_state: 'review_aware_consumer_required',
    stage_id: stage.stage_id,
    project: stage.skillopt_project,
    target_skill_path: stage.target_skill_path,
    reviewed: true,
    active: false,
    tasks,
    provenance: {
      candidate_id: stage.candidate.candidate_id,
      candidate_hash: stage.candidate.candidate_hash,
      source_claim_ids: stage.candidate.source_claim_ids,
      evidence_ids: stage.candidate.evidence_ids,
      repo_ids: stage.candidate.repo_ids,
      redaction_state: 'redacted_structured_only',
    },
    baseline: stage.baseline,
    rollback: stage.rollback,
    authority: {
      optimization: 'not_invoked',
      adoption: 'not_performed',
      publication: 'not_performed',
      spend: 'not_incurred',
    },
  };
}

function buildEvaluationReceipt(stage, task, reviewedAt) {
  const taskHash = `sha256:${hashCanonical(task)}`;
  return {
    schema: EVALUATION_RECEIPT_SCHEMA,
    receipt_id: `skillopt_eval_${hashCanonical({ stage_id: stage.stage_id, task_hash: taskHash }).slice(0, 32)}`,
    stage_id: stage.stage_id,
    created_at: reviewedAt,
    evaluation_state: 'not_run',
    baseline: stage.baseline,
    candidate: {
      task_hash: taskHash,
      stage_hash: `sha256:${hashCanonical(stage)}`,
    },
    provider: {
      state: 'not_invoked',
      name: null,
      model: null,
    },
    spend: {
      state: 'not_incurred',
      amount: 0,
      currency: null,
    },
    validation: {
      state: 'not_run',
      harness_core: 'not_invoked',
      held_out_split_present: task.tasks.some((item) => item.split === 'val' || item.split === 'test'),
    },
    approval: {
      owner_reviewed_for_external_evaluation: true,
      adoption_approved: false,
      publication_approved: false,
      active: false,
    },
  };
}

function buildReviewClaim(stage, { requestId, ownerReviewId, reviewedAt }) {
  const task = buildTaskArtifact(stage);
  return {
    schema: CLAIM_SCHEMA,
    operation: 'review',
    stage_id: stage.stage_id,
    request_id: requestId,
    owner_review_id: ownerReviewId,
    reviewed_at: reviewedAt,
    confirmation: 'REVIEWED',
    stage_digest: digest(stage),
    task_digest: digest(task),
    claim_boundary: 'local_owner_assertion_pending_immutable_finalization',
  };
}

function buildRollbackClaim(stage, {
  requestId,
  rolledBackAt,
  review = null,
  reviewClaim = null,
}) {
  return {
    schema: CLAIM_SCHEMA,
    operation: 'rollback',
    stage_id: stage.stage_id,
    request_id: requestId,
    rolled_back_at: rolledBackAt,
    confirmation: 'ROLLBACK',
    stage_digest: digest(stage),
    ...(review ? { review_digest: digest(review) } : {}),
    ...(reviewClaim ? { review_claim_digest: digest(reviewClaim) } : {}),
    claim_boundary: 'local_owner_revocation_pending_immutable_finalization',
  };
}

function validateClaim(claim, stage, stageId) {
  if (!isPlainObject(claim) || claim.schema !== CLAIM_SCHEMA || claim.stage_id !== stageId) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The finalization claim is inconsistent with its managed stage.');
  }
  assertNoRawCapture(claim, '$.skillopt_finalization_claim');
  const operation = claim.operation;
  if (operation !== 'review' && operation !== 'rollback') {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The finalization claim has an unsupported operation.');
  }
  const requestId = boundedString(claim.request_id, 'claim.request_id', 128);
  if (claim.stage_digest !== digest(stage)) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The finalization claim does not match its managed stage digest.');
  }
  if (operation === 'review') {
    const ownerReviewId = safeIdentifier(claim.owner_review_id, 'claim.owner_review_id');
    const reviewedAt = requireIsoTimestamp(claim.reviewed_at, 'claim.reviewed_at');
    const task = buildTaskArtifact(stage);
    if (
      claim.confirmation !== 'REVIEWED' ||
      claim.task_digest !== digest(task) ||
      claim.claim_boundary !== 'local_owner_assertion_pending_immutable_finalization'
    ) {
      fail('SKILLOPT_ARTIFACT_CORRUPT', 'The review finalization claim is inconsistent.');
    }
    return {
      ...claim,
      operation,
      request_id: requestId,
      owner_review_id: ownerReviewId,
      reviewed_at: reviewedAt,
    };
  }
  const rolledBackAt = requireIsoTimestamp(claim.rolled_back_at, 'claim.rolled_back_at');
  const reviewDigest = Object.hasOwn(claim, 'review_digest')
    ? normalizeHash(claim.review_digest, 'claim.review_digest')
    : null;
  const reviewClaimDigest = Object.hasOwn(claim, 'review_claim_digest')
    ? normalizeHash(claim.review_claim_digest, 'claim.review_claim_digest')
    : null;
  if (
    claim.confirmation !== 'ROLLBACK' ||
    claim.claim_boundary !== 'local_owner_revocation_pending_immutable_finalization'
  ) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback finalization claim is inconsistent.');
  }
  const normalized = {
    ...claim,
    operation,
    request_id: requestId,
    rolled_back_at: rolledBackAt,
  };
  if (reviewDigest !== null) normalized.review_digest = reviewDigest;
  if (reviewClaimDigest !== null) normalized.review_claim_digest = reviewClaimDigest;
  return normalized;
}

function validateReviewArtifact({ review, stage, stageId, task, receipt, claim }) {
  if (
    !isPlainObject(review) ||
    review.schema !== REVIEW_SCHEMA ||
    review.stage_id !== stageId ||
    !task ||
    !receipt
  ) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The owner-review record is incomplete or inconsistent.');
  }
  assertNoRawCapture(review, '$.skillopt_review');
  const requestId = boundedString(review.request_id, 'review.request_id', 128);
  const ownerReviewId = safeIdentifier(review.owner_review_id, 'review.owner_review_id');
  const reviewedAt = requireIsoTimestamp(review.reviewed_at, 'review.reviewed_at');
  if (
    review.confirmation !== 'REVIEWED' ||
    review.task_digest !== digest(task) ||
    review.evaluation_receipt_digest !== digest(receipt) ||
    review.review_boundary !== 'local_owner_assertion_no_external_identity_verification'
  ) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The owner-review record does not match its managed artifacts.');
  }
  if (claim?.operation === 'review') {
    validatePendingReviewArtifacts({ stage, claim, task, receipt });
    if (
      claim.operation !== 'review' ||
      review.request_id !== claim.request_id ||
      review.owner_review_id !== claim.owner_review_id ||
      review.reviewed_at !== claim.reviewed_at ||
      review.review_claim_digest !== digest(claim)
    ) {
      fail('SKILLOPT_ARTIFACT_CORRUPT', 'The owner-review record does not match its immutable finalization claim.');
    }
  } else if (Object.hasOwn(review, 'review_claim_digest')) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The owner-review record references a missing finalization claim.');
  }
  return {
    ...review,
    request_id: requestId,
    owner_review_id: ownerReviewId,
    reviewed_at: reviewedAt,
  };
}

function validateRollbackClaimContext({ rollbackClaim, review, reviewClaim }) {
  if (!rollbackClaim) return;
  if (rollbackClaim.operation !== 'rollback') {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback-operation claim has an unsupported operation.');
  }
  if (!review || !reviewClaim) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'A separate rollback-operation claim requires a finalized claim-bound review.');
  }
  if (rollbackClaim.review_digest !== digest(review)) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback-operation claim does not match the review it revokes.');
  }
  if (reviewClaim) {
    if (rollbackClaim.review_claim_digest !== digest(reviewClaim)) {
      fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback-operation claim does not match the immutable review claim.');
    }
  } else if (Object.hasOwn(rollbackClaim, 'review_claim_digest')) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback-operation claim references a missing immutable review claim.');
  }
}

function validateRollbackArtifact({
  rollback,
  stage,
  stageId,
  review,
  reviewClaim,
  rollbackClaim,
  legacyClaim,
}) {
  if (!isPlainObject(rollback) || rollback.schema !== ROLLBACK_SCHEMA || rollback.stage_id !== stageId) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback record is inconsistent.');
  }
  assertNoRawCapture(rollback, '$.skillopt_rollback');
  const requestId = boundedString(rollback.request_id, 'rollback.request_id', 128);
  const rolledBackAt = requireIsoTimestamp(rollback.rolled_back_at, 'rollback.rolled_back_at');
  if (
    rollback.confirmation !== 'ROLLBACK' ||
    !isPlainObject(rollback.rollback) ||
    hashCanonical(rollback.rollback) !== hashCanonical(stage.rollback) ||
    rollback.task_revoked !== Boolean(review) ||
    rollback.external_effects?.skill_file_modified !== false ||
    rollback.external_effects?.provider_called !== false ||
    rollback.external_effects?.publication_performed !== false ||
    rollback.external_effects?.spend_incurred !== false
  ) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback record does not match the managed stage state.');
  }
  if (rollbackClaim) {
    if (
      rollback.finalization_claim_digest !== digest(rollbackClaim) ||
      rollback.rollback_claim_digest !== digest(rollbackClaim) ||
      rollback.request_id !== rollbackClaim.request_id ||
      rollback.rolled_back_at !== rollbackClaim.rolled_back_at
    ) {
      fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback record does not match its immutable rollback-operation claim.');
    }
    if (
      (reviewClaim && rollback.review_claim_digest !== digest(reviewClaim)) ||
      (!reviewClaim && Object.hasOwn(rollback, 'review_claim_digest'))
    ) {
      fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback record does not match the immutable review claim it revokes.');
    }
  } else if (legacyClaim) {
    if (Object.hasOwn(rollback, 'rollback_claim_digest') || Object.hasOwn(rollback, 'review_claim_digest')) {
      fail('SKILLOPT_ARTIFACT_CORRUPT', 'A new-format rollback record is missing its dedicated rollback-operation claim.');
    }
    if (
      rollback.finalization_claim_digest !== digest(legacyClaim) ||
      (legacyClaim.operation === 'rollback' && (
        rollback.request_id !== legacyClaim.request_id ||
        rollback.rolled_back_at !== legacyClaim.rolled_back_at
      ))
    ) {
      fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback record does not match its immutable finalization claim.');
    }
    if (
      legacyClaim.operation === 'rollback' &&
      ((review && legacyClaim.review_digest !== digest(review)) || (!review && Object.hasOwn(legacyClaim, 'review_digest')))
    ) {
      fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback finalization claim does not match the review state it revokes.');
    }
  } else if (
    Object.hasOwn(rollback, 'finalization_claim_digest') ||
    Object.hasOwn(rollback, 'rollback_claim_digest') ||
    Object.hasOwn(rollback, 'review_claim_digest')
  ) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback record references a missing finalization claim.');
  }
  return {
    ...rollback,
    request_id: requestId,
    rolled_back_at: rolledBackAt,
  };
}

function validatePendingReviewArtifacts({ stage, claim, task, receipt }) {
  if (claim.operation !== 'review') return;
  const expectedTask = buildTaskArtifact(stage);
  if (task && digest(task) !== digest(expectedTask)) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The interrupted review task artifact does not match its finalization claim.');
  }
  if (receipt && !task) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'An interrupted review receipt exists without its task artifact.');
  }
  if (receipt) {
    const expectedReceipt = buildEvaluationReceipt(stage, expectedTask, claim.reviewed_at);
    if (digest(receipt) !== digest(expectedReceipt)) {
      fail('SKILLOPT_ARTIFACT_CORRUPT', 'The interrupted review receipt does not match its finalization claim.');
    }
  }
}

function stageView({
  stage,
  state,
  paths,
  reviewClaim,
  rollbackClaim,
  review,
  reviewIntegrity,
  rollback,
  receipt,
}) {
  return {
    stage_id: stage.stage_id,
    status: state,
    created_at: stage.created_at,
    stage_path: paths.stage,
    candidate: {
      candidate_id: stage.candidate.candidate_id,
      candidate_hash: stage.candidate.candidate_hash,
      trigger_terms: stage.candidate.trigger_terms,
      source_claim_ids: stage.candidate.source_claim_ids,
      evidence_ids: stage.candidate.evidence_ids,
      repo_ids: stage.candidate.repo_ids,
    },
    redaction: stage.redaction,
    baseline: stage.baseline,
    rollback: stage.rollback,
    review: review
      ? (reviewIntegrity === 'claim_bound'
        ? {
            status: 'owner_reviewed',
            owner_review_id: review.owner_review_id,
            reviewed_at: review.reviewed_at,
            task_path: paths.task,
            task_digest: review.task_digest,
            evaluation_receipt_path: paths.receipt,
            evaluation_receipt_digest: review.evaluation_receipt_digest,
            eligible_for_external_evaluation: !rollback && !rollbackClaim,
            active: false,
          }
        : {
            status: 'legacy_unbound_re_review_required',
            owner_reviewed: false,
            legacy_owner_review_present: true,
            eligible_for_external_evaluation: false,
            active: false,
            task_path: paths.task,
            evaluation_receipt_path: paths.receipt,
          })
      : (reviewClaim
        ? {
            status: 'owner_review_in_progress',
            owner_review_id: reviewClaim.owner_review_id,
            reviewed_at: reviewClaim.reviewed_at,
            owner_reviewed: false,
          }
        : { status: 'required', owner_reviewed: false }),
    rollback_record: rollback
      ? {
          status: 'rolled_back',
          rolled_back_at: rollback.rolled_back_at,
          rollback_ref: rollback.rollback.ref,
          rollback_hash: rollback.rollback.hash,
          task_revoked: rollback.task_revoked,
        }
      : (rollbackClaim
        ? {
            status: 'rollback_in_progress',
            request_id: rollbackClaim.request_id,
            rolled_back_at: rollbackClaim.rolled_back_at,
          }
        : null),
    evaluation_receipt: review && receipt
      ? {
          evaluation_state: receipt.evaluation_state,
          provider_state: receipt.provider?.state || null,
          validation_state: receipt.validation?.state || null,
          spend_state: receipt.spend?.state || null,
          adoption_approved: receipt.approval?.adoption_approved === true,
          eligible_for_external_evaluation: reviewIntegrity === 'claim_bound' && !rollback && !rollbackClaim,
        }
      : null,
    eligibility: {
      external_evaluation: reviewIntegrity === 'claim_bound' && !rollback && !rollbackClaim,
      active: false,
      reason: reviewIntegrity === 'legacy_unbound'
        ? 'legacy_review_unbound_re_review_or_migration_required'
        : (rollbackClaim ? 'rollback_in_progress' : null),
    },
    authority: stage.authority,
  };
}

function loadState({ dataDir, stageId, scope, create = false }) {
  const normalizedStageId = normalizeStageId(stageId);
  const normalizedScope = normalizeScope(scope);
  const layout = layoutFor(dataDir, { create });
  if (!layout) fail('SKILLOPT_STAGE_NOT_FOUND', 'No managed SkillOpt bridge state exists.');
  const stagePath = stageFile(layout, normalizedStageId);
  if (!fs.existsSync(stagePath)) {
    fail('SKILLOPT_STAGE_NOT_FOUND', `SkillOpt stage ${normalizedStageId} was not found.`);
  }
  const stage = validateStage(readJson(stagePath, 'SkillOpt stage artifact'), normalizedScope);
  const claimPath = layout.claims ? claimFile(layout, normalizedStageId) : null;
  const rollbackClaimPath = layout.rollbackClaims
    ? rollbackClaimFile(layout, normalizedStageId)
    : null;
  const reviewPath = reviewFile(layout, normalizedStageId);
  const rollbackPath = rollbackFile(layout, normalizedStageId);
  const taskPath = taskFile(layout, normalizedStageId);
  const receiptPath = receiptFile(layout, normalizedStageId);
  const rawClaim = claimPath ? readOptionalJson(claimPath, 'SkillOpt finalization claim') : null;
  const claim = rawClaim ? validateClaim(rawClaim, stage, normalizedStageId) : null;
  const rawRollbackClaim = rollbackClaimPath
    ? readOptionalJson(rollbackClaimPath, 'SkillOpt rollback-operation claim')
    : null;
  const rollbackClaim = rawRollbackClaim
    ? validateClaim(rawRollbackClaim, stage, normalizedStageId)
    : null;
  const reviewClaim = claim?.operation === 'review' ? claim : null;
  const legacyRollbackClaim = claim?.operation === 'rollback' ? claim : null;
  if (rollbackClaim && legacyRollbackClaim) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'A stage cannot retain both legacy and separate rollback-operation claims.');
  }
  if (rollbackClaim && rollbackClaim.operation !== 'rollback') {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'The rollback-operation claim must record a rollback operation.');
  }
  const rawReview = readOptionalJson(reviewPath, 'SkillOpt review artifact');
  const rawRollback = readOptionalJson(rollbackPath, 'SkillOpt rollback artifact');
  const task = readOptionalJson(taskPath, 'SkillOpt task artifact');
  const receipt = readOptionalJson(receiptPath, 'SkillOpt evaluation receipt');
  const review = rawReview
    ? validateReviewArtifact({
        review: rawReview,
        stage,
        stageId: normalizedStageId,
        task,
        receipt,
        claim: reviewClaim,
      })
    : null;
  validateRollbackClaimContext({ rollbackClaim, review, reviewClaim });
  const rollback = rawRollback
    ? validateRollbackArtifact({
        rollback: rawRollback,
        stage,
        stageId: normalizedStageId,
        review,
        reviewClaim,
        rollbackClaim,
        legacyClaim: legacyRollbackClaim || reviewClaim,
      })
    : null;

  if ((rollbackClaim || legacyRollbackClaim) && !review && (task || receipt)) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'A rollback finalization claim cannot retain review artifacts.');
  }
  if (!review && !rollback) {
    if (reviewClaim) {
      validatePendingReviewArtifacts({ stage, claim: reviewClaim, task, receipt });
    } else if (task || receipt) {
      fail('SKILLOPT_ARTIFACT_CORRUPT', 'A staged candidate has review artifacts without an immutable finalization claim.');
    }
  }
  if (rollback && reviewClaim && !review) {
    fail('SKILLOPT_ARTIFACT_CORRUPT', 'A rollback cannot finalize a pending owner-review claim.');
  }
  const reviewIntegrity = review ? (reviewClaim ? 'claim_bound' : 'legacy_unbound') : null;
  const state = rollback
    ? 'rolled_back'
    : ((rollbackClaim || legacyRollbackClaim)
      ? 'rollback_in_progress'
      : (review
        ? (reviewIntegrity === 'claim_bound' ? 'reviewed_staged_not_active' : 'reviewed_legacy_unbound')
        : (reviewClaim ? 'owner_review_in_progress' : 'awaiting_owner_review')));
  return {
    stage,
    claim,
    reviewClaim,
    rollbackClaim,
    review,
    reviewIntegrity,
    rollback,
    task,
    receipt,
    state,
    paths: {
      stage: stagePath,
      claim: claimPath,
      rollback_claim: rollbackClaimPath,
      review: reviewPath,
      rollback: rollbackPath,
      task: task ? taskPath : null,
      receipt: receipt ? receiptPath : null,
    },
    layout,
  };
}

function stageMatches({ stage, scope, candidate, config }) {
  return (
    stage.scope.project_id === scope.project_id &&
    stage.scope.repo_id === scope.repo_id &&
    stage.candidate.candidate_hash === candidate.candidate_hash &&
    stage.skillopt_project === config.skillopt_project &&
    stage.target_skill_path === config.target_skill_path &&
    stage.baseline.hash === config.baseline.hash &&
    stage.baseline.ref === config.baseline.ref
  );
}

function existingStageResult({ dataDir, destination, stageId, scope, candidate, config }) {
  const existing = readOptionalJson(destination, 'SkillOpt stage artifact');
  if (!existing) return null;
  const loaded = validateStage(existing, scope);
  if (!stageMatches({ stage: loaded, scope, candidate, config })) {
    fail('SKILLOPT_ARTIFACT_CONFLICT', 'The deterministic stage ID resolved to different staged content.');
  }
  return {
    ...loadState({ dataDir, stageId, scope, create: false }),
    created: false,
  };
}

function createStage({ dataDir, scope, candidate, config, requestId, createdAt, testHooks }) {
  assertNoRawCapture({ scope, candidate, config, request_id: requestId }, '$.skillopt_stage_request');
  const normalizedScope = normalizeScope(scope);
  const normalizedCandidate = normalizeCandidate(candidate);
  const normalizedConfig = normalizeStageConfig(config);
  const normalizedRequestId = boundedString(requestId, 'request_id', 128);
  const normalizedCreatedAt = requireIsoTimestamp(createdAt, 'created_at');
  const identity = {
    schema: STAGE_SCHEMA,
    scope: normalizedScope,
    candidate_hash: normalizedCandidate.candidate_hash,
    skillopt_project: normalizedConfig.skillopt_project,
    target_skill_path: normalizedConfig.target_skill_path,
    baseline: normalizedConfig.baseline,
  };
  const stageId = `skillopt_stage_${hashCanonical(identity).slice(0, 32)}`;
  const layout = layoutFor(dataDir, { create: true });
  const destination = stageFile(layout, stageId);
  const existing = existingStageResult({
    dataDir,
    destination,
    stageId,
    scope: normalizedScope,
    candidate: normalizedCandidate,
    config: normalizedConfig,
  });
  if (existing) return existing;
  const stage = {
    schema: STAGE_SCHEMA,
    stage_id: stageId,
    created_at: normalizedCreatedAt,
    stage_request_id: normalizedRequestId,
    scope: normalizedScope,
    candidate: normalizedCandidate,
    skillopt_project: normalizedConfig.skillopt_project,
    target_skill_path: normalizedConfig.target_skill_path,
    baseline: normalizedConfig.baseline,
    rollback: {
      ref: normalizedConfig.baseline.ref,
      hash: normalizedConfig.baseline.hash,
      action: 'owner_mediated_restore_only',
    },
    redaction: {
      state: 'redacted_structured_only',
      excluded_material: ['transcript', 'tool_output', 'repository_content', 'credentials'],
    },
    authority: {
      optimization: 'not_invoked',
      adoption: 'not_performed',
      publication: 'not_performed',
      spend: 'not_incurred',
    },
  };
  try {
    const stageWrite = writeOnce(destination, stage, 'SkillOpt stage artifact', {
      beforeFinalize: (context) => runTestHook(testHooks, 'beforeArtifactFinalize', context),
    });
    return {
      ...loadState({ dataDir, stageId, scope: normalizedScope, create: false }),
      created: stageWrite.created,
    };
  } catch (error) {
    if (error?.code !== 'SKILLOPT_ARTIFACT_CONFLICT') throw error;
    const raced = existingStageResult({
      dataDir,
      destination,
      stageId,
      scope: normalizedScope,
      candidate: normalizedCandidate,
      config: normalizedConfig,
    });
    if (raced) return raced;
    throw error;
  }
}

function reviewStage({
  dataDir,
  scope,
  stageId,
  requestId,
  ownerReviewId,
  confirm,
  reviewedAt,
  testHooks,
}) {
  if (confirm !== 'REVIEWED') {
    fail('OWNER_REVIEW_REQUIRED', 'review_skillopt_candidate requires the literal owner confirmation REVIEWED.');
  }
  const normalizedRequestId = boundedString(requestId, 'request_id', 128);
  const normalizedOwnerReviewId = safeIdentifier(ownerReviewId, 'owner_review_id');
  const normalizedReviewedAt = requireIsoTimestamp(reviewedAt, 'reviewed_at');
  let loaded = loadState({ dataDir, stageId, scope, create: false });
  if (loaded.rollback || loaded.rollbackClaim || loaded.claim?.operation === 'rollback') {
    fail('SKILLOPT_STAGE_ROLLED_BACK', 'A rolled-back stage cannot become eligible for external evaluation.');
  }
  if (loaded.review) {
    if (
      loaded.review.request_id !== normalizedRequestId ||
      loaded.review.owner_review_id !== normalizedOwnerReviewId
    ) {
      fail('SKILLOPT_ALREADY_REVIEWED', 'This stage already has a different explicit owner-review record.');
    }
    return { ...loaded, created: false };
  }
  let claim = loaded.reviewClaim;
  if (claim) {
    if (claim.operation !== 'review') {
      fail('SKILLOPT_STAGE_ROLLED_BACK', 'A rollback finalization claim prevents owner review.');
    }
    if (
      claim.request_id !== normalizedRequestId ||
      claim.owner_review_id !== normalizedOwnerReviewId
    ) {
      fail('SKILLOPT_REVIEW_IN_PROGRESS', 'This stage has a different owner-review finalization in progress.');
    }
  } else {
    const desiredClaim = buildReviewClaim(loaded.stage, {
      requestId: normalizedRequestId,
      ownerReviewId: normalizedOwnerReviewId,
      reviewedAt: normalizedReviewedAt,
    });
    try {
      claim = writeOnce(
        writableClaimFile(loaded.layout, loaded.stage.stage_id),
        desiredClaim,
        'SkillOpt finalization claim',
        { beforeFinalize: (context) => runTestHook(testHooks, 'beforeArtifactFinalize', context) },
      ).payload;
    } catch (error) {
      if (error?.code !== 'SKILLOPT_ARTIFACT_CONFLICT') throw error;
      loaded = loadState({ dataDir, stageId: loaded.stage.stage_id, scope, create: false });
      if (loaded.rollback || loaded.rollbackClaim || loaded.claim?.operation === 'rollback') {
        fail('SKILLOPT_STAGE_ROLLED_BACK', 'A rollback finalization claim prevents owner review.');
      }
      if (loaded.review) {
        if (
          loaded.review.request_id === normalizedRequestId &&
          loaded.review.owner_review_id === normalizedOwnerReviewId
        ) {
          return { ...loaded, created: false };
        }
        fail('SKILLOPT_ALREADY_REVIEWED', 'This stage already has a different explicit owner-review record.');
      }
      if (
        loaded.reviewClaim &&
        loaded.reviewClaim.request_id === normalizedRequestId &&
        loaded.reviewClaim.owner_review_id === normalizedOwnerReviewId
      ) {
        claim = loaded.reviewClaim;
      } else if (loaded.reviewClaim) {
        fail('SKILLOPT_REVIEW_IN_PROGRESS', 'This stage has a different owner-review finalization in progress.');
      } else {
        throw error;
      }
    }
  }
  const task = buildTaskArtifact(loaded.stage);
  const taskWrite = writeOnce(
    taskFile(loaded.layout, loaded.stage.stage_id),
    task,
    'SkillOpt task artifact',
    { beforeFinalize: (context) => runTestHook(testHooks, 'beforeArtifactFinalize', context) },
  );
  const receipt = buildEvaluationReceipt(loaded.stage, taskWrite.payload, claim.reviewed_at);
  const receiptWrite = writeOnce(
    receiptFile(loaded.layout, loaded.stage.stage_id),
    receipt,
    'SkillOpt evaluation receipt',
    { beforeFinalize: (context) => runTestHook(testHooks, 'beforeArtifactFinalize', context) },
  );
  runTestHook(testHooks, 'afterReceiptWrite', {
    claim,
    receipt: receiptWrite.payload,
    stage: loaded.stage,
    task: taskWrite.payload,
  });
  const review = {
    schema: REVIEW_SCHEMA,
    stage_id: loaded.stage.stage_id,
    request_id: claim.request_id,
    owner_review_id: claim.owner_review_id,
    reviewed_at: claim.reviewed_at,
    confirmation: 'REVIEWED',
    task_digest: digest(taskWrite.payload),
    evaluation_receipt_digest: digest(receiptWrite.payload),
    review_claim_digest: digest(claim),
    review_boundary: 'local_owner_assertion_no_external_identity_verification',
  };
  try {
    const reviewWrite = writeOnce(
      reviewFile(loaded.layout, loaded.stage.stage_id),
      review,
      'SkillOpt review artifact',
      { beforeFinalize: (context) => runTestHook(testHooks, 'beforeArtifactFinalize', context) },
    );
    return {
      ...loadState({ dataDir, stageId: loaded.stage.stage_id, scope, create: false }),
      created: reviewWrite.created,
    };
  } catch (error) {
    if (error?.code !== 'SKILLOPT_ARTIFACT_CONFLICT') throw error;
    const raced = loadState({ dataDir, stageId: loaded.stage.stage_id, scope, create: false });
    if (
      raced.review &&
      raced.review.request_id === normalizedRequestId &&
      raced.review.owner_review_id === normalizedOwnerReviewId
    ) {
      return { ...raced, created: false };
    }
    throw error;
  }
}

function rollbackStage({ dataDir, scope, stageId, requestId, confirm, rolledBackAt, testHooks }) {
  if (confirm !== 'ROLLBACK') {
    fail('ROLLBACK_CONFIRMATION_REQUIRED', 'rollback_skillopt_candidate requires the literal confirmation ROLLBACK.');
  }
  const normalizedRequestId = boundedString(requestId, 'request_id', 128);
  const normalizedRolledBackAt = requireIsoTimestamp(rolledBackAt, 'rolled_back_at');
  let loaded = loadState({ dataDir, stageId, scope, create: false });
  if (loaded.rollback) {
    if (loaded.rollback.request_id !== normalizedRequestId) {
      fail('SKILLOPT_ALREADY_ROLLED_BACK', 'This stage already has a different rollback record.');
    }
    return { ...loaded, created: false };
  }
  const reviewClaim = loaded.reviewClaim;
  if (reviewClaim && !loaded.review) {
    fail('SKILLOPT_REVIEW_IN_PROGRESS', 'A pending owner-review finalization must be retried or completed before rollback.');
  }
  let rollbackClaim = loaded.rollbackClaim || (loaded.claim?.operation === 'rollback' ? loaded.claim : null);
  let separateRollbackClaim = Boolean(loaded.rollbackClaim);
  if (rollbackClaim) {
    if (rollbackClaim.request_id !== normalizedRequestId) {
      fail('SKILLOPT_ROLLBACK_IN_PROGRESS', 'This stage has a different rollback finalization in progress.');
    }
  } else if (reviewClaim) {
    const desiredClaim = buildRollbackClaim(loaded.stage, {
      requestId: normalizedRequestId,
      rolledBackAt: normalizedRolledBackAt,
      review: loaded.review,
      reviewClaim,
    });
    try {
      rollbackClaim = writeOnce(
        writableRollbackClaimFile(loaded.layout, loaded.stage.stage_id),
        desiredClaim,
        'SkillOpt rollback-operation claim',
        { beforeFinalize: (context) => runTestHook(testHooks, 'beforeArtifactFinalize', context) },
      ).payload;
      separateRollbackClaim = true;
    } catch (error) {
      if (error?.code !== 'SKILLOPT_ARTIFACT_CONFLICT') throw error;
      loaded = loadState({ dataDir, stageId: loaded.stage.stage_id, scope, create: false });
      if (loaded.rollback) {
        if (loaded.rollback.request_id === normalizedRequestId) {
          return { ...loaded, created: false };
        }
        fail('SKILLOPT_ALREADY_ROLLED_BACK', 'This stage already has a different rollback record.');
      }
      if (loaded.reviewClaim && !loaded.review) {
        fail('SKILLOPT_REVIEW_IN_PROGRESS', 'A pending owner-review finalization must be retried or completed before rollback.');
      }
      rollbackClaim = loaded.rollbackClaim || (loaded.claim?.operation === 'rollback' ? loaded.claim : null);
      separateRollbackClaim = Boolean(loaded.rollbackClaim);
      if (rollbackClaim) {
        if (rollbackClaim.request_id !== normalizedRequestId) {
          fail('SKILLOPT_ROLLBACK_IN_PROGRESS', 'This stage has a different rollback finalization in progress.');
        }
      } else {
        throw error;
      }
    }
  } else {
    const desiredClaim = buildRollbackClaim(loaded.stage, {
      requestId: normalizedRequestId,
      rolledBackAt: normalizedRolledBackAt,
      review: loaded.review,
    });
    try {
      rollbackClaim = writeOnce(
        writableClaimFile(loaded.layout, loaded.stage.stage_id),
        desiredClaim,
        'SkillOpt finalization claim',
        { beforeFinalize: (context) => runTestHook(testHooks, 'beforeArtifactFinalize', context) },
      ).payload;
    } catch (error) {
      if (error?.code !== 'SKILLOPT_ARTIFACT_CONFLICT') throw error;
      loaded = loadState({ dataDir, stageId: loaded.stage.stage_id, scope, create: false });
      if (loaded.rollback) {
        if (loaded.rollback.request_id === normalizedRequestId) {
          return { ...loaded, created: false };
        }
        fail('SKILLOPT_ALREADY_ROLLED_BACK', 'This stage already has a different rollback record.');
      }
      if (loaded.reviewClaim) {
        if (!loaded.review) {
          fail('SKILLOPT_REVIEW_IN_PROGRESS', 'A pending owner-review finalization must be retried or completed before rollback.');
        }
        return rollbackStage({
          dataDir,
          scope,
          stageId: loaded.stage.stage_id,
          requestId: normalizedRequestId,
          confirm,
          rolledBackAt: normalizedRolledBackAt,
          testHooks,
        });
      }
      rollbackClaim = loaded.claim?.operation === 'rollback' ? loaded.claim : null;
      if (!rollbackClaim) throw error;
      if (rollbackClaim.request_id !== normalizedRequestId) {
        fail('SKILLOPT_ROLLBACK_IN_PROGRESS', 'This stage has a different rollback finalization in progress.');
      }
    }
  }
  const rollback = {
    schema: ROLLBACK_SCHEMA,
    stage_id: loaded.stage.stage_id,
    request_id: rollbackClaim.request_id,
    rolled_back_at: rollbackClaim.rolled_back_at,
    confirmation: 'ROLLBACK',
    rollback: loaded.stage.rollback,
    task_revoked: Boolean(loaded.review),
    finalization_claim_digest: digest(rollbackClaim),
    ...(separateRollbackClaim ? { rollback_claim_digest: digest(rollbackClaim) } : {}),
    ...(reviewClaim ? { review_claim_digest: digest(reviewClaim) } : {}),
    external_effects: {
      skill_file_modified: false,
      provider_called: false,
      publication_performed: false,
      spend_incurred: false,
    },
  };
  try {
    const rollbackWrite = writeOnce(
      rollbackFile(loaded.layout, loaded.stage.stage_id),
      rollback,
      'SkillOpt rollback artifact',
      { beforeFinalize: (context) => runTestHook(testHooks, 'beforeArtifactFinalize', context) },
    );
    return {
      ...loadState({ dataDir, stageId: loaded.stage.stage_id, scope, create: false }),
      created: rollbackWrite.created,
    };
  } catch (error) {
    if (error?.code !== 'SKILLOPT_ARTIFACT_CONFLICT') throw error;
    const raced = loadState({ dataDir, stageId: loaded.stage.stage_id, scope, create: false });
    if (raced.rollback && raced.rollback.request_id === normalizedRequestId) {
      return { ...raced, created: false };
    }
    throw error;
  }
}

function deleteManagedDirectory(directory, label) {
  if (!fs.existsSync(directory)) {
    return { removed: [], remaining: 0 };
  }
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    fail('UNSAFE_DELETE_TARGET', `The managed ${label} directory must not be a link.`);
  }
  const removed = [];
  let remaining = 0;
  const managedName = /^skillopt_stage_[a-f0-9]{32}\.json(?:\.tmp-\d+-[a-f0-9]{16})?$/;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!managedName.test(entry.name)) {
      remaining += 1;
      continue;
    }
    const target = managedFile(directory, entry.name, `managed ${label} artifact`);
    const targetStat = fs.lstatSync(target);
    if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
      fail('UNSAFE_DELETE_TARGET', `The managed ${label} artifact must be a regular file.`);
    }
    fs.rmSync(target, { force: true });
    removed.push(target);
  }
  if (fs.readdirSync(directory).length === 0) fs.rmdirSync(directory);
  return { removed, remaining };
}

function deleteBridgeArtifacts({ dataDir }) {
  const root = path.resolve(dataDir, 'skillopt');
  if (!fs.existsSync(root)) {
    return { removed: [], remaining_unmanaged_entry_count: 0 };
  }
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    fail('UNSAFE_DELETE_TARGET', 'The managed SkillOpt bridge directory must not be a link.');
  }
  const labels = new Map([
    ['stages', 'SkillOpt stage'],
    ['claims', 'SkillOpt finalization claim'],
    ['rollback-claims', 'SkillOpt rollback-operation claim'],
    ['reviews', 'SkillOpt review'],
    ['rollbacks', 'SkillOpt rollback'],
    ['tasks', 'SkillOpt task'],
    ['receipts', 'SkillOpt receipt'],
  ]);
  const removed = [];
  let remaining = 0;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const label = labels.get(entry.name);
    if (!label) {
      remaining += 1;
      continue;
    }
    const result = deleteManagedDirectory(
      managedFile(root, entry.name, `managed ${label} directory`),
      label,
    );
    removed.push(...result.removed);
    remaining += result.remaining;
  }
  if (fs.readdirSync(root).length === 0) fs.rmdirSync(root);
  return {
    removed,
    remaining_unmanaged_entry_count: remaining,
  };
}

function inspectStage({ dataDir, scope, stageId }) {
  return loadState({ dataDir, scope, stageId, create: false });
}

module.exports = {
  EVALUATION_RECEIPT_SCHEMA,
  REVIEW_SCHEMA,
  ROLLBACK_SCHEMA,
  STAGE_SCHEMA,
  TASK_SCHEMA,
  buildTaskArtifact,
  createStage,
  deleteBridgeArtifacts,
  inspectStage,
  reviewStage,
  rollbackStage,
  stageView,
};
