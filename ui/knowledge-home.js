import { controlIcon } from "./control-icon.js";
import { relativeTime } from "./conversation-context.js";
import { mountGlobalSearch } from "./quick-search.js";
import { modKey } from "./os.js";

// Knowledge home: recent knowledge as cards with type filters, an inline note composer,
// and a side column with the learned profile, the workspace brief and routines.

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
function button(text, handler, cls = "btn") {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = handler;
  return b;
}
function field(label, node) {
  const n = el("label", "field", label);
  n.append(node);
  return n;
}

const FILTERS = [
  ["all", "All"],
  ["Note", "Notes"],
  ["Document", "Documents"],
  ["Conversation", "Conversations"],
  ["Task", "Tasks"],
  ["Handoff", "Handoffs"],
];
const ICON = { Note: "note", Document: "documents", Conversation: "chat", Task: "checklist", Handoff: "arrow", Connection: "connections" };
const NOTE_TYPES = [
  ["note", "Note"],
  ["project", "Project"],
  ["topic", "Topic"],
  ["person", "Person"],
  ["decision", "Decision"],
  ["company", "Company"],
  ["task", "Task"],
];

// One card per conversation, newest first; other kinds stay as they are.
export function knowledgeItems(items) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    if (item.kind === "Conversation") {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
    }
    out.push(item);
  }
  return out.sort((a, b) => String(b.updated || "").localeCompare(String(a.updated || "")));
}

