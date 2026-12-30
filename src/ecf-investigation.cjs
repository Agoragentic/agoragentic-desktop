'use strict';

// Only traverse references within the same compiled, allowed context packet.
// The graph has no filesystem, tool or network capabilities.
const path = require('node:path').posix;
const RELATIONS = new Set(['imports', 'links', 'delegates_to', 'assigned_to', 'depends_on', 'evidenced_by', 'governed_by']);
const variants = [
    [/\bproof of purchase\b/i, 'receipt'], [/\bsign[ -]?up\b/i, 'registration'],
    [/\bonboarding\b/i, 'registration'], [/\btoo many requests\b/i, 'rate limit'],
    [/\btimed out\b/i, 'timeout'], [/\bpermissions?\b/i, 'policy'],
];
const words = s => s.toLowerCase().match(/[\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*/gu) || [];
const text = s => [s.path, s.heading, s.content_preview, s.summary].filter(Boolean).join(' ');
const valid = q => typeof q === 'string' && q.length <= 400 && words(q).length > 0;
function offset(s, q) {
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Do not split decimals, versions or hyphenated identifiers. A final
    // period followed by whitespace is ordinary punctuation.
    const token = '[\\p{L}\\p{N}_]';
    const joint = '[-.:/]';
    return s.search(new RegExp('(?<!' + token + ')(?<!' + token + joint + ')' +
        escaped + '(?!' + token + ')(?!' + joint + token + ')', 'iu'));
}
const phrase = (s, q) => offset(s, q) >= 0;

function indexPacket(contextPacket, sourceManifest) {
    if (!Array.isArray(contextPacket?.sources) || !Array.isArray(contextPacket?.citations) ||
        !Array.isArray(sourceManifest?.entries)) throw Error('Missing compiled evidence');
    const entries = new Map(sourceManifest.entries.map(e => [e.id, e]));
    const citations = new Map(contextPacket.citations.map(c => [c.source_id, c.path]));
    const records = new Map(), paths = new Map();
    if (entries.size !== sourceManifest.entries.length || citations.size !== contextPacket.citations.length) {
        throw Error('Ambiguous compiled evidence');
    }
    for (const s of contextPacket.sources) {
        const e = entries.get(s.id);
        if (!e || e.classification !== 'allowed' || e.included_in_context_packet !== true ||
            !s.hash || e.hash !== s.hash || e.path !== s.path || e.type !== s.type ||
            citations.get(s.id) !== s.path || records.has(s.id) || paths.has(s.path)) {
            throw Error('Inconsistent compiled evidence');
        }
        records.set(s.id, s);
        paths.set(s.path, s);
    }
    return { records, paths };
}

function connections(source, paths) {
    const edges = [];
    function connect(type, spec) {
        if (!spec || spec.length > 512 || /^(?:[\\/]|[a-z]+:)/i.test(spec) || edges.length >= 32) return;
        const name = path.join(path.dirname(source.path.split('#')[0]), spec);
        if (name.startsWith('../')) return;
        const candidates = paths.has(name) ? [name] : type === 'imports'
            ? ['.js', '.ts', '.cjs', '.mjs', '.tsx', '.jsx', '/index.js', '/index.ts'].map(ext => name + ext).filter(p => paths.has(p))
            : [];
        if (candidates.length !== 1) return;
        const to = paths.get(candidates[0]);
        if (to.id !== source.id) edges.push({ from: source.id, relation: type, to: to.id });
    }
    if (source.type === 'code') {
        for (const spec of (source.code_facts?.imports || []).slice(0, 32)) {
            if (/^\.\.?\//.test(spec)) connect('imports', spec);
        }
    }
    if (source.type === 'markdown' || source.type === 'markdown_section') {
        for (const m of (source.content_preview || '').matchAll(/\[([^\]\n]{1,80})\]\(([^()\s]{1,512})\)/g)) {
            const label = m[1].trim().toLowerCase().replace(/ /g, '_');
            connect(RELATIONS.has(label) && label !== 'imports' ? label : 'links', m[2]);
        }
    }
    return edges;
}

// rankRecords is injected by the library, never supplied by an MCP client.
function investigate({ contextPacket, sourceManifest, query, alternatives = [], requirements = [],
    follow = [], topK = 5, maxHops = 2 }, rankRecords) {
    if (!valid(query) || !Array.isArray(alternatives) || alternatives.length > 2 || !alternatives.every(valid) ||
        !Array.isArray(requirements) || requirements.length > 4 || requirements.some(r => !valid(r) || r.length > 96) ||
        !Number.isInteger(maxHops) || maxHops < 0 || maxHops > 3 || !Array.isArray(follow) ||
        follow.length > maxHops || !follow.every(r => RELATIONS.has(r)) ||
        !Number.isInteger(topK) || topK < 1 || topK > 20) throw Error('Invalid investigation limits or query');
    const { records, paths } = indexPacket(contextPacket, sourceManifest);
    const inputs = [...records.values()];
    const queries = new Set([query, ...alternatives]);
    for (const [pattern, replacement] of variants) {
        if (queries.size < 3 && pattern.test(query)) queries.add(query.replace(pattern, replacement));
    }
    const pins = words(query).filter(w => /[0-9_]/.test(w));
    const exact = paths.get(query);
    const filtered = exact ? [exact] : inputs.filter(s => !pins.length || pins.every(p => words(text(s)).includes(p)));
    const steps = [];
    function rank(pool, questions) {
        const scores = new Map();
        for (const q of questions) {
            const lexical = rankRecords(pool, q, 32, { provider: 'lexical' }).hits;
            const semantic = rankRecords(pool, q, 32, { provider: 'semantic_lite' }).hits;
            const vector = rankRecords(pool, q, 32, { provider: 'local_vector', dimensions: 512 }).hits;
            // A hash collision alone must never select a source.
            const supported = new Set([...lexical, ...semantic].map(h => h.id));
            for (const list of [lexical, semantic, vector]) list.forEach(({ id }, i) => {
                if (supported.has(id)) scores.set(id, (scores.get(id) || 0) + 1 / (61 + i));
            });
        }
        return [...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => records.get(id));
    }
    const seeds = exact ? [exact] : rank(filtered, queries);
    // Do not let two phrasings consume the whole response budget before
    // a targeted repair can return the actual passage.
    const initial = requirements.length || follow.length ? 1 : Math.min(2, topK);
    const selected = new Map();
    let bounded = false;
    function select(source, via = null) {
        if (selected.has(source.id)) return false;
        if (selected.size >= topK) { bounded = true; return false; }
        selected.set(source.id, { source, via });
        return true;
    }
    for (const seed of seeds.slice(0, initial)) select(seed);
    steps.push({ action: 'hybrid', queries: queries.size, selected: [...selected.keys()] });

    const missing = () => requirements.filter(q => ![...selected.values()].some(({ source }) =>
        (!follow.length || (depth === follow.length && frontier.includes(source))) && phrase(source.content_preview || '', q)));
    // Each expansion depends on an actual prior result. A requested relation
    // chain is strict: a global keyword hit cannot stand in for a broken link.
    let frontier = [...selected.values()].map(v => v.source);
    let depth = 0;
    const hops = follow.length || maxHops;
    while (depth < hops && frontier.length && (follow.length || !requirements.length || missing().length)) {
        const next = [];
        for (const node of frontier) {
            for (const edge of connections(node, paths)) {
                if (follow.length && follow[depth] !== edge.relation) continue;
                const target = records.get(edge.to);
                if (select(target, edge)) next.push(target);
            }
        }
        if (!next.length) break;
        depth++;
        steps.push({ action: 'follow', depth, selected: next.map(s => s.id) });
        frontier = next;
    }
    if (!follow.length && seeds.length) {
        for (const need of missing()) {
            if (!missing().includes(need)) continue;
            const matches = filtered.filter(s => phrase(s.content_preview || '', need));
            const match = rank(matches, [need])[0] || matches[0];
            const added = Boolean(match && select(match));
            steps.push({ action: 'correct', requirement: need, selected: added ? [match.id] : [] });
        }
        for (const seed of seeds) if (!selected.has(seed.id) && !select(seed)) break;
    }
    const results = [...selected.values()].map(({ source: s, via }) => {
        const raw = s.content_preview || '';
        const quotes = requirements.filter(r => phrase(raw, r)).map(r => {
            const start = offset(raw, r);
            return { requirement: r, start, quote: raw.slice(start, start + r.length) };
        });
        return { source_id: s.id, path: s.path, hash: s.hash, via, quotes,
            excerpt: (raw || s.summary || '').slice(0, 600) };
    });
    const absent = missing();
    return { schema_version: 'ecf-core.investigation.v1', packet_id: contextPacket.packet_id,
        status: !results.length ? 'missing' : absent.length || depth < follow.length ? 'partial' : 'matched',
        missing: absent, completed_hops: depth, results, steps, bounded,
        boundary: { read_only: true, grants_authority: false, verifies_claim_truth: false } };
}
// Accept extractive statements only. The supplied packet must come from the
// trusted host. Check every claimed quote, offset and citation independently.
function checkGrounding({ contextPacket, sourceManifest, statements }) {
    if (!Array.isArray(statements) || !statements.length || statements.length > 16) throw Error('Invalid statements');
    const { records } = indexPacket(contextPacket, sourceManifest);
    const checks = statements.map(s => {
        const source = records.get(s?.source_id);
        const supported = Boolean(source && s.hash === source.hash && s.path === source.path &&
            typeof s.quote === 'string' && s.quote.trim() && s.quote.length <= 600 &&
            Number.isSafeInteger(s.start) && s.start >= 0 &&
            source.content_preview?.slice(s.start, s.start + s.quote.length) === s.quote);
        return { supported };
    });
    return { supported: checks.every(c => c.supported), checks, grants_authority: false };
}
module.exports = { investigate, checkGrounding };
