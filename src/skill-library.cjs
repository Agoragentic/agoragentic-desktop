"use strict";
// Guides (Nod's skill library): procedures your assistant learned or you wrote, such as "file an expense report" or
// "weekly status email". Progressive disclosure keeps prompts small, which matters most for local models: the prompt
// lists only guide names and one-line descriptions; the full steps are added only when a message matches a guide or
// names it. After a task, "Save as guide" turns the steps into a guide; saving again under the same name updates it
// (the earlier version is kept), so a guide gets fixed when something changes.
const { randomUUID } = require("node:crypto");

const MAX_GUIDES = 120, MAX_BODY = 6000, LIST_IN_PROMPT = 20, HISTORY = 5;
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const words = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w));
const STOP = new Set(["this", "that", "with", "from", "your", "have", "what", "when", "then", "they", "them", "there", "into", "about", "please", "would", "could", "should", "make", "want", "need", "like", "just", "also", "some"]);

const PROMPT = [
  "Turn the finished task below into a short reusable guide for doing the same kind of task again.",
  "Write numbered steps that are concrete and general (use placeholders such as <recipient> for details that change). Include checks to make and mistakes to avoid if the conversation shows any.",
  "Never include passwords, codes, card or account numbers, or private personal details.",
  "Reply with JSON only: {\"name\": \"short name, 2-6 words\", \"description\": \"one line on when to use it\", \"steps\": \"1. …\\n2. …\"}.",
].join("\n");

function parseGuide(raw) {
  const m = String(raw || "").replace(/<think>[\s\S]*?<\/think>/g, "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { const j = JSON.parse(m[0]); return j && j.name && j.steps ? { name: clean(j.name, 80), description: clean(j.description, 200), body: String(j.steps).slice(0, MAX_BODY) } : null; } catch { return null; }
}

function createSkillLibrary({ getState, updateState, runner, now = () => Date.now() }) {
  const read = () => getState().guides || [];
  const iso = () => new Date(now()).toISOString();
  const byName = (list, name) => list.find((g) => g.name.toLowerCase() === String(name).trim().toLowerCase());

  function save({ name, description = "", body, source = "you", conversationId = null }) {
    name = clean(name, 80); description = clean(description, 200); body = String(body || "").trim().slice(0, MAX_BODY);
    if (name.length < 2) throw Error("Name the guide.");
    if (body.length < 10) throw Error("Write the steps.");
    let out;
    updateState((s) => {
      const list = (s.guides ??= []);
      const g = byName(list, name);
      if (g) {
        g.history = [{ body: g.body, description: g.description, version: g.version, updated: g.updated }, ...(g.history || [])].slice(0, HISTORY);
        Object.assign(g, { description: description || g.description, body, version: (g.version || 1) + 1, updated: iso(), source, ...(conversationId ? { conversationId } : {}) });
        out = g;
      } else {
        if (list.length >= MAX_GUIDES) throw Error("Remove a guide before adding another (limit " + MAX_GUIDES + ").");
        out = { id: randomUUID(), name, description, body, version: 1, created: iso(), updated: iso(), uses: 0, source, conversationId, enabled: true };
        list.unshift(out);
      }
    });
    return { ...out };
  }

  // A guide from a finished conversation: the model writes the steps from your request and the work that answered it.
  async function learnFrom(conversationId, { index = null, name = "" } = {}) {
    const c = (getState().conversations || []).find((x) => x.id === conversationId);
    if (!c) throw Error("That conversation is gone.");
    const end = Number.isInteger(index) ? index + 1 : c.messages.length;
    const turns = c.messages.slice(Math.max(0, end - 10), end).filter((m) => typeof m.content === "string" && !m.privateWork)
      .map((m) => ({ role: m.role === "user" ? "user" : "assistant", text: m.content.slice(0, 1800), ...(m.toolReceipts?.length ? { tools: m.toolReceipts.map((r) => r.tool || r.name).filter(Boolean).slice(0, 10) } : {}) }));
    if (!turns.some((t) => t.role === "user")) throw Error("There's no finished task here to learn from.");
    const model = await runner();
    const raw = await model.complete([{ role: "system", content: PROMPT }, { role: "user", content: JSON.stringify({ conversation: turns, ...(name ? { name } : {}) }) }], AbortSignal.timeout(120000));
    const g = parseGuide(raw);
    if (!g) throw Error("The model couldn't write a guide from this. Try again, or write it yourself in Wiki → Guides.");
    return save({ name: name || g.name, description: g.description, body: g.body, source: "learned", conversationId });
  }

  // Which guide a message needs, if any: named outright, or most of its name and description words appear.
  function match(text) {
    const t = String(text || "").toLowerCase();
    const w = new Set(words(text));
    let best = null, bestScore = 0;
    for (const g of read()) {
      if (g.enabled === false) continue;
      if (t.includes(g.name.toLowerCase())) return g;
      const nameWords = words(g.name), all = [...new Set([...nameWords, ...words(g.description)])];
      const hitName = nameWords.filter((x) => w.has(x)).length, hitAll = all.filter((x) => w.has(x)).length;
      const score = hitName * 2 + hitAll;
      if (hitName >= Math.min(2, nameWords.length) && score > bestScore) { best = g; bestScore = score; }
    }
    return best;
  }

  // Prompt text: the list of names always; the full steps of the matching guide only.
  function context(text) {
    const list = read().filter((g) => g.enabled !== false);
    if (!list.length) return { index: "", guide: null };
    const index = list.slice(0, LIST_IN_PROMPT).map((g) => "- " + g.name + (g.description ? ": " + g.description : "")).join("\n");
    const g = match(text);
    if (g) updateState((s) => { const x = (s.guides || []).find((y) => y.id === g.id); if (x) { x.uses = (x.uses || 0) + 1; x.lastUsed = iso(); } });
    return { index, guide: g ? { name: g.name, version: g.version, body: g.body } : null };
  }

  async function rpc(action, p = {}) {
    if (action === "list") return { guides: read().map(({ history, ...g }) => ({ ...g, versions: (history || []).length + 1 })) };
    if (action === "get") { const g = read().find((x) => x.id === p.id); if (!g) throw Error("That guide is gone."); return g; }
    if (action === "save") return save({ name: p.name, description: p.description, body: p.body, source: "you" });
    if (action === "learn") return learnFrom(String(p.conversationId || ""), { index: Number.isInteger(p.index) ? p.index : null, name: clean(p.name, 80) });
    if (action === "remove") { updateState((s) => { s.guides = (s.guides || []).filter((g) => g.id !== p.id); }); return rpc("list"); }
    if (action === "setEnabled") { updateState((s) => { const g = (s.guides || []).find((x) => x.id === p.id); if (g) g.enabled = p.enabled !== false; }); return rpc("list"); }
    if (action === "restore") {
      let out;
      updateState((s) => { const g = (s.guides || []).find((x) => x.id === p.id); const h = g?.history?.[Number(p.at) || 0]; if (!h) throw Error("That version is gone.");
        g.history = [{ body: g.body, description: g.description, version: g.version, updated: g.updated }, ...g.history.filter((x) => x !== h)].slice(0, HISTORY);
        Object.assign(g, { body: h.body, description: h.description, version: (g.version || 1) + 1, updated: iso() }); out = g; });
      return out;
    }
    throw Error("Unknown guide action.");
  }
  return { rpc, context, match, save, learnFrom };
}

module.exports = { createSkillLibrary, parseGuide };
