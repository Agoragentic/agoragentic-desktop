"use strict";
// Memory from your own words, after n8n's Nod. Notes live in areas (about you, preferences, people, routines, lessons),
// each with the exact words of yours it came from. A note the app inferred is tentative until you confirm it; one you
// asked for ("remember that …") is confirmed. Only messages you typed are read: never emails, pages, files, tool
// results or agent replies, so nothing an agent reads can plant a memory. An hourly tidy-up merges duplicates and lets
// unconfirmed notes nobody used fade after 30 days. Search past chats finds what you said before.
const { randomUUID } = require("node:crypto");

const AREAS = { about: "About you", preferences: "Preferences", people: "People", routines: "Routines", lessons: "Lessons" };
const MAX_NOTES = 300, MAX_PER_AREA = 80, FADE_DAYS = 30, BATCH = 12;
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const norm = (s) => String(s ?? "").toLowerCase().replace(/[“”"'‘’`]/g, "").replace(/[^\p{L}\p{N}@.\s-]/gu, " ").replace(/\s+/g, " ").trim();
const SECRET = /\b(?:password|passcode|pin|api[ -]?key|token|secret|ssn|social security|card number|cvv|iban|routing number)\b|\b\d{12,19}\b|sk-[A-Za-z0-9]{16,}/i;

// A message counts as yours only if you typed it: a user turn with no attached source, no tool and no app-made kind.
const isOwner = (m) => m?.role === "user" && !m.source && !m.tool && !m.kind && !m.gatewaySource && !m.gatewayRunId && typeof m.content === "string";

const PROMPT = [
  "You keep a personal assistant's long-term notes about the user. Read only the user's own messages below.",
  "Write notes only for lasting facts the user stated about themselves, their preferences, the people in their life or work, their routines, or lessons they asked you to keep (\"next time, do X\").",
  "Skip one-off requests, questions, anything temporary, guesses, and anything secret (passwords, codes, card or account numbers).",
  "Each note must quote the user's exact words it comes from, copied verbatim from one message.",
  "Reply with JSON only: {\"notes\": [{\"area\": \"about|preferences|people|routines|lessons\", \"text\": \"short note in third person, e.g. Prefers replies under 100 words\", \"quote\": \"exact words\"}]}. Use {\"notes\": []} when there is nothing to keep.",
].join("\n");

function parseNotes(raw) {
  const m = String(raw || "").replace(/<think>[\s\S]*?<\/think>/g, "").match(/\{[\s\S]*\}/);
  if (!m) return [];
  try { const j = JSON.parse(m[0]); return Array.isArray(j.notes) ? j.notes.slice(0, 12) : []; } catch { return []; }
}

function createOwnerMemory({ getState, updateState, runner, now = () => Date.now() }) {
  const read = () => getState().ownerMemory || { notes: [], seen: {} };
  const write = (fn) => updateState((s) => fn((s.ownerMemory ??= { notes: [], seen: {} })));
  const iso = () => new Date(now()).toISOString();

  function add(m, { area, text, quote, conversationId = null, source = null, status }) {
    if (!Object.hasOwn(AREAS, area)) return null;
    text = clean(text, 240); quote = clean(quote, 400);
    if (text.length < 3 || SECRET.test(text) || SECRET.test(quote)) return null;
    const key = norm(text);
    const same = (m.notes || []).find((n) => n.area === area && norm(n.text) === key);
    if (same) {
      if (status === "confirmed") {
        same.status = status;
        delete same.archivedAt;
        same.quote = quote;
        same.conversationId=conversationId;
        same.source=source || (conversationId ? {kind:"conversation",conversationId,label:"Your message in this chat"} : null);
      } else if (same.status !== "confirmed" && !same.archivedAt && source) {
        same.source=source; same.quote=quote; same.conversationId=conversationId;
      }
      same.updated = iso();
      return same;
    }
    const note = { id: randomUUID(), area, text, quote, conversationId, source: source || (conversationId ? { kind: "conversation", conversationId, label: "Your message in this chat" } : null), status, created: iso(), updated: iso(), uses: 0 };
    m.notes = [note, ...(m.notes || [])];
    const inArea = m.notes.filter((n) => n.area === area);
    if (inArea.length > MAX_PER_AREA) { const drop = inArea.filter((n) => n.status !== "confirmed").at(-1) || inArea.at(-1); m.notes = m.notes.filter((n) => n !== drop); }
    m.notes = m.notes.slice(0, MAX_NOTES);
    return note;
  }

  // "remember that …" in any chat: a confirmed note, quoted from your message.
  function rememberCommand(conversationId, text) {
    const r = /^\s*remember(?:\s+that)?\s*[:,-]?\s+([\s\S]{3,400})$/i.exec(text || "");
    if (!r) return null;
    const body = r[1].trim();
    if (SECRET.test(body)) return { reply: "I won't keep that: it looks like a password, code or account number. Keep those in a password manager." };
    const area = /\b(?:always|never|prefer|like|don'?t like|hate|love)\b/i.test(body) ? "preferences"
      : /\b(?:every (?:day|morning|week|monday|tuesday|wednesday|thursday|friday)|usually|each (?:day|week))\b/i.test(body) ? "routines"
      : /\b(?:my (?:wife|husband|partner|boss|manager|son|daughter|mom|mother|dad|father|friend|colleague|team)|is my)\b/i.test(body) ? "people"
      : /\b(?:next time|in future|from now on)\b/i.test(body) ? "lessons" : "about";
    let note;
    write((m) => { note = add(m, { area, text: body, quote: body, conversationId, status: "confirmed" }); });
    return note ? { reply: "Got it. I'll remember that (" + AREAS[area].toLowerCase() + "). See it in Wiki → Memory.", note } : null;
  }

  // Learn tentative notes from your new messages, in batches. Returns how many were added.
  let learning = false;
  async function learn() {
    if (learning) return 0;
    learning = true;
    try {
      const seen = { ...(read().seen || {}) };
      const batch = [];
      for (const c of getState().conversations || []) {
        const msgs = c.messages || [];
        const from = seen[c.id] || 0;
        for (let i = from; i < msgs.length; i++) if (isOwner(msgs[i]) && !msgs[i].privateMemory && !/^\s*(?:remember|forget)\b/i.test(msgs[i].content) && msgs[i].content.length >= 12) batch.push({ c: c.id, index: i, text: msgs[i].content.slice(0, 1200) });
        seen[c.id] = msgs.length;
      }
      if (!batch.length) { write((m) => { m.seen = seen; }); return 0; }
      const model = await runner().catch(() => null);
      if (!model) return 0;
      let added = 0;
      for (let i = 0; i < batch.length; i += BATCH) {
        const part = batch.slice(i, i + BATCH);
        const raw = await model.complete([{ role: "system", content: PROMPT }, { role: "user", content: JSON.stringify({ userMessages: part.map((p) => p.text) }) }], AbortSignal.timeout(90000)).catch(() => "");
        write((m) => {
          for (const n of parseNotes(raw)) {
            const q = norm(n.quote);
            const from = q.length >= 4 && part.find((p) => norm(p.text).includes(q));
            if (!from) continue; // the quote must really be your words
            if (add(m, { area: String(n.area || ""), text: n.text, quote: n.quote, conversationId: from.c, source: { kind: "conversation", conversationId: from.c, messageIndex: from.index, label: "Your message in this chat" }, status: "tentative" })) added++;
          }
        });
      }
      write((m) => { m.seen = seen; m.learnedAt = iso(); });
      return added;
    } finally { learning = false; }
  }

  // Hourly: merge duplicates and let unconfirmed, unused notes fade.
  function tidy() {
    const cutoff = new Date(now() - FADE_DAYS * 86400000).toISOString();
    let removed = 0;
    write((m) => {
      const keep = [], keys = new Map();
      for (const n of m.notes || []) {
        const k = (n.archivedAt?"archived":"active") + "|" + n.area + "|" + norm(n.text);
        const prev = keys.get(k);
        if (prev) { if (n.status === "confirmed") prev.status = "confirmed"; prev.uses += n.uses || 0; removed++; continue; }
        if (n.archivedAt) { keys.set(k, n); keep.push(n); continue; }
        if (n.status === "tentative" && !n.uses && n.created < cutoff) { removed++; continue; }
        keys.set(k, n); keep.push(n);
      }
      m.notes = keep; m.tidiedAt = iso();
    });
    return removed;
  }

  // What the model is told. Confirmed notes first; tentative ones are marked so the model holds them loosely.
  function context(limit = 30) {
    const notes = (read().notes || []).filter((n) => !n.archivedAt).slice().sort((a, b) => (a.status === b.status ? 0 : a.status === "confirmed" ? -1 : 1)).slice(0, limit);
    if (!notes.length) return "";
    write((m) => { const ids = new Set(notes.map((n) => n.id)); for (const n of m.notes || []) if (ids.has(n.id)) n.uses = (n.uses || 0) + 1; });
    return notes.map((n) => "- [" + AREAS[n.area] + "] " + n.text + (n.status === "tentative" ? " (not yet confirmed)" : "")).join("\n");
  }

  // Search what you and the assistant said in past chats.
  function searchChats(query, limit = 8) {
    const terms = norm(query).split(" ").filter((t) => t.length > 2);
    if (!terms.length) return [];
    const hits = [];
    for (const c of getState().conversations || []) {
      (c.messages || []).forEach((m, i) => {
        if (typeof m.content !== "string" || m.privateWork || m.privateMemory) return;
        const t = norm(m.content);
        const score = terms.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0);
        if (score) hits.push({ conversationId: c.id, title: c.title || "Chat", index: i, who: m.role === "user" ? "You" : m.agentName || "Assistant", at: m.created || c.updated || null, score, excerpt: clean(m.content, 280) });
      });
    }
    return hits.sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at))).slice(0, limit);
  }

  async function rpc(action, p = {}) {
    if (action === "snapshot") { const m = read(); return { areas: AREAS, notes: m.notes || [], learnedAt: m.learnedAt || null, tidiedAt: m.tidiedAt || null }; }
    if (action === "confirm") { write((m) => { const n = (m.notes || []).find((x) => x.id === p.id); if (!n) throw Error("That note is gone."); n.status = "confirmed"; n.updated = iso(); }); return rpc("snapshot"); }
    if (action === "edit") {
      const text = clean(p.text, 240); if (text.length < 3) throw Error("Write a short note.");
      if (SECRET.test(text)) throw Error("Keep passwords, codes and account numbers in a password manager, not in memory.");
      write((m) => { const n = (m.notes || []).find((x) => x.id === p.id); if (!n) throw Error("That note is gone."); n.text = text; if (p.area && Object.hasOwn(AREAS, p.area)) n.area = p.area; n.status = "confirmed"; n.updated = iso(); });
      return rpc("snapshot");
    }
    if (action === "archive" || action === "restore") {
      write((m) => { const n = (m.notes || []).find((x) => x.id === p.id); if (!n) throw Error("That note is gone."); if (action === "archive") n.archivedAt = iso(); else delete n.archivedAt; n.updated = iso(); });
      return rpc("snapshot");
    }
    if (action === "export") {
      const ids = Array.isArray(p.ids) ? new Set(p.ids.map((x) => String(x)).slice(0, MAX_NOTES)) : null;
      const area = Object.hasOwn(AREAS, p.area) ? p.area : null;
      const notes = (read().notes || []).filter((n) => !n.archivedAt && (!ids || ids.has(n.id)) && (!area || n.area === area));
      if (!notes.length) throw Error("Choose at least one active note to export.");
      const lines = ["# Agoragentic local memory export", "", "Exported locally; archived notes are excluded.", ""];
      for (const n of notes) lines.push(`## ${AREAS[n.area] || n.area}`, `- ${n.text}`, `- Source: ${n.source?.label || (n.conversationId ? "Your message in this chat" : "Added locally")}`, `- Quote: “${n.quote}”`, "");
      return { filename: "agoragentic-memory.md", content: lines.join("\n"), count: notes.length, scope: area || "selected" };
    }
    if (action === "forget") { write((m) => { m.notes = (m.notes || []).filter((x) => x.id !== p.id); }); return rpc("snapshot"); }
    if (action === "add") { let note; write((m) => { note = add(m, { area: String(p.area || "about"), text: p.text, quote: p.text, status: "confirmed" }); }); if (!note) throw Error("That can't be saved as a note."); return rpc("snapshot"); }
    if (action === "learn") { const added = await learn(); return { added, ...(await rpc("snapshot")) }; }
    if (action === "searchChats") return { results: searchChats(clean(p.query, 200)) };
    throw Error("Unknown memory action.");
  }
  return { rpc, learn, tidy, context, rememberCommand, searchChats };
}

module.exports = { createOwnerMemory, AREAS, isOwner, parseNotes };
