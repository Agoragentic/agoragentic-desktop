'use strict';

const { randomBytes } = require('node:crypto');
const { deterministicId, hashCanonical } = require('../lib/canonical.cjs');
const { LedgerError, fail } = require('../lib/errors.cjs');
const {
  normalizeProjectId,
  normalizeScope,
} = require('../lib/identity.cjs');
const { normalizeRepoRoot } = require('../lib/paths.cjs');
const { assertNoRawCapture, redactDeep, redactString } = require('../lib/redaction.cjs');
const {
  assertKnownKeys,
  assertPlainObject,
  normalizeLimit,
  optionalString,
  requireIsoDate,
  requireJsonSize,
  requireRequestId,
  requireString,
} = require('../lib/validation.cjs');
const { SQLiteStore } = require('../store/sqlite-store.cjs');
const {
  MAX_EVIDENCE_PER_MEMORY,
  assertAdmissibleEvidence,
  normalizeEvidence,
} = require('./evidence.cjs');
const { MEMORY_STATES, assertState, assertTransition } = require('./states.cjs');

const EVENT_SCHEMA = 'agoragentic.memory.event.v1';
const BRIEFING_SCHEMA = 'agoragentic.memory.briefing.v1';

const MEMORY_TYPES = Object.freeze([
  'goal',
  'intent',
  'decision',
  'checkpoint',
  'open_loop',
  'blocker',
  'validation',
  'commit',
  'pull_request',
  'issue',
  'review_feedback',
  'hypothesis',
  'artifact',
  'preference',
]);

const SENSITIVITY_LEVELS = Object.freeze([
  'public',
  'internal',
  'team',
  'private',
  'restricted',
]);

const INITIAL_STATES = new Set([
  'proposed',
  'open',
  'in_progress',
  'blocked',
  'candidate_done',
]);

const DEFAULT_RECALL_STATES = Object.freeze([
  'verified_done',
  'blocked',
  'in_progress',
  'open',
  'candidate_done',
]);
const MAX_RECALL_EVIDENCE = 4;
// The adapter emits at most 50 claims per record; reserve one full generation
// of headroom while the store's maximum + 1 probe fails closed on duplicates.
const MAX_LIVE_ECF_CLAIMS = 100;
// Batch reconciliation intentionally has a practical operational ceiling. The
// adapter must fail before mutation when the substantive side exceeds this
// bound; it must never infer absence from a truncated result.
const MAX_LIVE_ECF_BATCH_CLAIMS = 2_000;
// A bounded recovery window admits the largest legacy state that the old
// reconciliation algorithm could leave live: 2,000 substantive claims plus
// up to 2,000 removal markers or bridges. Source-boundary compaction reduces
// successful imports back to the stricter substantive and boundary caps.
const MAX_LIVE_ECF_RECONCILIATION_ROWS = 4_000;
const MAX_LIVE_TEST_CLAIMS = 10_000;

const MEMORY_KEYS = new Set([
  'session_id',
  'type',
  'state',
  'title',
  'summary',
  'next_action',
  'confidence',
  'salience',
  'sensitivity',
  'observed_at',
  'supersedes',
  'metadata',
]);
const RECORD_KEYS = new Set(['scope', 'request_id', 'actor', 'memory', 'evidence']);
const ADD_EVIDENCE_KEYS = new Set([
  'scope',
  'request_id',
  'actor',
  'memory_id',
  'evidence',
]);
const TRANSITION_KEYS = new Set([
  'scope',
  'request_id',
  'actor',
  'memory_id',
  'to_state',
  'reason',
  'evidence_ids',
]);
const FORGET_KEYS = new Set([
  'scope',
  'request_id',
  'actor',
  'memory_id',
  'defer_maintenance',
]);
const CONTROL_MUTATION_KEYS = new Set([
  'scope',
  'request_id',
  'actor',
  'operation',
  'request_payload',
  'result',
  'details',
]);
const CONTROL_OPERATIONS = new Set(['control.memories_forgotten']);
const READ_KEYS = new Set(['scope', 'memory_id']);
const EVIDENCE_READ_KEYS = new Set(['scope', 'memory_id', 'evidence_id']);
const SEARCH_KEYS = new Set([
  'scope',
  'query',
  'states',
  'limit',
  'exclude_telemetry',
  'observed_from',
  'observed_to',
]);
const EVENT_LIST_KEYS = new Set(['scope', 'memory_id', 'after', 'cursor', 'limit']);
const RECEIPT_KEYS = new Set(['scope', 'request_id']);
const BRIEFING_KEYS = new Set(['scope', 'states', 'limit']);
const REGISTER_REPOSITORY_KEYS = new Set([
  'scope',
  'request_id',
  'actor',
  'repo_path',
  'metadata',
]);
const LIST_REPOSITORY_KEYS = new Set(['project_id']);
const EMPTY_KEYS = new Set();
const FIND_MEMORY_SCOPE_KEYS = new Set(['memory_id']);
const FIND_EVIDENCE_SCOPE_KEYS = new Set(['evidence_id']);
const FIND_LIVE_ECF_CLAIMS_KEYS = new Set([
  'scope',
  'source_path',
  'work_id',
  'source_line',
]);
const LIST_LIVE_ECF_CLAIMS_KEYS = new Set(['scope']);
const LIST_LIVE_ECF_RECONCILIATION_STATE_KEYS = new Set(['scope']);
const LIST_LIVE_TERMINAL_ECF_CLAIMS_KEYS = new Set(['scope']);
const FIND_LIVE_TEST_CLAIMS_KEYS = new Set([
  'scope',
  'test_command_digest',
]);
const SET_CURSOR_KEYS = new Set([
  'scope',
  'request_id',
  'actor',
  'source',
  'cursor',
  'observed_at',
  'expected_cursor_hash',
]);
const GET_CURSOR_KEYS = new Set(['scope', 'source']);

