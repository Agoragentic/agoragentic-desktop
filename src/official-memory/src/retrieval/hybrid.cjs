'use strict';

const { normalizeEvidence } = require('../core/evidence.cjs');
const { EVIDENCE_KEYS, MAX_EVIDENCE_PER_MEMORY } = require('../core/verification.cjs');
const { MEMORY_STATES, MEMORY_TYPES } = require('../core/ledger.cjs');
const { deterministicId, hashCanonical } = require('../lib/canonical.cjs');
const { fail } = require('../lib/errors.cjs');
const { normalizeScope } = require('../lib/identity.cjs');
const { assertNoRawCapture, redactDeep, redactString } = require('../lib/redaction.cjs');
const { requireString } = require('../lib/validation.cjs');

const WINDOW = 100;
const RRF_K = 60;
const AUTHORITY = 'index_only_verify_sources';
const STOP = new Set('a an and are can did do does for from get how i in is me my of on our please show the this to was we what when where which why with'.split(' '));

// Binary, sparse term vectors. Map whole phrases before removing stop words.
// Only reviewed local equivalences are used. Never ask a model to rewrite text.
const PHRASES = [
  [/\b(?:proof of (?:a |the |my )?purchase|purchase receipt|payment receipt|receipts)\b/gu, 'receipt'],
  [/\b(?:too many requests|rate limit(?:s|ed|ing)?|rate throttling|throttl(?:e|ing))\b/gu, 'ratelimit'],
  [/\b(?:sign in|log in|login|authenticate|authentication)\b/gu, 'login'],
  [/\b(?:pull requests?|prs?)\b/gu, 'pr'],
  [/\b(?:getting started|get started|onboard(?:ed|ing)?)\b/gu, 'onboarding'],
  [/\b(?:seller|vendor|merchant)s?\b/gu, 'seller'],
  [/\b(?:authorization|permissions?|access rights)\b/gu, 'permission'],
  [/\b(?:revoke|revoked|revoking|revocation)\b/gu, 'revocation'],
  [/\b(?:blocked|blockers?|impediments?|obstacles?)\b/gu, 'blocker'],
  [/\b(?:deploy(?:ed|ments?|ing)?|roll out|rollout)\b/gu, 'deployment'],
  [/\b(?:failure|failures|failed|failing|fails?)\b/gu, 'failed'],
  [/\b(?:validate|validation|tests?|testing)\b/gu, 'test'],
  [/\b(?:timeouts?|timed out|time out)\b/gu, 'timeout'],
  [/\b(?:traces?|audit trail)\b/gu, 'trace'],
];
function vector(text) {
  let words = text.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  for (const [pattern, term] of PHRASES) words = words.replace(pattern, term);
  return new Set(words.split(' ').filter(word => word && !STOP.has(word)));
}

