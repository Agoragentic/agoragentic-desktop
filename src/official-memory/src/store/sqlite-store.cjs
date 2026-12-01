'use strict';

const { DatabaseSync } = require('node:sqlite');
const { parseJson, stableStringify } = require('../lib/canonical.cjs');
const { fail } = require('../lib/errors.cjs');
const {
  hardenSqliteArtifacts,
  prepareOwnerOnlyFile,
} = require('../lib/private-paths.cjs');
const { MAX_EVIDENCE_PER_MEMORY } = require('../core/evidence.cjs');
const { MEMORY_STATES } = require('../core/states.cjs');

const CURRENT_SCHEMA_VERSION = 1;
const STATE_SQL = MEMORY_STATES.map((state) => `'${state}'`).join(', ');

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS ledger_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS scopes (
    scope_key TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    repo_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(project_id, repo_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS memories (
    memory_id TEXT PRIMARY KEY,
    scope_key TEXT NOT NULL REFERENCES scopes(scope_key) ON DELETE CASCADE,
    session_id TEXT,
    type TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN (${STATE_SQL})),
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    next_action TEXT,
    confidence REAL NOT NULL CHECK (confidence >= 0.0 AND confidence <= 1.0),
    salience REAL NOT NULL CHECK (salience >= 0.0 AND salience <= 1.0),
    sensitivity TEXT NOT NULL CHECK (
      sensitivity IN ('public', 'internal', 'team', 'private', 'restricted')
    ),
    observed_at TEXT NOT NULL,
    supersedes_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    dedupe_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    verified_at TEXT,
    UNIQUE(scope_key, dedupe_hash)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_memories_scope_state_updated
    ON memories(scope_key, state, updated_at DESC);

  CREATE INDEX IF NOT EXISTS idx_memories_scope_observed
    ON memories(scope_key, observed_at DESC);

  CREATE TABLE IF NOT EXISTS memory_supersessions (
    scope_key TEXT NOT NULL REFERENCES scopes(scope_key) ON DELETE CASCADE,
    predecessor_id TEXT NOT NULL REFERENCES memories(memory_id) ON DELETE CASCADE,
    successor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(scope_key, predecessor_id, successor_id),
    CHECK (predecessor_id <> successor_id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_supersessions_predecessor
    ON memory_supersessions(scope_key, predecessor_id);

  CREATE TABLE IF NOT EXISTS evidence (
    evidence_id TEXT PRIMARY KEY,
    memory_id TEXT NOT NULL REFERENCES memories(memory_id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL REFERENCES scopes(scope_key) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    outcome TEXT NOT NULL,
    source TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    digest TEXT,
    summary TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    admissible INTEGER NOT NULL CHECK (admissible IN (0, 1)),
    evidence_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(memory_id, evidence_hash)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_evidence_memory_observed
    ON evidence(memory_id, observed_at DESC);

  CREATE TABLE IF NOT EXISTS ledger_events (
    event_id TEXT PRIMARY KEY,
    schema_name TEXT NOT NULL,
    scope_key TEXT NOT NULL REFERENCES scopes(scope_key) ON DELETE CASCADE,
    memory_id TEXT,
    operation TEXT NOT NULL,
    request_id TEXT NOT NULL,
    actor TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    previous_state TEXT,
    current_state TEXT,
    details_json TEXT NOT NULL,
    event_hash TEXT NOT NULL,
    UNIQUE(scope_key, request_id, operation)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_events_scope_occurred
    ON ledger_events(scope_key, occurred_at DESC, event_id DESC);

  CREATE TABLE IF NOT EXISTS mutation_receipts (
    receipt_id TEXT PRIMARY KEY,
    scope_key TEXT NOT NULL REFERENCES scopes(scope_key) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    result_json TEXT NOT NULL,
    event_id TEXT NOT NULL REFERENCES ledger_events(event_id),
    created_at TEXT NOT NULL,
    UNIQUE(scope_key, request_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS repositories (
    scope_key TEXT PRIMARY KEY REFERENCES scopes(scope_key) ON DELETE CASCADE,
    repo_path TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    registered_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_repositories_project
    ON scopes(project_id, repo_id);

  CREATE TABLE IF NOT EXISTS source_cursors (
    scope_key TEXT NOT NULL REFERENCES scopes(scope_key) ON DELETE CASCADE,
    source TEXT NOT NULL,
    cursor_value TEXT NOT NULL,
    cursor_hash TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(scope_key, source)
  ) STRICT;

  CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
    memory_id UNINDEXED,
    scope_key UNINDEXED,
    type,
    title,
    summary,
    next_action,
    tokenize = 'unicode61 remove_diacritics 2'
  );

  CREATE TRIGGER IF NOT EXISTS memories_fts_insert
  AFTER INSERT ON memories BEGIN
    INSERT INTO memory_fts(memory_id, scope_key, type, title, summary, next_action)
    VALUES (
      new.memory_id,
      new.scope_key,
      new.type,
      new.title,
      new.summary,
      coalesce(new.next_action, '')
    );
  END;

  CREATE TRIGGER IF NOT EXISTS memories_fts_update
  AFTER UPDATE OF type, title, summary, next_action ON memories BEGIN
    DELETE FROM memory_fts WHERE memory_id = old.memory_id;
    INSERT INTO memory_fts(memory_id, scope_key, type, title, summary, next_action)
    VALUES (
      new.memory_id,
      new.scope_key,
      new.type,
      new.title,
      new.summary,
      coalesce(new.next_action, '')
    );
  END;

  CREATE TRIGGER IF NOT EXISTS memories_fts_delete
  AFTER DELETE ON memories BEGIN
    DELETE FROM memory_fts WHERE memory_id = old.memory_id;
  END;
`;

function prepareDatabasePath(databasePath) {
  if (databasePath === ':memory:') return databasePath;
  if (databasePath.startsWith('file:')) {
    fail(
      'UNSAFE_DATABASE_PATH',
      'SQLite URI database paths are not supported by the private local ledger.',
    );
  }
  return prepareOwnerOnlyFile(databasePath, 'SQLite ledger file');
}

function decodeEvidence(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.evidence_id,
    evidence_id: row.evidence_id,
    memory_id: row.memory_id,
    scope_key: row.scope_key,
    kind: row.kind,
    outcome: row.outcome,
    source: row.source,
    observed_at: row.observed_at,
    digest: row.digest,
    summary: row.summary,
    metadata: parseJson(row.metadata_json, {}),
    admissible: Boolean(row.admissible),
    evidence_hash: row.evidence_hash,
    created_at: row.created_at,
  };
}

function decodeMemory(row, evidence = undefined) {
  if (!row) {
    return null;
  }
  const memory = {
    memory_id: row.memory_id,
    scope_key: row.scope_key,
    session_id: row.session_id,
    type: row.type,
    state: row.state,
    title: row.title,
    summary: row.summary,
    next_action: row.next_action,
    confidence: Number(row.confidence),
    salience: Number(row.salience),
    sensitivity: row.sensitivity,
    observed_at: row.observed_at,
    supersedes: parseJson(row.supersedes_json, []),
    metadata: parseJson(row.metadata_json, {}),
    dedupe_hash: row.dedupe_hash,
    created_at: row.created_at,
    updated_at: row.updated_at,
    verified_at: row.verified_at,
  };
  if (evidence !== undefined) {
    memory.evidence = evidence;
  }
  return memory;
}

function decodeEvent(row) {
  if (!row) {
    return null;
  }
  const event = {
    schema: row.schema_name,
    event_id: row.event_id,
    scope: {
      project_id: row.project_id,
      repo_id: row.repo_id,
      scope_key: row.scope_key,
    },
    memory_id: row.memory_id,
    operation: row.operation,
    request_id: row.request_id,
    actor: row.actor,
    occurred_at: row.occurred_at,
    previous_state: row.previous_state,
    current_state: row.current_state,
    details: parseJson(row.details_json, {}),
    event_hash: row.event_hash,
  };
  if (row.event_rowid !== undefined) {
    event.continuation_cursor = Buffer.from(
      JSON.stringify({ v: 1, rowid: String(row.event_rowid) }),
      'utf8',
    ).toString('base64url');
  }
  return event;
}

function decodeReceipt(row) {
  if (!row) {
    return null;
  }
  return {
    receipt_id: row.receipt_id,
    scope_key: row.scope_key,
    request_id: row.request_id,
    operation: row.operation,
    request_hash: row.request_hash,
    result: parseJson(row.result_json, {}),
    event_id: row.event_id,
    created_at: row.created_at,
  };
}

function decodeRepository(row) {
  if (!row) {
    return null;
  }
  return {
    scope: {
      project_id: row.project_id,
      repo_id: row.repo_id,
      scope_key: row.scope_key,
    },
    repo_path: row.repo_path,
    metadata: parseJson(row.metadata_json, {}),
    registered_at: row.registered_at,
    updated_at: row.updated_at,
  };
}

function decodeCursor(row) {
  if (!row) {
    return null;
  }
  return {
    scope: {
      project_id: row.project_id,
      repo_id: row.repo_id,
      scope_key: row.scope_key,
    },
    source: row.source,
    cursor: row.cursor_value,
    cursor_hash: row.cursor_hash,
    observed_at: row.observed_at,
    updated_at: row.updated_at,
  };
}

function ftsQuery(value) {
  const tokens = String(value)
    .normalize('NFC')
    .match(/[\p{L}\p{N}_-]+/gu);
  if (!tokens || tokens.length === 0) {
    return null;
  }
  return tokens
    .slice(0, 24)
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(' AND ');
}

class SQLiteStore {
  constructor({ databasePath, databaseFactory = (target) => new DatabaseSync(target) }) {
    if (typeof databasePath !== 'string' || databasePath.length === 0) {
      fail('INVALID_DATABASE_PATH', 'databasePath must be a non-empty string.');
    }
    if (typeof databaseFactory !== 'function') {
      fail('INVALID_DATABASE_FACTORY', 'databaseFactory must be a function.');
    }
    this.databasePath = prepareDatabasePath(databasePath);
    this.db = databaseFactory(this.databasePath);
    this.closed = false;
    this.inTransaction = false;
    try {
      this.#configure();
      this.#migrate();
      this.#hardenFiles();
    } catch (error) {
      try {
        this.db.close();
      } catch {
        // Preserve the configuration or migration error.
      }
      this.closed = true;
      throw error;
    }
  }

  #hardenFiles() {
    if (this.databasePath !== ':memory:') {
      hardenSqliteArtifacts(this.databasePath);
    }
  }

  #configure() {
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA secure_delete = ON;');
    if (this.databasePath !== ':memory:') {
      const journal = this.db.prepare('PRAGMA journal_mode = WAL;').get();
      if (!journal || String(journal.journal_mode).toLowerCase() !== 'wal') {
        fail('WAL_UNAVAILABLE', 'SQLite WAL mode is required for a file-backed ledger.');
      }
    }
    const foreignKeys = this.db.prepare('PRAGMA foreign_keys;').get();
    if (!foreignKeys || Number(foreignKeys.foreign_keys) !== 1) {
      fail('SQLITE_CONFIGURATION_FAILED', 'SQLite foreign key enforcement is unavailable.');
    }
  }

  #migrate() {
    const versionRow = this.db.prepare('PRAGMA user_version;').get();
    const version = Number(versionRow.user_version);
    if (version > CURRENT_SCHEMA_VERSION) {
      fail(
        'SCHEMA_TOO_NEW',
        `Ledger schema ${version} is newer than supported version ${CURRENT_SCHEMA_VERSION}.`,
      );
    }

    this.transaction(() => {
      this.db.exec(SCHEMA_SQL);
      this.db
        .prepare(
          `INSERT INTO ledger_meta(key, value) VALUES ('schema_version', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(String(CURRENT_SCHEMA_VERSION));
      this.db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
      this.db.exec(`
        INSERT INTO memory_fts(memory_id, scope_key, type, title, summary, next_action)
        SELECT
          m.memory_id,
          m.scope_key,
          m.type,
          m.title,
          m.summary,
          coalesce(m.next_action, '')
        FROM memories AS m
        WHERE NOT EXISTS (
          SELECT 1 FROM memory_fts AS f WHERE f.memory_id = m.memory_id
        );
      `);
    });
  }

  transaction(callback) {
    if (this.inTransaction) {
      return callback();
    }
    this.db.exec('BEGIN IMMEDIATE;');
    this.inTransaction = true;
    try {
      const result = callback();
      this.db.exec('COMMIT;');
      this.#hardenFiles();
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Preserve the original mutation failure.
      }
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  ensureScope(scope, createdAt) {
    this.db
      .prepare(
        `INSERT INTO scopes(scope_key, project_id, repo_id, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(scope_key) DO NOTHING`,
      )
      .run(scope.scope_key, scope.project_id, scope.repo_id, createdAt);

    const row = this.db
      .prepare('SELECT scope_key, project_id, repo_id FROM scopes WHERE scope_key = ?')
      .get(scope.scope_key);
    if (!row || row.project_id !== scope.project_id || row.repo_id !== scope.repo_id) {
      fail('SCOPE_COLLISION', 'Composite scope identity does not match its stored scope.');
    }
  }

  findMemoryByDedupe(scopeKey, dedupeHash) {
    const row = this.db
      .prepare('SELECT * FROM memories WHERE scope_key = ? AND dedupe_hash = ?')
      .get(scopeKey, dedupeHash);
    return decodeMemory(row);
  }

  insertMemory(memory) {
    const collision = this.db
      .prepare(
        'SELECT scope_key, dedupe_hash FROM memories WHERE memory_id = ?',
      )
      .get(memory.memory_id);
    if (collision) {
      fail('MEMORY_ID_COLLISION', 'A memory ID is already bound to another identity.', {
        memory_id: memory.memory_id,
      });
    }
    this.db
      .prepare(
        `INSERT INTO memories(
          memory_id, scope_key, session_id, type, state, title, summary, next_action,
          confidence, salience, sensitivity, observed_at, supersedes_json, metadata_json,
          dedupe_hash, created_at, updated_at, verified_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        memory.memory_id,
        memory.scope_key,
        memory.session_id,
        memory.type,
        memory.state,
        memory.title,
        memory.summary,
        memory.next_action,
        memory.confidence,
        memory.salience,
        memory.sensitivity,
        memory.observed_at,
        stableStringify(memory.supersedes),
        stableStringify(memory.metadata),
        memory.dedupe_hash,
        memory.created_at,
        memory.updated_at,
        memory.verified_at,
      );
  }

  insertSupersession(scopeKey, predecessorId, successorId, createdAt) {
    this.db
      .prepare(
        `INSERT INTO memory_supersessions(
          scope_key, predecessor_id, successor_id, created_at
        ) VALUES (?, ?, ?, ?)
        ON CONFLICT(scope_key, predecessor_id, successor_id) DO NOTHING`,
      )
      .run(scopeKey, predecessorId, successorId, createdAt);
  }

  getMemory(scopeKey, memoryId) {
    const row = this.db
      .prepare('SELECT * FROM memories WHERE scope_key = ? AND memory_id = ?')
      .get(scopeKey, memoryId);
    if (!row) {
      return null;
    }
    return decodeMemory(row, this.listEvidence(scopeKey, memoryId));
  }

  updateMemoryState(scopeKey, memoryId, state, updatedAt, verifiedAt) {
    const result = this.db
      .prepare(
        `UPDATE memories
         SET state = ?, updated_at = ?, verified_at = ?
         WHERE scope_key = ? AND memory_id = ?`,
      )
      .run(state, updatedAt, verifiedAt, scopeKey, memoryId);
    if (Number(result.changes) !== 1) {
      fail('MEMORY_NOT_FOUND', `Memory ${memoryId} was not found in this scope.`);
    }
  }

  insertEvidence(evidence) {
    const idCollision = this.db
      .prepare(
        `SELECT memory_id, scope_key, evidence_hash
         FROM evidence WHERE evidence_id = ?`,
      )
      .get(evidence.evidence_id);
    if (idCollision) {
      if (
        idCollision.memory_id === evidence.memory_id &&
        idCollision.scope_key === evidence.scope_key &&
        idCollision.evidence_hash === evidence.evidence_hash
      ) {
        return {
          evidence_id: evidence.evidence_id,
          inserted: false,
        };
      }
      fail('EVIDENCE_ID_COLLISION', 'An evidence ID is already bound to another identity.', {
        evidence_id: evidence.evidence_id,
      });
    }

    const duplicate = this.db
      .prepare(
        `SELECT evidence_id FROM evidence
         WHERE memory_id = ? AND evidence_hash = ?`,
      )
      .get(evidence.memory_id, evidence.evidence_hash);
    if (duplicate) {
      return {
        evidence_id: duplicate.evidence_id,
        inserted: false,
      };
    }

    const count = this.db
      .prepare('SELECT COUNT(*) AS count FROM evidence WHERE memory_id = ?')
      .get(evidence.memory_id);
    if (Number(count.count) >= MAX_EVIDENCE_PER_MEMORY) {
      fail(
        'EVIDENCE_LIMIT_REACHED',
        `A memory may have at most ${MAX_EVIDENCE_PER_MEMORY} evidence records.`,
      );
    }

    this.db
      .prepare(
        `INSERT INTO evidence(
          evidence_id, memory_id, scope_key, kind, outcome, source, observed_at,
          digest, summary, metadata_json, admissible, evidence_hash, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        evidence.evidence_id,
        evidence.memory_id,
        evidence.scope_key,
        evidence.kind,
        evidence.outcome,
        evidence.source,
        evidence.observed_at,
        evidence.digest,
        evidence.summary,
        stableStringify(evidence.metadata),
        evidence.admissible ? 1 : 0,
        evidence.evidence_hash,
        evidence.created_at,
      );
    return {
      evidence_id: evidence.evidence_id,
      inserted: true,
    };
  }

  listEvidence(scopeKey, memoryId) {
    return this.db
      .prepare(
        `SELECT * FROM evidence
         WHERE scope_key = ? AND memory_id = ?
         ORDER BY observed_at DESC, evidence_id ASC`,
      )
      .all(scopeKey, memoryId)
      .map(decodeEvidence);
  }

  getEvidence(scopeKey, evidenceId) {
    const row = this.db
      .prepare('SELECT * FROM evidence WHERE scope_key = ? AND evidence_id = ?')
      .get(scopeKey, evidenceId);
    return decodeEvidence(row);
  }

  listMemoryEvents(scopeKey, memoryId) {
    return this.db
      .prepare(
        `SELECT e.*, s.project_id, s.repo_id
         FROM ledger_events AS e
         JOIN scopes AS s ON s.scope_key = e.scope_key
         WHERE e.scope_key = ? AND e.memory_id = ?
         ORDER BY e.occurred_at ASC, e.event_id ASC`,
      )
      .all(scopeKey, memoryId)
      .map(decodeEvent);
  }

  getReceiptByEvent(scopeKey, eventId) {
    const row = this.db
      .prepare(
        'SELECT * FROM mutation_receipts WHERE scope_key = ? AND event_id = ?',
      )
      .get(scopeKey, eventId);
    return decodeReceipt(row);
  }

  scrubMemoryHistory(scopeKey, memoryId, tombstones) {
    for (const tombstone of tombstones) {
      const eventResult = this.db
        .prepare(
          `UPDATE ledger_events
           SET memory_id = NULL,
               actor = ?,
               previous_state = NULL,
               current_state = NULL,
               details_json = ?,
               event_hash = ?
           WHERE scope_key = ? AND event_id = ? AND memory_id = ?`,
        )
        .run(
          tombstone.actor,
          stableStringify(tombstone.details),
          tombstone.event_hash,
          scopeKey,
          tombstone.event_id,
          memoryId,
        );
      if (Number(eventResult.changes) !== 1) {
        fail('FORGET_HISTORY_FAILED', 'A claim-linked event could not be tombstoned.');
      }
      if (tombstone.receipt) {
        const receiptResult = this.db
          .prepare(
            `UPDATE mutation_receipts
             SET request_hash = ?, result_json = ?
             WHERE scope_key = ? AND event_id = ?`,
          )
          .run(
            tombstone.receipt.request_hash,
            stableStringify(tombstone.receipt.result),
            scopeKey,
            tombstone.event_id,
          );
        if (Number(receiptResult.changes) !== 1) {
          fail('FORGET_HISTORY_FAILED', 'A claim-linked receipt could not be tombstoned.');
        }
      }
    }
  }

  deleteMemory(scopeKey, memoryId) {
    const result = this.db
      .prepare('DELETE FROM memories WHERE scope_key = ? AND memory_id = ?')
      .run(scopeKey, memoryId);
    this.db.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(memoryId);
    const ftsRow = this.db
      .prepare('SELECT COUNT(*) AS count FROM memory_fts WHERE memory_id = ?')
      .get(memoryId);
    if (Number(ftsRow.count) !== 0) {
      fail('FTS_DELETE_FAILED', 'FTS entries remained after physical forget.');
    }
    return Number(result.changes) === 1;
  }

  insertEvent(event) {
    this.db
      .prepare(
        `INSERT INTO ledger_events(
          event_id, schema_name, scope_key, memory_id, operation, request_id,
          actor, occurred_at, previous_state, current_state, details_json, event_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.event_id,
        event.schema,
        event.scope_key,
        event.memory_id,
        event.operation,
        event.request_id,
        event.actor,
        event.occurred_at,
        event.previous_state,
        event.current_state,
        stableStringify(event.details),
        event.event_hash,
      );
  }

  insertReceipt(receipt) {
    this.db
      .prepare(
        `INSERT INTO mutation_receipts(
          receipt_id, scope_key, request_id, operation, request_hash,
          result_json, event_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        receipt.receipt_id,
        receipt.scope_key,
        receipt.request_id,
        receipt.operation,
        receipt.request_hash,
        stableStringify(receipt.result),
        receipt.event_id,
        receipt.created_at,
      );
  }

  getReceipt(scopeKey, requestId) {
    const row = this.db
      .prepare(
        'SELECT * FROM mutation_receipts WHERE scope_key = ? AND request_id = ?',
      )
      .get(scopeKey, requestId);
    return decodeReceipt(row);
  }

  upsertRepository(repository) {
    const existing = this.db
      .prepare('SELECT registered_at FROM repositories WHERE scope_key = ?')
      .get(repository.scope_key);
    this.db
      .prepare(
        `INSERT INTO repositories(
          scope_key, repo_path, metadata_json, registered_at, updated_at
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(scope_key) DO UPDATE SET
          repo_path = excluded.repo_path,
          metadata_json = excluded.metadata_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        repository.scope_key,
        repository.repo_path,
        stableStringify(repository.metadata),
        repository.registered_at,
        repository.updated_at,
      );
    return {
      inserted: !existing,
      registered_at: existing ? existing.registered_at : repository.registered_at,
    };
  }

  listRepositories(projectId) {
    return this.db
      .prepare(
        `SELECT r.*, s.project_id, s.repo_id
         FROM repositories AS r
         JOIN scopes AS s ON s.scope_key = r.scope_key
         WHERE s.project_id = ?
         ORDER BY s.repo_id ASC`,
      )
      .all(projectId)
      .map(decodeRepository);
  }

  listAllRepositories() {
    return this.db
      .prepare(
        `SELECT r.*, s.project_id, s.repo_id
         FROM repositories AS r
         JOIN scopes AS s ON s.scope_key = r.scope_key
         ORDER BY s.project_id ASC, s.repo_id ASC`,
      )
      .all()
      .map(decodeRepository);
  }

  findMemoryScope(memoryId) {
    const row = this.db
      .prepare(
        `SELECT s.project_id, s.repo_id, s.scope_key
         FROM memories AS m
         JOIN scopes AS s ON s.scope_key = m.scope_key
         WHERE m.memory_id = ?`,
      )
      .get(memoryId);
    return row
      ? {
          project_id: row.project_id,
          repo_id: row.repo_id,
          scope_key: row.scope_key,
        }
      : null;
  }

  findEvidenceScope(evidenceId) {
    const row = this.db
      .prepare(
        `SELECT s.project_id, s.repo_id, s.scope_key, e.memory_id
         FROM evidence AS e
         JOIN scopes AS s ON s.scope_key = e.scope_key
         WHERE e.evidence_id = ?`,
      )
      .get(evidenceId);
    return row
      ? {
          project_id: row.project_id,
          repo_id: row.repo_id,
          scope_key: row.scope_key,
          memory_id: row.memory_id,
        }
      : null;
  }

  findLiveEcfClaims(scopeKey, {
    sourcePath,
    workId,
    sourceLine,
    maximum,
  }) {
    const filterSourceLine = workId === null || sourceLine !== null;
    const sourceLineClause = filterSourceLine
      ? "AND json_extract(m.metadata_json, '$.ecf_source.line') IS ?"
      : '';
    const params = [scopeKey, sourcePath, workId];
    if (filterSourceLine) params.push(sourceLine);
    params.push(maximum + 1);
    const rows = this.db
      .prepare(
        `SELECT m.* FROM memories AS m
         WHERE m.scope_key = ?
           AND json_extract(m.metadata_json, '$.ecf_source.kind') = 'ecf_core_worklog'
           AND json_extract(m.metadata_json, '$.ecf_source.path') = ?
           AND json_extract(m.metadata_json, '$.ecf_source.work_id') IS ?
           ${sourceLineClause}
           AND json_type(m.metadata_json, '$.ecf_import_id') = 'text'
           AND coalesce(json_extract(m.metadata_json, '$.ecf_source_boundary'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.ecf_role_removed'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.ecf_record_removed'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.reconciliation_bridge'), 0) <> 1
           AND NOT EXISTS (
             SELECT 1 FROM memory_supersessions AS ms
             WHERE ms.scope_key = m.scope_key
               AND ms.predecessor_id = m.memory_id
           )
         ORDER BY
           coalesce(json_extract(m.metadata_json, '$.ecf_claim_role'), '') ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_claim_role_index'), -1) ASC,
           m.observed_at DESC,
           m.memory_id ASC
         LIMIT ?`,
      )
      .all(...params);
    if (rows.length > maximum) {
      fail(
        'ECF_LIVE_CLAIM_LIMIT_REACHED',
        `A single ECF worklog record exceeded the ${maximum}-claim reconciliation bound.`,
      );
    }
    return rows.map((row) => decodeMemory(row, this.listEvidence(scopeKey, row.memory_id)));
  }

  listLiveEcfClaims(scopeKey, { maximum }) {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM memories AS m
         WHERE m.scope_key = ?
           AND json_extract(m.metadata_json, '$.ecf_source.kind') = 'ecf_core_worklog'
           AND json_type(m.metadata_json, '$.ecf_import_id') = 'text'
           AND coalesce(json_extract(m.metadata_json, '$.ecf_source_boundary'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.ecf_role_removed'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.ecf_record_removed'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.reconciliation_bridge'), 0) <> 1
           AND NOT EXISTS (
             SELECT 1 FROM memory_supersessions AS ms
             WHERE ms.scope_key = m.scope_key
               AND ms.predecessor_id = m.memory_id
           )
         ORDER BY
           json_extract(m.metadata_json, '$.ecf_source.path') ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_source.work_id'), '') ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_source.line'), -1) ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_claim_role'), '') ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_claim_role_index'), -1) ASC,
           m.memory_id ASC
         LIMIT ?`,
      )
      .all(scopeKey, maximum + 1);
    if (rows.length > maximum) {
      fail(
        'ECF_BATCH_LIVE_CLAIM_LIMIT_REACHED',
        `Live ECF claims exceeded the ${maximum}-claim batch reconciliation bound.`,
      );
    }
    return rows.map(decodeMemory);
  }

  listLiveEcfReconciliationState(scopeKey, { maximum }) {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM memories AS m
         WHERE m.scope_key = ?
           AND json_extract(m.metadata_json, '$.ecf_source.kind') = 'ecf_core_worklog'
           AND json_type(m.metadata_json, '$.ecf_import_id') = 'text'
           AND NOT EXISTS (
             SELECT 1 FROM memory_supersessions AS ms
             WHERE ms.scope_key = m.scope_key
               AND ms.predecessor_id = m.memory_id
           )
         ORDER BY
           json_extract(m.metadata_json, '$.ecf_source.path') ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_source_boundary'), 0) ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_source.work_id'), '') ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_source.line'), -1) ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_claim_role'), '') ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_claim_role_index'), -1) ASC,
           m.memory_id ASC
         LIMIT ?`,
      )
      .all(scopeKey, maximum + 1);
    if (rows.length > maximum) {
      fail(
        'ECF_RECONCILIATION_STATE_LIMIT_REACHED',
        `Live ECF reconciliation state exceeded the ${maximum}-row recovery bound.`,
      );
    }
    return rows.map(decodeMemory);
  }

  listLiveTerminalEcfClaims(scopeKey, { maximum }) {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM memories AS m
         WHERE m.scope_key = ?
           AND json_extract(m.metadata_json, '$.ecf_source.kind') = 'ecf_core_worklog'
           AND json_extract(m.metadata_json, '$.ecf_source.path') =
             '.ecf-core/worklog/finished.json'
           AND json_extract(m.metadata_json, '$.ecf_source.work_id') IS NOT NULL
           AND json_type(m.metadata_json, '$.ecf_import_id') = 'text'
           AND m.state IN ('candidate_done', 'verified_done')
           AND coalesce(json_extract(m.metadata_json, '$.ecf_source_boundary'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.ecf_role_removed'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.ecf_record_removed'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.reconciliation_bridge'), 0) <> 1
           AND NOT EXISTS (
             SELECT 1 FROM memory_supersessions AS ms
             WHERE ms.scope_key = m.scope_key
               AND ms.predecessor_id = m.memory_id
           )
         ORDER BY
           m.observed_at DESC,
           coalesce(json_extract(m.metadata_json, '$.ecf_claim_role'), '') ASC,
           coalesce(json_extract(m.metadata_json, '$.ecf_claim_role_index'), -1) ASC,
           m.memory_id ASC
         LIMIT ?`,
      )
      .all(scopeKey, maximum + 1);
    if (rows.length > maximum) {
      fail(
        'ECF_TERMINAL_LIVE_CLAIM_LIMIT_REACHED',
        `Live terminal ECF claims exceeded the ${maximum}-claim reconciliation bound.`,
      );
    }
    return rows.map((row) => decodeMemory(row, this.listEvidence(scopeKey, row.memory_id)));
  }

  findLiveTestClaims(scopeKey, { testCommandDigest, maximum }) {
    const rows = this.db
      .prepare(
         `SELECT m.* FROM memories AS m
         WHERE m.scope_key = ?
           AND json_extract(m.metadata_json, '$.test_command_digest') = ?
           AND m.state IN (
             'open',
             'in_progress',
             'blocked',
             'candidate_done',
             'verified_done'
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory_supersessions AS ms
             WHERE ms.scope_key = m.scope_key
               AND ms.predecessor_id = m.memory_id
           )
         ORDER BY m.observed_at DESC, m.memory_id ASC
         LIMIT ?`,
      )
      .all(scopeKey, testCommandDigest, maximum + 1);
    if (rows.length > maximum) {
      fail(
        'TEST_LIVE_CLAIM_LIMIT_REACHED',
        `Live claims for one test command exceeded the ${maximum}-claim reconciliation bound.`,
      );
    }
    return rows.map((row) => decodeMemory(row, this.listEvidence(scopeKey, row.memory_id)));
  }

  upsertCursor(cursor) {
    const expectedCursorHash = cursor.expected_cursor_hash ?? null;
    const existing = this.db
      .prepare(
        'SELECT cursor_hash FROM source_cursors WHERE scope_key = ? AND source = ?',
      )
      .get(cursor.scope_key, cursor.source);
    if (existing && expectedCursorHash !== existing.cursor_hash) {
      fail(
        'CURSOR_PRECONDITION_FAILED',
        'Source cursor changed since it was read; refusing a stale overwrite.',
        {
          source: cursor.source,
          current_cursor_hash: existing.cursor_hash,
        },
      );
    }
    if (!existing && expectedCursorHash !== null) {
      fail(
        'CURSOR_PRECONDITION_FAILED',
        'Source cursor does not exist, but a previous cursor hash was supplied.',
        {
          source: cursor.source,
          current_cursor_hash: null,
        },
      );
    }
    this.db
      .prepare(
        `INSERT INTO source_cursors(
          scope_key, source, cursor_value, cursor_hash, observed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope_key, source) DO UPDATE SET
          cursor_value = excluded.cursor_value,
          cursor_hash = excluded.cursor_hash,
          observed_at = excluded.observed_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        cursor.scope_key,
        cursor.source,
        cursor.cursor,
        cursor.cursor_hash,
        cursor.observed_at,
        cursor.updated_at,
      );
    return {
      inserted: !existing,
      unchanged: Boolean(existing && existing.cursor_hash === cursor.cursor_hash),
      previous_cursor_hash: existing ? existing.cursor_hash : null,
    };
  }

  getCursor(scopeKey, source) {
    const row = this.db
      .prepare(
        `SELECT c.*, s.project_id, s.repo_id
         FROM source_cursors AS c
         JOIN scopes AS s ON s.scope_key = c.scope_key
         WHERE c.scope_key = ? AND c.source = ?`,
      )
      .get(scopeKey, source);
    return decodeCursor(row);
  }

  searchMemories(scopeKey, {
    query,
    states,
    limit,
    excludeTelemetry = false,
    observedFrom = null,
    observedTo = null,
  }) {
    const match = ftsQuery(query);
    const placeholders = states.map(() => '?').join(', ');
    const telemetryClause = excludeTelemetry
      ? `AND coalesce(json_extract(m.metadata_json, '$.telemetry_only'), 0) <> 1
         AND coalesce(json_extract(m.metadata_json, '$.mcp_call'), 0) <> 1`
      : '';
    const observedClauses = [];
    const observedParams = [];
    if (observedFrom !== null) {
      observedClauses.push('AND m.observed_at >= ?');
      observedParams.push(observedFrom);
    }
    if (observedTo !== null) {
      observedClauses.push('AND m.observed_at <= ?');
      observedParams.push(observedTo);
    }
    const observedClause = observedClauses.join('\n             ');
    if (!match) {
      return this.db
        .prepare(
          `SELECT m.* FROM memories AS m
           WHERE m.scope_key = ? AND m.state IN (${placeholders})
             ${telemetryClause}
             ${observedClause}
             AND coalesce(json_extract(m.metadata_json, '$.ecf_source_boundary'), 0) <> 1
             AND NOT EXISTS (
               SELECT 1 FROM memory_supersessions AS ms
               WHERE ms.scope_key = m.scope_key
                 AND ms.predecessor_id = m.memory_id
             )
           ORDER BY salience DESC, observed_at DESC, memory_id ASC
           LIMIT ?`,
        )
        .all(scopeKey, ...states, ...observedParams, limit)
        .map((row) => decodeMemory(row, this.listEvidence(scopeKey, row.memory_id)));
    }

    return this.db
      .prepare(
        `SELECT m.*, bm25(memory_fts) AS search_rank
         FROM memory_fts
         JOIN memories AS m ON m.memory_id = memory_fts.memory_id
         WHERE memory_fts MATCH ?
           AND memory_fts.scope_key = ?
           AND m.scope_key = ?
           AND m.state IN (${placeholders})
           ${telemetryClause}
           ${observedClause}
           AND coalesce(json_extract(m.metadata_json, '$.ecf_source_boundary'), 0) <> 1
           AND NOT EXISTS (
             SELECT 1 FROM memory_supersessions AS ms
             WHERE ms.scope_key = m.scope_key
               AND ms.predecessor_id = m.memory_id
           )
         ORDER BY search_rank ASC, m.updated_at DESC, m.memory_id ASC
         LIMIT ?`,
      )
      .all(match, scopeKey, scopeKey, ...states, ...observedParams, limit)
      .map((row) => ({
        ...decodeMemory(row, this.listEvidence(scopeKey, row.memory_id)),
        search_rank: row.search_rank,
      }));
  }

  listEvents(scopeKey, { memoryId, after, cursorRowid, limit }) {
    const clauses = ['e.scope_key = ?'];
    const params = [scopeKey];
    if (memoryId) {
      clauses.push('e.memory_id = ?');
      params.push(memoryId);
    }
    if (after) {
      clauses.push('e.occurred_at > ?');
      params.push(after);
    }
    if (cursorRowid != null) {
      clauses.push('e.rowid < ?');
      params.push(cursorRowid);
    }
    params.push(limit);
    return this.db
      .prepare(
        `SELECT e.*, e.rowid AS event_rowid, s.project_id, s.repo_id
         FROM ledger_events AS e
         JOIN scopes AS s ON s.scope_key = e.scope_key
         WHERE ${clauses.join(' AND ')}
         ORDER BY e.occurred_at DESC, e.rowid DESC
         LIMIT ?`,
      )
      .all(...params)
      .map(decodeEvent);
  }

  stateCounts(scopeKey) {
    const counts = Object.fromEntries(MEMORY_STATES.map((state) => [state, 0]));
    for (const row of this.db
      .prepare(
        `SELECT m.state, COUNT(*) AS count
         FROM memories AS m
         WHERE m.scope_key = ?
           AND coalesce(json_extract(m.metadata_json, '$.telemetry_only'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.mcp_call'), 0) <> 1
           AND coalesce(json_extract(m.metadata_json, '$.ecf_source_boundary'), 0) <> 1
           AND NOT EXISTS (
             SELECT 1 FROM memory_supersessions AS ms
             WHERE ms.scope_key = m.scope_key
               AND ms.predecessor_id = m.memory_id
           )
         GROUP BY m.state`,
      )
      .all(scopeKey)) {
      counts[row.state] = Number(row.count);
    }
    return counts;
  }

  briefingMemories(scopeKey, states, limit) {
    const placeholders = states.map(() => '?').join(', ');
    return this.db
      .prepare(
        `WITH classified AS (
           SELECT
             memories.*,
             CASE
               WHEN type = 'goal' AND state IN ('open', 'in_progress', 'blocked')
                 THEN 'goal'
               WHEN type = 'intent' AND state IN ('open', 'in_progress', 'blocked')
                 THEN 'intent'
               WHEN state = 'verified_done'
                 THEN 'verified'
               WHEN type = 'blocker' OR state = 'blocked'
                 THEN 'blocker'
               WHEN type = 'open_loop'
                 THEN 'open_loop'
               WHEN next_action IS NOT NULL
                 AND state IN ('proposed', 'open', 'in_progress', 'blocked', 'candidate_done')
                 THEN 'next_action'
               ELSE 'other_' || state
             END AS briefing_role
           FROM memories
           WHERE scope_key = ? AND state IN (${placeholders})
             AND coalesce(json_extract(metadata_json, '$.telemetry_only'), 0) <> 1
             AND coalesce(json_extract(metadata_json, '$.mcp_call'), 0) <> 1
             AND coalesce(json_extract(metadata_json, '$.ecf_source_boundary'), 0) <> 1
             AND NOT EXISTS (
               SELECT 1 FROM memory_supersessions AS ms
               WHERE ms.scope_key = memories.scope_key
                 AND ms.predecessor_id = memories.memory_id
             )
         ),
         ranked AS (
           SELECT
             classified.*,
             ROW_NUMBER() OVER (
               PARTITION BY briefing_role
               ORDER BY
                 CASE
                   WHEN briefing_role IN ('goal', 'intent', 'verified')
                     THEN coalesce(verified_at, observed_at, updated_at)
                   ELSE NULL
                 END DESC,
                 CASE
                   WHEN briefing_role NOT IN ('goal', 'intent', 'verified')
                     THEN salience
                   ELSE NULL
                 END DESC,
                 observed_at DESC,
                 memory_id ASC
             ) AS role_rank
           FROM classified
         )
         SELECT * FROM ranked
         ORDER BY
           role_rank ASC,
           CASE briefing_role
             WHEN 'goal' THEN 0
             WHEN 'intent' THEN 1
             WHEN 'verified' THEN 2
             WHEN 'blocker' THEN 3
             WHEN 'open_loop' THEN 4
             WHEN 'next_action' THEN 5
             ELSE 6
           END,
           updated_at DESC,
           memory_id ASC
         LIMIT ?`,
      )
      .all(scopeKey, ...states, limit)
      .map((row) => decodeMemory(row, this.listEvidence(scopeKey, row.memory_id)));
  }

  checkpoint(mode = 'PASSIVE') {
    const normalized = String(mode).toUpperCase();
    if (!new Set(['PASSIVE', 'FULL', 'RESTART', 'TRUNCATE']).has(normalized)) {
      fail('INVALID_CHECKPOINT_MODE', `Unsupported WAL checkpoint mode: ${mode}.`);
    }
    if (this.inTransaction) {
      fail('MAINTENANCE_IN_TRANSACTION', 'WAL checkpoint cannot run inside a mutation.');
    }
    const row = this.db.prepare(`PRAGMA wal_checkpoint(${normalized});`).get();
    this.#hardenFiles();
    return {
      mode: normalized,
      busy: Number(row.busy ?? 0),
      log_frames: Number(row.log ?? 0),
      checkpointed_frames: Number(row.checkpointed ?? 0),
    };
  }

  vacuum() {
    if (this.inTransaction) {
      fail('MAINTENANCE_IN_TRANSACTION', 'VACUUM cannot run inside a mutation.');
    }
    this.db.prepare("INSERT INTO memory_fts(memory_fts) VALUES ('optimize')").run();
    const preCheckpoint = this.checkpoint('TRUNCATE');
    if (preCheckpoint.busy !== 0) {
      fail(
        'CHECKPOINT_BUSY',
        'VACUUM was not started because the WAL checkpoint is busy.',
        { checkpoint: preCheckpoint },
      );
    }
    this.db.exec('VACUUM;');
    this.#hardenFiles();
    const checkpoint = this.checkpoint('TRUNCATE');
    if (checkpoint.busy !== 0) {
      fail(
        'CHECKPOINT_BUSY',
        'VACUUM completed, but its final WAL checkpoint is still busy.',
        { checkpoint },
      );
    }
    return {
      vacuumed: true,
      pre_checkpoint: preCheckpoint,
      checkpoint,
    };
  }

  diagnostics() {
    const journal = this.db.prepare('PRAGMA journal_mode;').get();
    const foreignKeys = this.db.prepare('PRAGMA foreign_keys;').get();
    const busyTimeout = this.db.prepare('PRAGMA busy_timeout;').get();
    const secureDelete = this.db.prepare('PRAGMA secure_delete;').get();
    return {
      schema_version: Number(this.db.prepare('PRAGMA user_version;').get().user_version),
      journal_mode: String(journal.journal_mode).toLowerCase(),
      foreign_keys: Boolean(foreignKeys.foreign_keys),
      busy_timeout_ms: Number(busyTimeout.timeout),
      secure_delete: Boolean(secureDelete.secure_delete),
      fts5: Boolean(
        this.db
          .prepare(
            "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'memory_fts'",
          )
          .get(),
      ),
    };
  }

  close() {
    if (!this.closed) {
      this.db.close();
      this.#hardenFiles();
      this.closed = true;
    }
  }
}

module.exports = {
  CURRENT_SCHEMA_VERSION,
  SQLiteStore,
};