function normalizeClock(clock) {
  const value = clock();
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    fail('INVALID_CLOCK', 'clock() must return a valid date or timestamp.');
  }
  return date.toISOString();
}

function normalizeActor(value) {
  return redactString(
    value === undefined
      ? 'local-codex'
      : requireString(value, 'actor', {
          max: 128,
          pattern: /^[^\s][^\u0000-\u001f\u007f]*$/,
        }),
  );
}

function normalizeScore(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    fail('INVALID_INPUT', `${label} must be a finite number from 0 through 1.`);
  }
  return value;
}

function normalizeMemoryId(value) {
  return requireString(value, 'memory_id', {
    max: 40,
    pattern: /^mem_[a-f0-9]{32}$/,
  });
}

function normalizeEvidenceId(value) {
  return requireString(value, 'evidence_id', {
    max: 39,
    pattern: /^ev_[a-f0-9]{32}$/,
  });
}

function normalizeMemory(input) {
  assertKnownKeys(input, MEMORY_KEYS, 'memory');
  assertNoRawCapture(input, '$.memory');

  const redacted = redactDeep(input);
  const type = requireString(redacted.type, 'memory.type', {
    max: 64,
    pattern: /^[a-z][a-z0-9_.-]*$/,
  });
  if (!MEMORY_TYPES.includes(type)) {
    fail('INVALID_MEMORY_TYPE', `Unsupported memory type: ${type}.`);
  }

  const metadata = redacted.metadata ?? {};
  assertPlainObject(metadata, 'memory.metadata');
  requireJsonSize(metadata, 'memory.metadata', 32 * 1024);

  const requestedState =
    redacted.state ??
    (type === 'checkpoint' && metadata.inferred === true ? 'candidate_done' : 'open');
  const state = assertState(requestedState);
  if (!INITIAL_STATES.has(state)) {
    fail(
      'INVALID_INITIAL_STATE',
      `New memories cannot start in ${state}; use a receipt-backed transition instead.`,
    );
  }

  const supersedesInput = redacted.supersedes ?? [];
  if (!Array.isArray(supersedesInput) || supersedesInput.length > 32) {
    fail('INVALID_INPUT', 'memory.supersedes must be an array with at most 32 entries.');
  }
  const supersedes = [...new Set(supersedesInput.map(normalizeMemoryId))].sort();

  const normalized = {
    session_id: optionalString(redacted.session_id, 'memory.session_id', { max: 256 }),
    type,
    state,
    title: requireString(redacted.title, 'memory.title', { max: 256 }),
    summary: requireString(redacted.summary, 'memory.summary', { max: 16 * 1024 }),
    next_action: optionalString(redacted.next_action, 'memory.next_action', {
      max: 4096,
    }),
    confidence: normalizeScore(redacted.confidence, 'memory.confidence'),
    salience: normalizeScore(redacted.salience, 'memory.salience'),
    sensitivity: requireString(redacted.sensitivity, 'memory.sensitivity', {
      max: 32,
      pattern: /^[a-z_]+$/,
    }),
    observed_at: requireIsoDate(redacted.observed_at, 'memory.observed_at'),
    supersedes,
    metadata,
  };
  if (!SENSITIVITY_LEVELS.includes(normalized.sensitivity)) {
    fail(
      'INVALID_SENSITIVITY',
      `memory.sensitivity must be one of: ${SENSITIVITY_LEVELS.join(', ')}.`,
    );
  }

  const claim = {
    type: normalized.type,
    title: normalized.title,
    summary: normalized.summary,
    next_action: normalized.next_action,
    sensitivity: normalized.sensitivity,
    supersedes: normalized.supersedes,
    metadata: normalized.metadata,
  };

  return {
    ...normalized,
    dedupe_hash: hashCanonical(claim),
  };
}

function normalizeStates(states, fallback) {
  if (states === undefined) {
    return [...fallback];
  }
  if (!Array.isArray(states) || states.length === 0 || states.length > MEMORY_STATES.length) {
    fail('INVALID_MEMORY_STATE', 'states must be a non-empty array of memory states.');
  }
  return [...new Set(states.map(assertState))];
}

function normalizeSource(value) {
  return requireString(value, 'source', {
    max: 128,
    pattern: /^[a-z][a-z0-9_.:/-]*$/,
  });
}

function normalizeHash(value, label) {
  return requireString(value, label, {
    min: 64,
    max: 64,
    pattern: /^[a-f0-9]{64}$/,
  });
}

function decodeEventCursor(value) {
  const encoded = requireString(value, 'cursor', {
    max: 128,
    pattern: /^[A-Za-z0-9_-]+$/,
  });
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    fail('INVALID_EVENT_CURSOR', 'cursor is not a valid event continuation cursor.');
  }
  if (
    !parsed ||
    parsed.v !== 1 ||
    typeof parsed.rowid !== 'string' ||
    !/^[1-9][0-9]*$/.test(parsed.rowid)
  ) {
    fail('INVALID_EVENT_CURSOR', 'cursor has an unsupported event continuation shape.');
  }
  const rowid = Number(parsed.rowid);
  if (!Number.isSafeInteger(rowid) || rowid < 1) {
    fail('INVALID_EVENT_CURSOR', 'cursor row identity is outside the supported range.');
  }
  return rowid;
}