// Protect whole numbers, versions, wire names, paths and ticket IDs. A match
// on the digits inside a different ID never counts as an exact anchor.
function identifiers(text) {
  const normalized = text.normalize('NFC').replace(/\bpull request\b/giu, 'pr');
  const units = normalized.match(/[\p{L}\p{N}]+(?:[._/:-][\p{L}\p{N}]+)*/gu) || [];
  const ids = new Set(units.filter(word => /[\p{N}._/:-]/u.test(word) || /[a-z][A-Z]/u.test(word))
    .map(word => word.toLowerCase()));
  for (const match of normalized.matchAll(/\b(pr|issue|ticket|http|mr|bug)\s+#?(\d+)\b/giu)) {
    ids.add(match[1].toLowerCase() + ' ' + match[2]);
  }
  return ids;
}
function queryPlan(value) {
  const text = requireString(value, 'query', { max: 512 });
  if (redactString(text) !== text) fail('SENSITIVE_QUERY', 'Remove sensitive material before searching.');
  const terms = vector(text);
  if (!terms.size) fail('INVALID_INPUT', 'Provide at least one specific search term.');
  return { text, terms, anchors: identifiers(text) };
}

function live(row, now) {
  const meta = row.metadata;
  return meta && typeof meta === 'object' && !Array.isArray(meta) &&
    Date.parse(row.observed_at) <= now && !meta.telemetry_only && !meta.mcp_call &&
    !meta.ecf_source_boundary && !meta.ecf_record_removed && !meta.ecf_role_removed &&
    !meta.reconciliation_bridge &&
    (!Object.hasOwn(meta, 'expires_at') ||
      (typeof meta.expires_at === 'string' && Date.parse(meta.expires_at) > now));
}

// Search only returns short references. Validate the retained evidence, including
// attachments beyond the reference cap. Failed observations can be useful for
// recall, but their admissibility must never be upgraded by retrieval.
function intact(ledger, scope, key, row, now) {
  const full = ledger.getMemory({ scope, memory_id: row.id });
  if (!full || full.id !== row.id || full.scope.scope_key !== key ||
      row.scope.scope_key !== key || full.state !== row.state ||
      !Array.isArray(full.evidence) || !full.evidence.length ||
      full.evidence.length > MAX_EVIDENCE_PER_MEMORY ||
      full.evidence.length !== row.evidence_total) return false;
  try {
    const { type, title, summary, next_action, sensitivity, supersedes, metadata } = row;
    const claim = { type, title, summary, next_action, sensitivity, supersedes, metadata };
    assertNoRawCapture(claim);
    if (hashCanonical(claim) !== full.dedupe_hash || full.dedupe_hash !== row.dedupe_hash ||
        hashCanonical(redactDeep(claim)) !== row.dedupe_hash) return false;
    const hashes = new Map();
    for (const entry of full.evidence) {
      if (!live(entry, now) || entry.memory_id !== row.id || entry.scope_key !== key ||
          hashes.has(entry.evidence_id)) return false;
      const payload = Object.fromEntries([...EVIDENCE_KEYS].map(k => [k, entry[k]]));
      const hash = hashCanonical(payload);
      if (hash !== entry.evidence_hash || entry.evidence_id !== deterministicId('ev', {
        scope_key: key, memory_id: row.id, evidence_hash: hash,
      })) return false;
      const current = normalizeEvidence(payload);
      if (current.evidence_hash !== hash || current.admissible !== entry.admissible) return false;
      hashes.set(entry.evidence_id, hash);
    }
    return row.evidence.length > 0 && row.evidence.every(ref =>
      ref.memory_id === row.id && ref.scope_key === key && hashes.get(ref.evidence_id) === ref.evidence_hash);
  } catch {
    // Never include retained content in a validation failure.
    return false;
  }
}

function similarity(terms, document) {
  let overlap = 0;
  for (const term of terms) if (document.has(term)) overlap++;
  return {
    coverage: overlap / terms.size,
    cosine: overlap ? overlap / Math.sqrt(terms.size * document.size) : 0,
  };
}

function hybridSearch(ledger, scope, args, now = Date.now()) {
  const normalized = normalizeScope(scope);
  if (scope.project_id !== normalized.project_id || scope.repo_id !== normalized.repo_id ||
      (args.project_id !== undefined && args.project_id !== scope.project_id) ||
      (args.repo_id !== undefined && args.repo_id !== scope.repo_id)) {
    fail('INVALID_SCOPE', 'Hybrid search requires the exact project_id and repo_id.');
  }
  if (!Number.isFinite(now)) fail('INVALID_INPUT', 'A valid retrieval time is required.');
  const { alternatives = [], types = [], states = [] } = args;
  if (!Array.isArray(alternatives) || alternatives.length > 2 ||
      !Array.isArray(types) || !types.every(type => MEMORY_TYPES.includes(type)) ||
      !Array.isArray(states) || !states.every(state => MEMORY_STATES.includes(state))) {
    fail('INVALID_INPUT', 'Check the requested types, states and up to two alternatives.');
  }
  const plans = [...new Set([args.query, ...alternatives])].map(queryPlan);
  const primary = plans[0];
  const filters = {
    scope, states: states.length ? states : MEMORY_STATES, limit: WINDOW,
    observed_from: args.from, observed_to: args.to, exclude_telemetry: true,
  };
  const candidates = new Map();
  let truncated = false;
  let rejected = 0;
  let searches = 0;
  function read(query, plan = null) {
    const rows = ledger.searchMemories({ ...filters, query });
    if (rows.length === WINDOW) truncated = true;
    if (query) searches++;
    for (const [position, row] of rows.entries()) {
      if (!live(row, now) || (types.length && !types.includes(row.type))) continue;
      if (!candidates.has(row.id)) {
        const text = [row.title, row.summary, row.next_action, row.type].join(' ');
        const ids = identifiers(text);
        if (![...primary.anchors].every(id => ids.has(id))) continue;
        const terms = vector(text);
        const scores = plans.map(p => [...p.anchors].every(id => ids.has(id))
          ? similarity(p.terms, terms) : { coverage: 0, cosine: 0 });
        if (!scores.some(s => s.coverage >= 0.5)) continue;
        if (!intact(ledger, scope, normalized.scope_key, row, now)) {
          candidates.set(row.id, null);
          rejected++;
          continue;
        }
        candidates.set(row.id, {
          row, ids, coverage: scores[0].coverage,
          cosine: Math.max(...scores.map(s => s.cosine)),
          lexical: null, semantic: null, inWindow: false,
        });
      }
      const hit = candidates.get(row.id);
      if (!hit) continue;
      if (!plan) hit.inWindow = true;
      else if ([...plan.anchors].every(id => hit.ids.has(id))) {
        // Multiple rewrites still get just one vote from the BM25 channel.
        hit.lexical = Math.min(hit.lexical ?? Infinity, position + 1);
      }
    }
  }

  for (const plan of plans) read(plan.text, plan);
  // This independent salience window can recover paraphrases that matched no FTS query.
  read('');
  let corrected = false;
  if (![...candidates.values()].some(hit => hit?.coverage === 1 && (hit.inWindow || hit.lexical))) {
    // One bounded lexical retry. Retain every original anchor even when a
    // rewrite drops a qualifier or the initial search window is exhausted.
    const retry = primary.anchors.size ? [...primary.anchors].join(' ') :
      [...primary.terms].slice(0, 3).join(' ').replace(/\bratelimit\b/gu, 'rate limit');
    if (retry.length <= 512 && !plans.some(p => p.text.toLowerCase() === retry)) {
      read(retry, primary);
      corrected = true;
    }
  }

  const hits = [...candidates.values()].filter(Boolean);
  const byId = (a, b) => a.row.id.localeCompare(b.row.id);
  const semantic = hits.filter(hit => hit.inWindow && hit.cosine > 0);
  semantic.sort((a, b) => b.cosine - a.cosine || byId(a, b));
  semantic.forEach((hit, index) => { hit.semantic = index + 1; });
  const vote = rank => rank === null ? 0 : 1 / (RRF_K + rank);
  for (const hit of hits) hit.score = vote(hit.lexical) + vote(hit.semantic);
  const ranked = hits.filter(hit => hit.score > 0).sort((a, b) =>
    Number(b.coverage === 1) - Number(a.coverage === 1) ||
    b.score - a.score || b.coverage - a.coverage || byId(a, b));
  const items = ranked.slice(0, WINDOW).map(hit => ({
    ...redactDeep(hit.row),
    evidence_ids: hit.row.evidence.map(e => e.evidence_id),
    retrieval: {
      status: hit.coverage === 1 ? 'matched' : 'partial',
      lexical_rank: hit.lexical, semantic_rank: hit.semantic,
      cosine: hit.cosine, coverage: hit.coverage, rrf_score: hit.score,
      evidence_integrity: 'checked', authority: AUTHORITY,
    },
  }));
  return {
    items,
    retrieval: {
      mode: 'hybrid', status: items[0]?.retrieval.status ?? 'missing',
      authority: AUTHORITY, lexical_queries: searches, correction_attempted: corrected,
      evidence_rejected: rejected, semantic_window: WINDOW, rrf_k: RRF_K,
    },
    source_truncated: truncated || ranked.length > WINDOW,
    source_limit_per_repository: WINDOW,
  };
}

module.exports = { hybridSearch };
