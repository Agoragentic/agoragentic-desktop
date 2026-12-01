'use strict';

const { hashCanonical } = require('../lib/canonical.cjs');
const { fail } = require('../lib/errors.cjs');

// Shared with evidence normalization: do not maintain a second payload shape.
const EVIDENCE_KEYS = new Set([
  'kind', 'outcome', 'source', 'observed_at', 'digest', 'summary', 'metadata',
]);
const MAX_EVIDENCE_PER_MEMORY = 32;
const EVIDENCE_ID_PATTERN = /^ev_[a-f0-9]{32}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;

function nonEmptyProvenance(value) {
  return typeof value === 'string' && value.trim().length > 0 &&
    !/^\[REDACTED(?::[^\]]+)?\]$/iu.test(value.trim());
}

function evidencePayload(row) {
  return Object.fromEntries([...EVIDENCE_KEYS].map((key) => [key, row[key]]));
}

/**
 * Recheck selected persisted evidence with the canonical normalizer supplied by
 * evidence.cjs. A digest is an integrity check, not source authentication or
 * proof of task coverage. This function never executes commands or fetches URLs.
 */
function verifySelectedEvidence(evidenceRows, requestedIds, normalizeEvidence) {
  if (!Array.isArray(requestedIds) || requestedIds.length === 0 ||
      requestedIds.length > MAX_EVIDENCE_PER_MEMORY) {
    fail('ADMISSIBLE_EVIDENCE_REQUIRED',
      `verified_done requires 1-${MAX_EVIDENCE_PER_MEMORY} explicitly selected admissible evidence_ids.`);
  }
  const uniqueIds = [...new Set(requestedIds)];
  if (uniqueIds.some((id) => typeof id !== 'string' || !EVIDENCE_ID_PATTERN.test(id))) {
    fail('INVALID_EVIDENCE_ID', 'evidence_ids contains an invalid evidence identifier.');
  }
  if (!Array.isArray(evidenceRows) || evidenceRows.length > MAX_EVIDENCE_PER_MEMORY) {
    fail('INVALID_EVIDENCE_ROWS', 'Attached evidence must be a bounded array.');
  }
  if (typeof normalizeEvidence !== 'function') {
    fail('INVALID_EVIDENCE_VERIFIER', 'The canonical evidence normalizer is required.');
  }

  const selected = new Set(uniqueIds);
  const byId = new Map();
  for (const row of evidenceRows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      fail('INVALID_EVIDENCE_ROWS', 'Attached evidence contains an invalid row.');
    }
    if (!selected.has(row.evidence_id)) continue;
    if (byId.has(row.evidence_id)) {
      fail('AMBIGUOUS_EVIDENCE_ID', 'A selected evidence identifier occurs more than once.');
    }
    byId.set(row.evidence_id, row);
  }

  for (const id of uniqueIds) {
    const row = byId.get(id);
    if (!row) fail('EVIDENCE_NOT_ATTACHED', `Evidence ${id} is not attached to this memory.`);
    // Never upgrade a previously non-admissible observation during selection.
    if (row.admissible !== true) {
      fail('EVIDENCE_NOT_ADMISSIBLE', `Evidence ${id} is not admissible for verified_done.`);
    }
    const payload = evidencePayload(row);
    let storedHash;
    try {
      storedHash = hashCanonical(payload);
    } catch {
      fail('EVIDENCE_REVALIDATION_FAILED', `Evidence ${id} has an invalid retained payload.`);
    }
    if (typeof row.evidence_hash !== 'string' || !HASH_PATTERN.test(row.evidence_hash) ||
        storedHash !== row.evidence_hash) {
      fail('EVIDENCE_INTEGRITY_MISMATCH', `Evidence ${id} does not match its retained digest.`);
    }
    let current;
    try {
      current = normalizeEvidence(payload);
    } catch {
      // Do not echo retained content or exception details into the diagnostic.
      fail('EVIDENCE_REVALIDATION_FAILED', `Evidence ${id} failed current evidence validation.`);
    }
    if (!current || current.admissible !== true) {
      fail('EVIDENCE_NOT_ADMISSIBLE', `Evidence ${id} is not admissible under current evidence rules.`);
    }
    if (current.evidence_hash !== row.evidence_hash) {
      fail('EVIDENCE_INTEGRITY_MISMATCH', `Evidence ${id} differs from its current normalized form.`);
    }
  }
  return uniqueIds;
}

module.exports = {
  EVIDENCE_KEYS,
  MAX_EVIDENCE_PER_MEMORY,
  nonEmptyProvenance,
  verifySelectedEvidence,
};