function normalizeMetadata(value, label, maxBytes = 32 * 1024) {
  const input = value ?? {};
  assertPlainObject(input, label);
  assertNoRawCapture(input, `$.${label}`);
  return requireJsonSize(redactDeep(input), label, maxBytes);
}

function publicScope(scope) {
  return {
    project_id: scope.project_id,
    repo_id: scope.repo_id,
    scope_key: scope.scope_key,
  };
}

function evidenceReference(evidence) {
  return {
    id: evidence.evidence_id,
    evidence_id: evidence.evidence_id,
    memory_id: evidence.memory_id,
    scope_key: evidence.scope_key,
    kind: evidence.kind,
    outcome: evidence.outcome,
    source:
      evidence.source.length <= 256
        ? evidence.source
        : `${evidence.source.slice(0, 255)}…`,
    observed_at: evidence.observed_at,
    digest: evidence.digest,
    admissible: evidence.admissible,
    evidence_hash: evidence.evidence_hash,
  };
}

function publicMemory(scope, memory, { evidenceMode = 'full' } = {}) {
  if (!memory) {
    return null;
  }
  const {
    memory_id: id,
    scope_key: _scopeKey,
    search_rank: searchRank,
    ...rest
  } = memory;
  const allEvidence = Array.isArray(rest.evidence) ? rest.evidence : [];
  if (evidenceMode === 'references') {
    rest.evidence = [...allEvidence]
      .sort(
        (a, b) =>
          Number(b.admissible) - Number(a.admissible) ||
          String(b.observed_at).localeCompare(String(a.observed_at)) ||
          String(a.evidence_id).localeCompare(String(b.evidence_id)),
      )
      .slice(0, MAX_RECALL_EVIDENCE)
      .map(evidenceReference);
  }
  const result = {
    id,
    project_id: scope.project_id,
    repo_id: scope.repo_id,
    ...rest,
    evidence_total: allEvidence.length,
    evidence_truncated:
      evidenceMode === 'references' && allEvidence.length > MAX_RECALL_EVIDENCE,
    scope: publicScope(scope),
  };
  if (searchRank !== undefined) {
    result.search_rank = searchRank;
  }
  return result;
}

function createEvent({
  scope,
  memoryId,
  operation,
  requestId,
  actor,
  occurredAt,
  previousState = null,
  currentState = null,
  details,
}) {
  const publicEvent = {
    schema: EVENT_SCHEMA,
    event_id: deterministicId(
      'evt',
      {
        scope_key: scope.scope_key,
        request_id: requestId,
        operation,
      },
      32,
    ),
    scope: publicScope(scope),
    memory_id: memoryId,
    operation,
    request_id: requestId,
    actor,
    occurred_at: occurredAt,
    previous_state: previousState,
    current_state: currentState,
    details: redactDeep(details),
  };
  return {
    ...publicEvent,
    scope_key: scope.scope_key,
    event_hash: hashCanonical(publicEvent),
  };
}

function receiptView(receipt, replayed) {
  return {
    receipt_id: receipt.receipt_id,
    request_id: receipt.request_id,
    operation: receipt.operation,
    request_hash: receipt.request_hash,
    event_id: receipt.event_id,
    created_at: receipt.created_at,
    replayed,
  };
}

function idempotencyPayload(value) {
  if (Array.isArray(value)) return value.map(idempotencyPayload);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'observed_at')
      .map(([key, item]) => [key, idempotencyPayload(item)]),
  );
}

class MemoryLedger {
  constructor({ databasePath, clock = () => new Date() }) {
    if (typeof clock !== 'function') {
      fail('INVALID_CLOCK', 'clock must be a function.');
    }
    this.clock = clock;
    this.store = new SQLiteStore({ databasePath });
  }