export async function mountKnowledge(root, app) {
  const page = el("div", "knowledge-home");
  const head = el("div", "knowledge-head");
  const titleBlock = el("div");
  titleBlock.append(el("h1", "", "Library"), el("p", "muted", "Notes, documents, meetings and work your agents can cite. Attach any of it to a chat."));
  const headActions = el("div", "knowledge-head-actions");
  const searchAll = button("Search", () => mountGlobalSearch(app), "btn knowledge-search-btn");
  searchAll.prepend(controlIcon("search"));
  searchAll.append(el("kbd", "", "Ctrl K"));
  const newNote = button("New note", () => openComposer(), "btn primary");
  headActions.append(searchAll, newNote);
  // Meetings live in the library, as in Linger (Library › Meetings).
  if (typeof app.go === "function") headActions.prepend(button("Meetings", () => app.go("meetings")));
  head.append(titleBlock, headActions);

  // Inline composer for new notes and edits.
  const composer = el("section", "panel knowledge-composer");
  composer.hidden = true;
  composer.setAttribute("aria-label", "Note editor");
  const composerTitle = el("h2", "section-title", "New note");
  const title = el("input"),
    body = el("textarea"),
    source = el("input"),
    kind = el("select");
  body.rows = 4;
  source.placeholder = "File, URL or person";
  for (const [v, t] of NOTE_TYPES) {
    const o = el("option", "", t);
    o.value = v;
    kind.append(o);
  }
  let editing = null;
  const saveNote = button(
    "Save note",
    async () => {
      try {
        await app.knowledge(editing ? "update" : "remember", {
          ...(editing ? { id: editing } : {}),
          title: title.value,
          body: body.value,
          source: source.value,
          type: kind.value,
        });
        app.notify(editing ? "Note updated." : "Saved to Knowledge.");
        closeComposer();
        await refresh();
      } catch (e) {
        app.notify(e.message);
      }
    },
    "btn primary",
  );
  const cancel = button("Cancel", () => closeComposer());
  const row = el("div", "knowledge-composer-row");
  row.append(field("Title", title), field("Type", kind));
  const actions = el("div", "row");
  actions.append(saveNote, cancel);
  composer.append(composerTitle, row, field("Note", body), field("Source (optional)", source), actions);
  composer.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeComposer();
    if (e.key === "Enter" && modKey(e)) saveNote.click();
  });
  function openComposer(note) {
    editing = note?.id || null;
    title.value = note?.title || "";
    body.value = note?.body || "";
    source.value = note?.source || "";
    kind.value = note?.type || "note";
    composerTitle.textContent = editing ? "Edit note" : "New note";
    saveNote.textContent = editing ? "Save changes" : "Save note";
    composer.hidden = false;
    newNote.setAttribute("aria-expanded", "true");
    title.focus();
  }
  function closeComposer() {
    editing = null;
    composer.hidden = true;
    newNote.setAttribute("aria-expanded", "false");
  }

  // Main column: filters and recent cards.
  const main = el("div", "knowledge-main");
  const toolbar = el("div", "knowledge-toolbar");
  const chips = el("div", "knowledge-chips");
  chips.setAttribute("role", "toolbar");
  chips.setAttribute("aria-label", "Knowledge types");
  const filterInput = el("input", "knowledge-filter");
  filterInput.type = "search";
  filterInput.placeholder = "Search notes, conversations, imported documents and handoffs";
  filterInput.setAttribute("aria-label", "Filter knowledge");
  toolbar.append(chips, filterInput);
  const status = el("p", "muted knowledge-status");
  status.setAttribute("role", "status");
  const grid = el("div", "knowledge-grid");
  main.append(toolbar, status, grid);

  // Side column: profile, workspace brief, routines.
  const side = el("aside", "knowledge-side");
  side.setAttribute("aria-label", "Workspace context");
  const profileCard = el("section", "knowledge-card-side");
  const briefCard = el("section", "knowledge-card-side");
  const routinesCard = el("section", "knowledge-card-side");
  const routinesSlot = el("div", "knowledge-routines");
  routinesCard.append(el("h2", "", "Routines"), routinesSlot);
  side.append(profileCard, briefCard, routinesCard);

  const layout = el("div", "knowledge-layout");
  layout.append(main, side);
  page.append(head, composer, layout);
  root.append(page);

  let filter = "all";
  let all = [];
  function renderChips() {
    const counts = new Map();
    for (const item of all) counts.set(item.kind, (counts.get(item.kind) || 0) + 1);
    chips.replaceChildren(
      ...FILTERS.filter(([k]) => k === "all" || counts.get(k)).map(([k, label]) => {
        const chip = button(label, () => {
          filter = k;
          renderCards();
          renderChips();
        }, "knowledge-chip");
        chip.setAttribute("aria-pressed", String(filter === k));
        const n = k === "all" ? all.length : counts.get(k);
        if (n) chip.append(el("span", "knowledge-chip-count", String(n)));
        return chip;
      }),
    );
  }
  function card(x) {
    const c = el("article", "knowledge-card");
    c.dataset.kind = x.kind;
    const top = el("div", "knowledge-card-top");
    const icon = el("span", "knowledge-card-icon");
    icon.append(controlIcon(ICON[x.kind] || "source"));
    icon.setAttribute("aria-hidden", "true");
    const kindLabel = x.kind === "Note" && x.type && x.type !== "note" ? x.type[0].toUpperCase() + x.type.slice(1) : x.kind;
    top.append(icon, el("span", "knowledge-card-kind", kindLabel));
    const when = relativeTime(x.updated);
    if (when) top.append(el("span", "knowledge-card-when", when));
    c.append(top, el("h3", "", x.title || "Untitled"));
    if (x.excerpt) c.append(el("p", "knowledge-card-excerpt", x.excerpt));
    c.append(el("small", "muted knowledge-card-source", x.source || ""));
    const acts = el("div", "knowledge-card-actions");
    if (x.kind === "Conversation") acts.append(button("Open conversation", () => app.openChat(x.id), "btn"));
    if (x.id)
      acts.append(
        button("Attach to chat", async () => {
          try {
            const attached = await app.knowledge("attach", { ref: x.ref || x.id });
            app.openChatWithContext?.(attached);
          } catch (e) {
            app.notify(e.message);
          }
        }, "btn"),
      );
    if (x.kind === "Note")
      acts.append(
        button("Edit note", async () => {
          try {
            const full = await app.knowledge("attach", { ref: x.ref || x.id });
            openComposer({ id: x.id, title: x.title, body: full.excerpt, source: x.source, type: x.type });
          } catch (e) {
            app.notify(e.message);
          }
        }, "btn"),
      );
    c.append(acts);
    return c;
  }
  function renderCards() {
    const shown = filter === "all" ? all : all.filter((x) => x.kind === filter);
    grid.replaceChildren();
    if (!shown.length) {
      const empty = el("div", "knowledge-empty");
      empty.append(
        el("strong", "", filterInput.value.trim() ? "Nothing matches that search." : "Nothing here yet."),
        el("span", "muted", "Save a note, connect an app, or chat with an agent. Anything you keep here can be attached to a conversation."),
      );
      if (!filterInput.value.trim()) empty.append(button("New note", () => openComposer(), "btn primary"));
      grid.append(empty);
    } else grid.append(...shown.slice(0, 60).map(card));
    status.textContent = filterInput.value.trim()
      ? shown.length + (shown.length === 1 ? " result" : " results")
      : "";
  }
  let ticket = 0;
  async function refresh() {
    const version = ++ticket;
    const data = await app.knowledge("search", { query: filterInput.value });
    if (version !== ticket) return;
    all = knowledgeItems(data.items);
    if (filter !== "all" && !all.some((x) => x.kind === filter)) filter = "all";
    renderChips();
    renderCards();
  }
  let debounce;
  filterInput.oninput = () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => refresh().catch((e) => app.notify(e.message)), 120);
  };

  async function renderProfile() {
    profileCard.replaceChildren(el("h2", "", "Your profile"));
    try {
      const p = await app.userProfile("snapshot");
      const facts = (p.facts || []).slice(0, 4);
      if (facts.length) {
        const list = el("ul", "knowledge-facts");
        for (const f of facts) list.append(el("li", "", f.text));
        profileCard.append(list);
        if ((p.facts || []).length > facts.length) profileCard.append(el("small", "muted", "+" + (p.facts.length - facts.length) + " more learned details"));
      } else
        profileCard.append(el("p", "muted", p.consent ? "Refresh your profile from approved sources to see what your agents know about you." : "Let agents learn how you work from sources you approve. You can correct or forget anything."));
    } catch {
      profileCard.append(el("p", "muted", "Profile is unavailable right now."));
    }
    profileCard.append(button("Open profile", () => app.openProfile(), "knowledge-link"));
  }
  async function renderBrief() {
    briefCard.replaceChildren(el("h2", "", "Workspace brief"));
    try {
      const b = await app.knowledge("brief");
      const stats = el("div", "knowledge-stats");
      const stat = (n, label) => {
        const s = el("div", "knowledge-stat");
        s.append(el("strong", "", String(n)), el("span", "muted", label));
        return s;
      };
      stats.append(stat(b.tasks.length, b.tasks.length === 1 ? "open task" : "open tasks"), stat(b.handoffs.length, b.handoffs.length === 1 ? "handoff" : "handoffs"));
      briefCard.append(stats);
      const list = el("ul", "knowledge-brief-list");
      for (const c of (b.citations || []).slice(0, 5)) {
        const li = el("li");
        li.append(el("span", "knowledge-brief-kind", c.kind), document.createTextNode(c.title));
        list.append(li);
      }
      if (list.childElementCount) briefCard.append(list);
      const latest = await app.knowledge("latestAgentBrief").catch(() => null);
      if (latest) briefCard.append(el("small", "muted", "Latest agent brief · " + latest.title));
    } catch (e) {
      briefCard.append(el("p", "muted", e.message));
    }
  }

  try {
    await refresh();
  } catch (e) {
    status.textContent = e.message;
  }
  await Promise.all([renderProfile(), renderBrief()]);
  return { routinesSlot, openComposer };
}
