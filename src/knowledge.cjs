"use strict";
const { rankRecords } = require("agoragentic-ecf-core");
const { randomUUID } = require("node:crypto");
function createKnowledge({ getState, updateState }) {
  return function knowledge(action, p = {}) {
    const state = getState();
    if (action === "remember") {
      const title = String(p.title || "").trim(),
        body = String(p.body || "").trim(),
        source = String(p.source || "").trim(),
        type = String(p.type || "note")
          .trim()
          .toLowerCase();
      validateNote(title, body, source, type);
      const note = {
        id: randomUUID(),
        title,
        body,
        source,
        type,
        updated: new Date().toISOString(),
      };
      updateState((s) => {
        s.notes ??= [];
        s.notes.unshift(note);
      });
      return note;
    }
    if (action === "update") {
      const id = String(p.id || "");
      let out;
      updateState((s) => {
        const n = (s.notes || []).find((x) => x.id === id);
        if (!n) throw new Error("Note not found.");
        const title = String(p.title ?? n.title).trim(),
          body = String(p.body ?? n.body).trim(),
          source = String(p.source ?? n.source).trim(),
          type = String(p.type || n.type || "note")
            .trim()
            .toLowerCase();
        validateNote(title, body, source, type);
        Object.assign(n, {
          title,
          body,
          source,
          type,
          updated: new Date().toISOString(),
        });
        out = n;
      });
      return out;
    }
    if (action === "delete") {
      const id = String(p.id || "");
      let removed = false;
      updateState((s) => {
        const before = s.notes || [];
        s.notes = before.filter((n) => {
          const keep = n.id !== id;
          removed ||= !keep;
          return keep;
        });
      });
      return { removed };
    }
    if (action === "latestAgentBrief") {
      return (state.notes || []).filter(note => note.agentKey).reduce((latest,note) =>
        !latest || String(note.updated)>String(latest.updated) ? note : latest, null);
    }
    if (action === "recent") {
      const limit = Math.min(40, Math.max(1, Number(p.limit || 12)));
      return (state.notes || [])
        .slice()
        .sort((a, b) => String(b.updated).localeCompare(String(a.updated)))
        .slice(0, limit);
    }
    if (action === "brief") {
      const tasks = (state.workspace?.tasks || [])
          .filter((x) => x.status !== "done")
          .slice(0, 8),
        handoffs = (state.workspace?.handoffs || []).slice(0, 8);
      return {
        generatedAt: new Date().toISOString(),
        tasks,
        handoffs,
        citations: [
          ...tasks.map((x) => ({ kind: "Task", id: x.id, title: x.title })),
          ...handoffs.map((x) => ({
            kind: "Handoff",
            id: x.id,
            title: x.title,
          })),
        ],
      };
    }
    if (action === "attach") {
      const found = awaitableSource(state, p.ref || p.id);
      if (!found) throw new Error("Source not found.");
      return {
        source: found.source,
        excerpt: String(found.body || "").slice(0, 4000),
        title: found.title,
        kind: found.kind,
        id: found.id,
        ref: found.ref,
      };
    }
    if (action !== "search") throw new Error("Unknown knowledge action.");
    const words = String(p.query || "")
      .trim()
      .toLowerCase()
      .slice(0, 200)
      .split(/\s+/)
      .filter(Boolean);
    const filter = String(p.type || p.category || "")
      .trim()
      .toLowerCase();
    const items = [];
    function add(
      kind,
      title,
      body,
      source,
      updated,
      id,
      type = kind.toLowerCase(),
      ref = id,
    ) {
      if (
        filter &&
        type.toLowerCase() !== filter &&
        kind.toLowerCase() !== filter
      )
        return;
      const text = [title, body, source].join(" ").toLowerCase();
      if (!words.every((x) => text.includes(x))) return;
      const str = String(body || ""),
        idx = words.length ? str.toLowerCase().indexOf(words[0]) : -1;
      items.push({
        kind,
        type,
        title,
        source,
        updated,
        id,
        ref,
        excerpt: str.slice(Math.max(0, idx - 80), Math.max(0, idx - 80) + 560),
        score: words.filter((x) => title.toLowerCase().includes(x)).length,
      });
    }
    for (const n of state.notes || [])
      add(
        "Note",
        n.title,
        n.body,
        n.source || "Operator note",
        n.updated,
        n.id,
        n.type || "note",
      );
    for (const c of state.conversations || [])
      for (const [i, m] of (c.messages || []).entries()) if (!m.privateWork)
        add(
          "Conversation",
          c.title,
          m.content,
          m.role + " · message " + (i + 1),
          c.updated,
          c.id,
          "conversation",
          `conversation:${c.id}:${i}`,
        );
    for (const h of state.workspace?.handoffs || [])
      add(
        "Handoff",
        h.title,
        [
          h.objective,
          h.context,
          ...(h.nextSteps || []),
          ...(h.acceptance || []),
        ].join("\n"),
        "Projects & agents",
        h.updatedAt,
        h.id,
        "handoff",
        `handoff:${h.id}`,
      );
    for (const t of state.workspace?.tasks || [])
      add(
        "Task",
        t.title,
        t.description + "\n" + t.status,
        "Projects & agents",
        t.updatedAt,
        t.id,
        "task",
        `task:${t.id}`,
      );
    for (const r of state.connections?.records || []) {
      const source =
        r.provenance?.path || r.provenance?.urls?.[0] || "Connections";
      if (r.data?.files && r.provenance?.type==="local-folder")
        for (const [i, f] of r.data.files.entries())
          add(
            "Document",
            f.path,
            f.excerpt,
            source,
            r.observedAt,
            r.id,
            "document",
            `document:${r.id}:${i}`,
          );
      else
        add(
          "Connection",
          r.title,
          r.data?.excerpt ||
            r.data?.text?.slice(0, 12000) ||
            r.data?.repository?.description ||
            (r.kind==="account-read" || r.scheduleKey ? JSON.stringify(r.data).slice(0,3000):"") || r.provenance?.scope,
          source,
          r.observedAt,
          r.id,
          "connection",
          `connection:${r.id}`,
        );
    }
    if (words.length && items.length) {
      const ranked = rankRecords(
        items.map((x, i) => ({
          id: String(i),
          path: x.title,
          type: x.kind,
          summary: x.excerpt,
          heading: x.title,
          provenance: { adapter: x.source },
        })),
        words.join(" "),
        items.length,
      );
      for (const hit of ranked.hits) items[Number(hit.id)].score += hit.score;
    }
    items.sort(
      (a, b) =>
        b.score - a.score || String(b.updated).localeCompare(String(a.updated)),
    );
    return { total: items.length, items: items.slice(0, 40) };
  };
}
function validateNote(title, body, source, type) {
  if (
    !title ||
    title.length > 100 ||
    !body ||
    body.length > 4000 ||
    source.length > 500
  )
    throw new Error(
      "Enter a title (100 characters) and a note (4,000 characters).",
    );
  if (
    !["note", "project", "topic", "person", "company", "decision", "task", "meeting"].includes(type)
  )
    throw new Error("Choose a supported note type.");
}
function awaitableSource(state, ref) {
  const key = String(ref || "");
  for (const n of state.notes || [])
    if (n.id === key || `note:${n.id}` === key)
      return {
        kind: "Note",
        ...n,
        source: n.source || "Operator note",
        ref: `note:${n.id}`,
      };
  let m = key.match(/^conversation:(.+):(\d+)$/);
  if (m) {
    const c = (state.conversations || []).find((x) => x.id === m[1]),
      i = Number(m[2]),
      msg = c?.messages?.[i];
    if (c && msg && !msg.privateWork)
      return {
        kind: "Conversation",
        title: c.title,
        body: `${msg.role}: ${msg.content}`,
        source: `Conversation · message ${i + 1}`,
        id: c.id,
        ref: key,
      };
  }
  m = key.match(/^(task|handoff):(.+)$/);
  if (m) {
    const list =
        m[1] === "task"
          ? state.workspace?.tasks || []
          : state.workspace?.handoffs || [],
      x = list.find((v) => v.id === m[2]);
    if (x)
      return {
        kind: m[1] === "task" ? "Task" : "Handoff",
        title: x.title,
        body:
          m[1] === "task"
            ? `${x.description || ""}\n${x.status || ""}`
            : [
                x.objective,
                x.context,
                ...(x.nextSteps || []),
                ...(x.acceptance || []),
              ].join("\n"),
        source: "Projects & agents",
        id: x.id,
        ref: key,
      };
  }
  m = key.match(/^document:(.+):(\d+)$/);
  if (m) {
    const r = (state.connections?.records || []).find((x) => x.id === m[1]),
      f = r?.data?.files?.[Number(m[2])];
    if (r && f)
      return {
        kind: "Document",
        title: f.path,
        body: f.excerpt,
        source: r.provenance?.path || "Connections",
        id: r.id,
        ref: key,
      };
  }
  m = key.match(/^connection:(.+)$/);
  if (m) {
    const r = (state.connections?.records || []).find((x) => x.id === m[1]);
    if (r)
      return {
        kind: "Connection",
        title: r.title,
        body: r.data?.excerpt || r.data?.text || (r.scheduleKey ? JSON.stringify(r.data).slice(0,3000):"") || r.provenance?.scope,
        source: r.provenance?.urls?.[0] || "Connections",
        id: r.id,
        ref: key,
      };
  }
  return null;
}
module.exports = { createKnowledge };