  #now() {
    return normalizeClock(this.clock);
  }

  transaction(callback) {
    if (typeof callback !== 'function') {
      fail('INVALID_TRANSACTION_CALLBACK', 'transaction requires a synchronous callback.');
    }
    return this.store.transaction(() => {
      const result = callback();
      if (result && typeof result.then === 'function') {
        fail(
          'ASYNC_TRANSACTION_UNSUPPORTED',
          'transaction callbacks must complete synchronously.',
        );
      }
      return result;
    });
  }

  #tombstoneMemoryHistory(scope, memoryId, tombstoneId) {
    const actor = 'agoragentic-memory-forget';
    const details = {
      content_forgotten: true,
      tombstone_id: tombstoneId,
    };
    const tombstones = this.store.listMemoryEvents(scope.scope_key, memoryId).map((event) => {
      const {
        event_hash: _eventHash,
        continuation_cursor: _continuationCursor,
        ...eventBody
      } = event;
      const forgottenEvent = {
        ...eventBody,
        memory_id: null,
        actor,
        previous_state: null,
        current_state: null,
        details,
      };
      const receipt = this.store.getReceiptByEvent(scope.scope_key, event.event_id);
      return {
        event_id: event.event_id,
        actor,
        details,
        event_hash: hashCanonical(forgottenEvent),
        receipt: receipt
          ? {
              request_hash: hashCanonical({
                tombstone_id: tombstoneId,
                receipt_id: receipt.receipt_id,
              }),
              result: {
                content_forgotten: true,
                tombstone_id: tombstoneId,
              },
            }
          : null,
      };
    });
    this.store.scrubMemoryHistory(scope.scope_key, memoryId, tombstones);
  }

  #mutate({ scope, requestId, actor, operation, requestPayload, execute }) {
    const requestHash = hashCanonical({
      operation,
      payload: idempotencyPayload(redactDeep(requestPayload)),
    });

    return this.store.transaction(() => {
      const now = this.#now();
      this.store.ensureScope(scope, now);
      const existing = this.store.getReceipt(scope.scope_key, requestId);
      if (existing) {
        if (existing.operation !== operation || existing.request_hash !== requestHash) {
          fail(
            'REQUEST_ID_CONFLICT',
            `request_id ${requestId} was already used for a different mutation.`,
          );
        }
        return {
          ...existing.result,
          receipt: receiptView(existing, true),
        };
      }

      const mutation = execute(now);
      const event = createEvent({
        scope,
        requestId,
        actor,
        operation,
        occurredAt: now,
        ...mutation.event,
      });
      this.store.insertEvent(event);

      const receipt = {
        receipt_id: deterministicId(
          'rcpt',
          {
            scope_key: scope.scope_key,
            request_id: requestId,
          },
          32,
        ),
        scope_key: scope.scope_key,
        request_id: requestId,
        operation,
        request_hash: requestHash,
        result: mutation.result,
        event_id: event.event_id,
        created_at: now,
      };
      this.store.insertReceipt(receipt);
      return {
        ...mutation.result,
        receipt: receiptView(receipt, false),
      };
    });
  }

  registerRepository(input) {
    assertKnownKeys(input, REGISTER_REPOSITORY_KEYS, 'registerRepository');
    assertNoRawCapture(input, '$.registerRepository');
    const scope = normalizeScope(input.scope);
    const requestId = requireRequestId(input.request_id);
    const actor = normalizeActor(input.actor);
    const canonicalPath = normalizeRepoRoot(input.repo_path, {
      mustExist: true,
      realpath: true,
    });
    const repoPath = redactString(canonicalPath);
    const metadata = normalizeMetadata(input.metadata, 'repository.metadata');
    const pathHash = hashCanonical(repoPath);

    return this.#mutate({
      scope,
      requestId,
      actor,
      operation: 'repository.registered',
      requestPayload: { actor, repo_path: repoPath, metadata },
      execute: (now) => {
        const stored = this.store.upsertRepository({
          scope_key: scope.scope_key,
          repo_path: repoPath,
          metadata,
          registered_at: now,
          updated_at: now,
        });
        return {
          result: {
            scope_key: scope.scope_key,
            project_id: scope.project_id,
            repo_id: scope.repo_id,
            repo_path_hash: pathHash,
            registered: stored.inserted,
            registered_at: stored.registered_at,
          },
          event: {
            memoryId: null,
            details: {
              repo_path_hash: pathHash,
              registered: stored.inserted,
            },
          },
        };
      },
    });
  }

  listRepositories(input) {
    assertKnownKeys(input, LIST_REPOSITORY_KEYS, 'listRepositories');
    const projectId = normalizeProjectId(input.project_id);
    return this.store.listRepositories(projectId);
  }

  listAllRepositories(input = {}) {
    assertKnownKeys(input, EMPTY_KEYS, 'listAllRepositories');
    return this.store.listAllRepositories();
  }

  findMemoryScope(input) {
    assertKnownKeys(input, FIND_MEMORY_SCOPE_KEYS, 'findMemoryScope');
    return this.store.findMemoryScope(normalizeMemoryId(input.memory_id));
  }

  findEvidenceScope(input) {
    assertKnownKeys(input, FIND_EVIDENCE_SCOPE_KEYS, 'findEvidenceScope');
    return this.store.findEvidenceScope(normalizeEvidenceId(input.evidence_id));
  }

  findLiveEcfClaims(input) {
    assertKnownKeys(input, FIND_LIVE_ECF_CLAIMS_KEYS, 'findLiveEcfClaims');
    const scope = normalizeScope(input.scope);
    const sourcePath = requireString(input.source_path, 'source_path', {
      max: 128,
      pattern:
        /^\.ecf-core\/worklog\/(?:current\.json|history\.jsonl|checkpoints\.jsonl|finished\.json|status\.json|handoff\.json|work-memory\.json)$/,
    });
    if (!Object.hasOwn(input, 'work_id')) {
      fail(
        'INVALID_INPUT',
        'findLiveEcfClaims requires an explicit work_id string or null.',
      );
    }
    const workId = optionalString(input.work_id, 'work_id', { max: 256 });
    if (!Object.hasOwn(input, 'source_line')) {
      fail(
        'INVALID_INPUT',
        'findLiveEcfClaims requires an explicit source_line integer or null.',
      );
    }
    const sourceLine = input.source_line;
    if (
      sourceLine !== null &&
      (!Number.isInteger(sourceLine) || sourceLine < 1 || sourceLine > 5_000)
    ) {
      fail('INVALID_INPUT', 'source_line must be null or an integer from 1 through 5000.');
    }
    return this.store
      .findLiveEcfClaims(scope.scope_key, {
        sourcePath,
        workId,
        sourceLine,
        maximum: MAX_LIVE_ECF_CLAIMS,
      })
      .map((memory) => publicMemory(scope, memory, { evidenceMode: 'references' }));
  }

  listLiveEcfClaims(input) {
    assertKnownKeys(input, LIST_LIVE_ECF_CLAIMS_KEYS, 'listLiveEcfClaims');
    const scope = normalizeScope(input.scope);
    return this.store
      .listLiveEcfClaims(scope.scope_key, {
        maximum: MAX_LIVE_ECF_BATCH_CLAIMS,
      })
      .map((memory) => publicMemory(scope, memory, { evidenceMode: 'references' }));
  }

  listLiveEcfReconciliationState(input) {
    assertKnownKeys(
      input,
      LIST_LIVE_ECF_RECONCILIATION_STATE_KEYS,
      'listLiveEcfReconciliationState',
    );
    const scope = normalizeScope(input.scope);
    return this.store
      .listLiveEcfReconciliationState(scope.scope_key, {
        maximum: MAX_LIVE_ECF_RECONCILIATION_ROWS,
      })
      .map((memory) => publicMemory(scope, memory, { evidenceMode: 'references' }));
  }

  listLiveTerminalEcfClaims(input) {
    assertKnownKeys(
      input,
      LIST_LIVE_TERMINAL_ECF_CLAIMS_KEYS,
      'listLiveTerminalEcfClaims',
    );
    const scope = normalizeScope(input.scope);
    return this.store
      .listLiveTerminalEcfClaims(scope.scope_key, {
        maximum: MAX_LIVE_ECF_BATCH_CLAIMS,
      })
      .map((memory) => publicMemory(scope, memory, { evidenceMode: 'references' }));
  }

  findLiveTestClaims(input) {
    assertKnownKeys(input, FIND_LIVE_TEST_CLAIMS_KEYS, 'findLiveTestClaims');
    const scope = normalizeScope(input.scope);
    const testCommandDigest = normalizeHash(
      input.test_command_digest,
      'test_command_digest',
    );
    return this.store
      .findLiveTestClaims(scope.scope_key, {
        testCommandDigest,
        maximum: MAX_LIVE_TEST_CLAIMS,
      })
      .map((memory) => publicMemory(scope, memory, { evidenceMode: 'references' }));
  }

  setCursor(input) {
    assertKnownKeys(input, SET_CURSOR_KEYS, 'setCursor');
    assertNoRawCapture(input, '$.setCursor');
    const scope = normalizeScope(input.scope);
    const requestId = requireRequestId(input.request_id);
    const actor = normalizeActor(input.actor);
    const source = normalizeSource(input.source);
    const cursor = redactString(requireString(input.cursor, 'cursor', { max: 4096 }));
    const observedAt =
      input.observed_at === undefined
        ? null
        : requireIsoDate(input.observed_at, 'observed_at');
    const expectedCursorHash =
      input.expected_cursor_hash === undefined || input.expected_cursor_hash === null
        ? null
        : normalizeHash(input.expected_cursor_hash, 'expected_cursor_hash');
    const cursorHash = hashCanonical(cursor);

    return this.#mutate({
      scope,
      requestId,
      actor,
      operation: 'cursor.set',
      requestPayload: {
        actor,
        source,
        cursor,
        observed_at: observedAt,
        expected_cursor_hash: expectedCursorHash,
      },
      execute: (now) => {
        const stored = this.store.upsertCursor({
          scope_key: scope.scope_key,
          source,
          cursor,
          cursor_hash: cursorHash,
          expected_cursor_hash: expectedCursorHash,
          observed_at: observedAt ?? now,
          updated_at: now,
        });
        return {
          result: {
            scope_key: scope.scope_key,
            source,
            cursor_hash: cursorHash,
            inserted: stored.inserted,
            unchanged: stored.unchanged,
            previous_cursor_hash: stored.previous_cursor_hash,
          },
          event: {
            memoryId: null,
            details: {
              source,
              cursor_hash: cursorHash,
              inserted: stored.inserted,
              unchanged: stored.unchanged,
              previous_cursor_hash: stored.previous_cursor_hash,
            },
          },
        };
      },
    });
  }

  getCursor(input) {
    assertKnownKeys(input, GET_CURSOR_KEYS, 'getCursor');
    const scope = normalizeScope(input.scope);
    const source = normalizeSource(input.source);
    return this.store.getCursor(scope.scope_key, source);
  }

  recordControlMutation(input) {
    assertKnownKeys(input, CONTROL_MUTATION_KEYS, 'recordControlMutation');
    assertNoRawCapture(input, '$.recordControlMutation');
    const scope = normalizeScope(input.scope);
    const requestId = requireRequestId(input.request_id);
    const actor = normalizeActor(input.actor);
    const operation = requireString(input.operation, 'operation', {
      max: 128,
      pattern: /^control\.[a-z][a-z0-9_.-]*$/,
    });
    if (!CONTROL_OPERATIONS.has(operation)) {
      fail('INVALID_CONTROL_OPERATION', `Unsupported control operation: ${operation}.`);
    }
    const requestPayload = normalizeMetadata(
      input.request_payload,
      'control.request_payload',
      64 * 1024,
    );
    const result = normalizeMetadata(input.result, 'control.result', 64 * 1024);
    const details = normalizeMetadata(input.details, 'control.details');

    return this.#mutate({
      scope,
      requestId,
      actor,
      operation,
      requestPayload: { ...requestPayload, actor },
      execute: () => ({
        result,
        event: {
          memoryId: null,
          previousState: null,
          currentState: null,
          details,
        },
      }),
    });
  }

  recordMemory(input) {
    assertKnownKeys(input, RECORD_KEYS, 'recordMemory');
    assertNoRawCapture(input, '$.recordMemory');
    const scope = normalizeScope(input.scope);
    const requestId = requireRequestId(input.request_id);
    const actor = normalizeActor(input.actor);
    const memory = normalizeMemory(input.memory);

    if (
      !Array.isArray(input.evidence) ||
      input.evidence.length === 0 ||
      input.evidence.length > MAX_EVIDENCE_PER_MEMORY
    ) {
      fail(
        'EVIDENCE_REQUIRED',
        `recordMemory requires 1-${MAX_EVIDENCE_PER_MEMORY} provenance evidence entries.`,
      );
    }
    const evidence = input.evidence.map(normalizeEvidence);

    return this.#mutate({
      scope,
      requestId,
      actor,
      operation: 'memory.recorded',
      requestPayload: { actor, memory, evidence },
      execute: (now) => {
        let row = this.store.findMemoryByDedupe(scope.scope_key, memory.dedupe_hash);
        const deduplicated = Boolean(row);
        if (!row) {
          for (const supersededId of memory.supersedes) {
            if (!this.store.getMemory(scope.scope_key, supersededId)) {
              fail(
                'SUPERSEDED_MEMORY_NOT_FOUND',
                `Superseded memory ${supersededId} does not exist in this repository scope.`,
              );
            }
          }

          let memoryId;
          do {
            memoryId = `mem_${randomBytes(16).toString('hex')}`;
          } while (this.store.findMemoryScope(memoryId));
          this.store.insertMemory({
            ...memory,
            memory_id: memoryId,
            scope_key: scope.scope_key,
            created_at: now,
            updated_at: now,
            verified_at: null,
          });
          for (const supersededId of memory.supersedes) {
            this.store.insertSupersession(
              scope.scope_key,
              supersededId,
              memoryId,
              now,
            );
          }
          row = this.store.getMemory(scope.scope_key, memoryId);
        }

        const evidenceIds = [];
        let insertedEvidence = 0;
        for (const item of evidence) {
          const evidenceId = deterministicId(
            'ev',
            {
              scope_key: scope.scope_key,
              memory_id: row.memory_id,
              evidence_hash: item.evidence_hash,
            },
            32,
          );
          const inserted = this.store.insertEvidence({
            ...item,
            evidence_id: evidenceId,
            memory_id: row.memory_id,
            scope_key: scope.scope_key,
            created_at: now,
          });
          evidenceIds.push(inserted.evidence_id);
          insertedEvidence += inserted.inserted ? 1 : 0;
        }

        return {
          result: {
            memory_id: row.memory_id,
            state: row.state,
            dedupe_hash: memory.dedupe_hash,
            deduplicated,
            evidence_ids: evidenceIds,
            inserted_evidence_count: insertedEvidence,
          },
          event: {
            memoryId: row.memory_id,
            previousState: deduplicated ? row.state : null,
            currentState: row.state,
            details: {
              dedupe_hash: memory.dedupe_hash,
              deduplicated,
              evidence_ids: evidenceIds,
              inserted_evidence_count: insertedEvidence,
              supersedes: memory.supersedes,
            },
          },
        };
      },
    });
  }

  addEvidence(input) {
    assertKnownKeys(input, ADD_EVIDENCE_KEYS, 'addEvidence');
    assertNoRawCapture(input, '$.addEvidence');
    const scope = normalizeScope(input.scope);
    const requestId = requireRequestId(input.request_id);
    const actor = normalizeActor(input.actor);
    const memoryId = normalizeMemoryId(input.memory_id);
    const evidence = normalizeEvidence(input.evidence);

    return this.#mutate({
      scope,
      requestId,
      actor,
      operation: 'evidence.added',
      requestPayload: { actor, memory_id: memoryId, evidence },
      execute: (now) => {
        const memory = this.store.getMemory(scope.scope_key, memoryId);
        if (!memory) {
          fail('MEMORY_NOT_FOUND', `Memory ${memoryId} was not found in this scope.`);
        }
        const evidenceId = deterministicId(
          'ev',
          {
            scope_key: scope.scope_key,
            memory_id: memoryId,
            evidence_hash: evidence.evidence_hash,
          },
          32,
        );
        const inserted = this.store.insertEvidence({
          ...evidence,
          evidence_id: evidenceId,
          memory_id: memoryId,
          scope_key: scope.scope_key,
          created_at: now,
        });
        return {
          result: {
            memory_id: memoryId,
            state: memory.state,
            evidence_id: inserted.evidence_id,
            evidence_hash: evidence.evidence_hash,
            admissible: evidence.admissible,
            deduplicated: !inserted.inserted,
          },
          event: {
            memoryId,
            previousState: memory.state,
            currentState: memory.state,
            details: {
              evidence_id: inserted.evidence_id,
              evidence_hash: evidence.evidence_hash,
              admissible: evidence.admissible,
              deduplicated: !inserted.inserted,
            },
          },
        };
      },
    });
  }

  transitionMemory(input) {
    assertKnownKeys(input, TRANSITION_KEYS, 'transitionMemory');
    assertNoRawCapture(input, '$.transitionMemory');
    const scope = normalizeScope(input.scope);
    const requestId = requireRequestId(input.request_id);
    const actor = normalizeActor(input.actor);
    const memoryId = normalizeMemoryId(input.memory_id);
    const toState = assertState(input.to_state);
    const reason = redactString(requireString(input.reason, 'reason', { max: 1024 }));
    const requestedEvidence = input.evidence_ids ?? [];
    if (
      !Array.isArray(requestedEvidence) ||
      requestedEvidence.length > MAX_EVIDENCE_PER_MEMORY
    ) {
      fail(
        'INVALID_EVIDENCE_ID',
        `evidence_ids must be an array with at most ${MAX_EVIDENCE_PER_MEMORY} entries.`,
      );
    }

    return this.#mutate({
      scope,
      requestId,
      actor,
      operation: 'memory.state_changed',
      requestPayload: {
        actor,
        memory_id: memoryId,
        to_state: toState,
        reason,
        evidence_ids: requestedEvidence,
      },
      execute: (now) => {
        const memory = this.store.getMemory(scope.scope_key, memoryId);
        if (!memory) {
          fail('MEMORY_NOT_FOUND', `Memory ${memoryId} was not found in this scope.`);
        }
        assertTransition(memory.state, toState);

        let evidenceIds = [];
        if (toState === 'verified_done') {
          evidenceIds = assertAdmissibleEvidence(memory.evidence, requestedEvidence);
        } else if (requestedEvidence.length > 0) {
          const attached = new Set(memory.evidence.map((item) => item.evidence_id));
          evidenceIds = [...new Set(requestedEvidence)];
          if (
            evidenceIds.some(
              (id) => typeof id !== 'string' || !attached.has(id),
            )
          ) {
            fail('EVIDENCE_NOT_ATTACHED', 'Every selected evidence_id must belong to the memory.');
          }
        }

        const verifiedAt = toState === 'verified_done' ? now : null;
        this.store.updateMemoryState(
          scope.scope_key,
          memoryId,
          toState,
          now,
          verifiedAt,
        );
        return {
          result: {
            memory_id: memoryId,
            previous_state: memory.state,
            state: toState,
            reason_hash: hashCanonical(reason),
            evidence_ids: evidenceIds,
            verified_at: verifiedAt,
          },
          event: {
            memoryId,
            previousState: memory.state,
            currentState: toState,
            details: {
              reason_hash: hashCanonical(reason),
              evidence_ids: evidenceIds,
              verified_at: verifiedAt,
            },
          },
        };
      },
    });
  }

  forgetMemory(input) {
    assertKnownKeys(input, FORGET_KEYS, 'forgetMemory');
    assertNoRawCapture(input, '$.forgetMemory');
    const scope = normalizeScope(input.scope);
    const requestId = requireRequestId(input.request_id);
    const actor = normalizeActor(input.actor);
    const memoryId = normalizeMemoryId(input.memory_id);
    if (
      input.defer_maintenance !== undefined &&
      typeof input.defer_maintenance !== 'boolean'
    ) {
      fail('INVALID_INPUT', 'defer_maintenance must be a boolean when provided.');
    }
    const deferMaintenance = input.defer_maintenance === true;

    const result = this.#mutate({
      scope,
      requestId,
      actor,
      operation: 'memory.forgotten',
      requestPayload: {
        actor,
        memory_id: memoryId,
        defer_maintenance: deferMaintenance,
      },
      execute: () => {
        const memory = this.store.getMemory(scope.scope_key, memoryId);
        if (!memory) {
          fail('MEMORY_NOT_FOUND', `Memory ${memoryId} was not found in this scope.`);
        }
        const tombstoneId = `del_${randomBytes(16).toString('hex')}`;
        this.#tombstoneMemoryHistory(scope, memoryId, tombstoneId);
        if (!this.store.deleteMemory(scope.scope_key, memoryId)) {
          fail('FORGET_FAILED', `Memory ${memoryId} could not be physically deleted.`);
        }
        return {
          result: {
            content_deleted: true,
            tombstone_id: tombstoneId,
            deleted_evidence_count: memory.evidence.length,
          },
          event: {
            memoryId: null,
            previousState: null,
            currentState: null,
            details: {
              content_forgotten: true,
              tombstone_id: tombstoneId,
              deleted_evidence_count: memory.evidence.length,
            },
          },
        };
      },
    });
    const publicResult = {
      ...result,
      memory_id: memoryId,
    };
    if (deferMaintenance) {
      return {
        ...publicResult,
        forgotten: false,
        cleanup_pending: true,
        cleanup_error: 'MAINTENANCE_DEFERRED',
        checkpoint: null,
      };
    }
    try {
      const maintenance = this.store.vacuum();
      return {
        ...publicResult,
        forgotten: true,
        cleanup_pending: false,
        checkpoint: maintenance.checkpoint,
        maintenance,
      };
    } catch (error) {
      if (error && error.code === 'CHECKPOINT_BUSY') {
        return {
          ...publicResult,
          forgotten: false,
          cleanup_pending: true,
          cleanup_error: error.code,
          checkpoint: error.details?.checkpoint ?? null,
        };
      }
      throw error;
    }
  }

  getMemory(input) {
    assertKnownKeys(input, READ_KEYS, 'getMemory');
    const scope = normalizeScope(input.scope);
    const memoryId = normalizeMemoryId(input.memory_id);
    return publicMemory(scope, this.store.getMemory(scope.scope_key, memoryId));
  }

  getEvidence(input) {
    assertKnownKeys(input, EVIDENCE_READ_KEYS, 'getEvidence');
    const scope = normalizeScope(input.scope);
    const memoryId =
      input.memory_id === undefined ? null : normalizeMemoryId(input.memory_id);
    const evidenceId =
      input.evidence_id === undefined ? null : normalizeEvidenceId(input.evidence_id);
    if (!memoryId && !evidenceId) {
      fail('INVALID_INPUT', 'getEvidence requires memory_id or evidence_id.');
    }
    if (evidenceId) {
      const evidence = this.store.getEvidence(scope.scope_key, evidenceId);
      if (!evidence) {
        return null;
      }
      if (memoryId) {
        const attached = this.store
          .listEvidence(scope.scope_key, memoryId)
          .some((item) => item.evidence_id === evidenceId);
        return attached ? evidence : null;
      }
      return evidence;
    }
    return this.store.listEvidence(scope.scope_key, memoryId);
  }

  searchMemories(input) {
    assertKnownKeys(input, SEARCH_KEYS, 'searchMemories');
    const scope = normalizeScope(input.scope);
    const query = optionalString(input.query, 'query', { max: 512 }) ?? '';
    const states = normalizeStates(input.states, DEFAULT_RECALL_STATES);
    const limit = normalizeLimit(input.limit, 50, 100);
    if (
      input.exclude_telemetry !== undefined &&
      typeof input.exclude_telemetry !== 'boolean'
    ) {
      fail('INVALID_INPUT', 'exclude_telemetry must be a boolean when provided.');
    }
    const excludeTelemetry = input.exclude_telemetry === true;
    const observedFrom = input.observed_from === undefined
      ? null
      : requireIsoDate(input.observed_from, 'observed_from');
    const observedTo = input.observed_to === undefined
      ? null
      : requireIsoDate(input.observed_to, 'observed_to');
    if (
      observedFrom !== null &&
      observedTo !== null &&
      Date.parse(observedFrom) > Date.parse(observedTo)
    ) {
      fail('INVALID_INPUT', 'observed_from must not be later than observed_to.');
    }
    return this.store
      .searchMemories(scope.scope_key, {
        query,
        states,
        limit,
        excludeTelemetry,
        observedFrom,
        observedTo,
      })
      .map((memory) => publicMemory(scope, memory, { evidenceMode: 'references' }));
  }

  listEvents(input) {
    assertKnownKeys(input, EVENT_LIST_KEYS, 'listEvents');
    const scope = normalizeScope(input.scope);
    const memoryId =
      input.memory_id === undefined ? null : normalizeMemoryId(input.memory_id);
    const after =
      input.after === undefined ? null : requireIsoDate(input.after, 'after');
    const cursorRowid =
      input.cursor === undefined ? null : decodeEventCursor(input.cursor);
    const limit = normalizeLimit(input.limit, 50, 200);
    return this.store.listEvents(scope.scope_key, {
      memoryId,
      after,
      cursorRowid,
      limit,
    });
  }

  getReceipt(input) {
    assertKnownKeys(input, RECEIPT_KEYS, 'getReceipt');
    const scope = normalizeScope(input.scope);
    const requestId = requireRequestId(input.request_id);
    const receipt = this.store.getReceipt(scope.scope_key, requestId);
    if (!receipt) {
      return null;
    }
    return {
      ...receipt,
      scope: publicScope(scope),
    };
  }

  buildBriefing(input) {
    assertKnownKeys(input, BRIEFING_KEYS, 'buildBriefing');
    const scope = normalizeScope(input.scope);
    const states = normalizeStates(input.states, DEFAULT_RECALL_STATES);
    const limit = normalizeLimit(input.limit, 20, 20);
    const counts = this.store.stateCounts(scope.scope_key);
    const memories = this.store
      .briefingMemories(scope.scope_key, states, limit)
      .filter((memory) => memory.evidence.length > 0)
      .map((memory) => publicMemory(scope, memory, { evidenceMode: 'references' }));
    const generatedAt = this.#now();
    const fingerprint = {
      scope_key: scope.scope_key,
      counts,
      memories: memories.map((memory) => ({
        id: memory.id,
        state: memory.state,
        updated_at: memory.updated_at,
        evidence_hashes: memory.evidence.map((item) => item.evidence_hash),
      })),
    };
    return {
      schema: BRIEFING_SCHEMA,
      briefing_id: deterministicId('brief', fingerprint, 32),
      scope: publicScope(scope),
      generated_at: generatedAt,
      states,
      counts,
      candidate_done_review_required: counts.candidate_done > 0,
      memories,
    };
  }

  checkpoint(mode = 'PASSIVE') {
    return this.store.checkpoint(mode);
  }

  vacuum() {
    return this.store.vacuum();
  }

  diagnostics() {
    return this.store.diagnostics();
  }

  close() {
    this.store.close();
  }
}

function openLedger(options) {
  return new MemoryLedger(options);
}

module.exports = {
  BRIEFING_SCHEMA,
  DEFAULT_RECALL_STATES,
  EVENT_SCHEMA,
  LedgerError,
  MAX_EVIDENCE_PER_MEMORY,
  MAX_RECALL_EVIDENCE,
  MEMORY_STATES,
  MEMORY_TYPES,
  MemoryLedger,
  SENSITIVITY_LEVELS,
  openLedger,
};
