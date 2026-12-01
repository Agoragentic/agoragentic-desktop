'use strict';

const { hashCanonical } = require('../lib/canonical.cjs');
const { hasNonExecutingTestFlag, inspectExitStatus } = require('../lib/command-verification.cjs');
const { fail } = require('../lib/errors.cjs');
const { assertNoRawCapture, redactDeep, redactString } = require('../lib/redaction.cjs');
const {
  EVIDENCE_KEYS,
  MAX_EVIDENCE_PER_MEMORY,
  nonEmptyProvenance,
  verifySelectedEvidence,
} = require('./verification.cjs');
const {
  assertKnownKeys,
  assertPlainObject,
  optionalString,
  requireIsoDate,
  requireJsonSize,
  requireString,
} = require('../lib/validation.cjs');

const ADMISSIBLE_OUTCOMES = Object.freeze({
  artifact_digest: new Set(['confirmed']),
  ci_check: new Set(['passed', 'succeeded']),
  command_result: new Set(['clean', 'passed', 'succeeded']),
  deployment_probe: new Set(['confirmed', 'passed', 'succeeded']),
  git_commit: new Set(['confirmed']),
  github_check: new Set(['passed', 'succeeded']),
  pull_request: new Set(['merged']),
  runtime_probe: new Set(['confirmed', 'passed', 'succeeded']),
  signed_receipt: new Set(['confirmed']),
  test: new Set(['passed']),
  test_result: new Set(['passed']),
});

const ADMISSIBLE_KINDS = new Set(Object.keys(ADMISSIBLE_OUTCOMES));
const SUCCESS_OUTCOMES = new Set(
  Object.values(ADMISSIBLE_OUTCOMES).flatMap((outcomes) => [...outcomes]),
);
const DIGEST_PATTERN = /^(?:sha256:)?[a-f0-9]{64}$/i;

function normalizeMetadata(value) {
  if (value === undefined) {
    return {};
  }
  assertPlainObject(value, 'evidence.metadata');
  assertNoRawCapture(value, '$.evidence.metadata');
  return requireJsonSize(redactDeep(value), 'evidence.metadata', 16 * 1024);
}

function hasKindSpecificProvenance(kind, metadata) {
  switch (kind) {
    case 'test':
    case 'test_result':
    case 'command_result': {
      const result = inspectExitStatus(metadata);
      return nonEmptyProvenance(metadata.command) && metadata.exit_code === 0 &&
        result.authoritative && result.exitCode === 0 &&
        (kind === 'command_result' || !hasNonExecutingTestFlag(metadata.command));
    }
    case 'git_commit':
      return (
        nonEmptyProvenance(metadata.repository) &&
        typeof metadata.sha === 'string' &&
        /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(metadata.sha)
      );
    case 'pull_request':
      return (
        nonEmptyProvenance(metadata.repository) &&
        Number.isInteger(metadata.number) &&
        metadata.number > 0
      );
    case 'ci_check':
    case 'github_check':
      return nonEmptyProvenance(metadata.repository) && nonEmptyProvenance(metadata.check);
    case 'signed_receipt':
      return nonEmptyProvenance(metadata.receipt_id);
    default:
      return true;
  }
}

function normalizeEvidence(input) {
  assertKnownKeys(input, EVIDENCE_KEYS, 'evidence');
  assertNoRawCapture(input, '$.evidence');

  const kind = requireString(input.kind, 'evidence.kind', {
    max: 64,
    pattern: /^[a-z][a-z0-9_.-]*$/,
  });
  const outcome = requireString(input.outcome, 'evidence.outcome', {
    max: 64,
    pattern: /^[a-z][a-z0-9_.-]*$/,
  });
  const source = redactString(requireString(input.source, 'evidence.source', { max: 1024 }));
  const observedAt = requireIsoDate(input.observed_at, 'evidence.observed_at');
  const digest = optionalString(input.digest, 'evidence.digest', { max: 80 });
  if (digest && !DIGEST_PATTERN.test(digest)) {
    fail('INVALID_EVIDENCE_DIGEST', 'evidence.digest must be a SHA-256 hex digest.');
  }
  const summary = redactString(requireString(input.summary, 'evidence.summary', { max: 2048 }));
  const metadata = normalizeMetadata(input.metadata);

  const normalized = {
    kind,
    outcome,
    source,
    observed_at: observedAt,
    digest: digest ? digest.toLowerCase().replace(/^sha256:/, '') : null,
    summary,
    metadata,
  };
  const allowedOutcomes = Object.hasOwn(ADMISSIBLE_OUTCOMES, kind)
    ? ADMISSIBLE_OUTCOMES[kind]
    : null;
  const admissible =
    Boolean(allowedOutcomes && allowedOutcomes.has(outcome)) &&
    normalized.digest !== null &&
    nonEmptyProvenance(normalized.source) &&
    hasKindSpecificProvenance(kind, metadata);

  return {
    ...normalized,
    admissible,
    evidence_hash: hashCanonical(normalized),
  };
}

function assertAdmissibleEvidence(evidenceRows, requestedIds) {
  return verifySelectedEvidence(evidenceRows, requestedIds, normalizeEvidence);
}

module.exports = {
  ADMISSIBLE_KINDS,
  ADMISSIBLE_OUTCOMES,
  MAX_EVIDENCE_PER_MEMORY,
  SUCCESS_OUTCOMES,
  assertAdmissibleEvidence,
  normalizeEvidence,
};
