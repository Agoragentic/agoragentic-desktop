import { controlIcon } from "./control-icon.js";
import { modKey } from "./os.js";

// Command palette for workspace search (Ctrl K).
// Results are grouped by kind, navigable with the keyboard, and recent queries are remembered.
const RECENT_KEY = "agoragentic.recentSearches";
const KIND_ORDER = ["Conversation", "Document", "Note", "Task", "Handoff", "Connection"];
const KIND_LABEL = {
  Conversation: "Conversations",
  Document: "Documents",
  Note: "Notes",
  Task: "Tasks",
  Handoff: "Handoffs",
  Connection: "Connected sources",
};
const KIND_ICON = {
  Conversation: "chat",
  Document: "documents",
  Note: "note",
  Task: "checklist",
  Handoff: "arrow",
  Connection: "connections",
};
const DESTINATIONS = [
  ["chat", "Conversations", "chat"],
  ["knowledge", "Knowledge", "knowledge"],
  ["connections", "Connections", "connections"],
  ["autopilot", "Agent activity", "autopilot"],
  ["profile", "Profile & wiki", "note"],
  ["settings", "Settings", "settings"],
];

function readRecent() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(list) ? list.filter((x) => typeof x === "string").slice(0, 6) : [];
  } catch {
    return [];
  }
}
function rememberQuery(query) {
  const value = query.trim();
  if (value.length < 2) return;
  const next = [value, ...readRecent().filter((x) => x.toLowerCase() !== value.toLowerCase())].slice(0, 6);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {}
}

function node(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

// Wraps every occurrence of a query term in <mark>, using text nodes only.
export function highlight(text, query) {
  const frag = document.createDocumentFragment();
  const value = String(text ?? "");
  const terms = query
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 1)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!terms.length) {
    frag.append(value);
    return frag;
  }
  const re = new RegExp("(" + terms.join("|") + ")", "gi");
  let last = 0;
  for (const m of value.matchAll(re)) {
    if (m.index > last) frag.append(value.slice(last, m.index));
    frag.append(node("mark", null, m[0]));
    last = m.index + m[0].length;
  }
  if (last < value.length) frag.append(value.slice(last));
  return frag;
}

// One row per conversation: keep its first matching message and count the rest.
export function collapseConversations(items) {
  const seen = new Map();
  const out = [];
  for (const item of items) {
    if (item.kind !== "Conversation") {
      out.push(item);
      continue;
    }
    const key = item.conversationId || item.id || item.title;
    const first = seen.get(key);
    if (first) {
      first.matchCount += 1;
      continue;
    }
    const copy = { ...item, matchCount: 1 };
    seen.set(key, copy);
    out.push(copy);
  }
  return out;
}

export function groupResults(items) {
  const groups = new Map();
  for (const item of items) {
    const kind = item.kind || "Other";
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind).push(item);
  }
  const rank = (k) => (KIND_ORDER.includes(k) ? KIND_ORDER.indexOf(k) : KIND_ORDER.length);
  return [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
}

export function mountGlobalSearch(app, { attachOnly = false, onSelect = app.openChatWithContext } = {}) {
  const dialog = node("dialog", "quick-search");
  dialog.setAttribute("aria-label", attachOnly ? "Attach a workspace source" : "Search workspace");

  const bar = node("div", "qs-bar");
  const icon = controlIcon("search");
  icon.classList.add("qs-icon");
  const q = node("input");
  q.type = "search";
  q.autocomplete = "off";
  q.spellcheck = false;
  q.placeholder = attachOnly
    ? "Find a note, document or conversation to attach"
    : "Search conversations, documents, notes and tasks";
  q.setAttribute("aria-label", "Workspace search query");
  q.setAttribute("role", "combobox");
  q.setAttribute("aria-expanded", "true");
  q.setAttribute("aria-controls", "qs-list");
  q.setAttribute("aria-autocomplete", "list");
  const close = node("button", "qs-close", "Esc");
  close.type = "button";
  close.setAttribute("aria-label", "Close search");
  close.onclick = () => dialog.close();
  bar.append(icon, q, close);

  const status = node("div", "qs-status");
  status.setAttribute("role", "status");
  const list = node("div", "qs-list");
  list.id = "qs-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", attachOnly ? "Sources to attach" : "Search results");

  const foot = node("div", "qs-foot");
  const hint = (keys, label) => {
    const span = node("span");
    for (const k of keys) span.append(node("kbd", null, k));
    span.append(" " + label);
    return span;
  };
  foot.append(
    hint(["↑", "↓"], "navigate"),
    hint(["Enter"], attachOnly ? "attach" : "open"),
    ...(attachOnly ? [] : [hint(["Ctrl", "Enter"], "attach to chat")]),
    hint(["Esc"], "close"),
  );

  dialog.append(bar, status, list, foot);
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.showModal();
  q.focus();

  let rows = [];
  let active = -1;
  function setActive(i, scroll = true) {
    if (!rows.length) {
      active = -1;
      q.removeAttribute("aria-activedescendant");
      return;
    }
    active = (i + rows.length) % rows.length;
    rows.forEach((r, idx) => r.el.setAttribute("aria-selected", String(idx === active)));
    q.setAttribute("aria-activedescendant", rows[active].el.id);
    if (scroll) rows[active].el.scrollIntoView({ block: "nearest" });
  }

  async function attach(item) {
    try {
      const result = await app.knowledge("attach", { id: item.id, ref: item.ref || item.id });
      rememberQuery(q.value);
      dialog.close();
      onSelect({ ...result, ref: item.ref || item.id });
    } catch (e) {
      status.textContent = e.message;
    }
  }
  function open(item) {
    rememberQuery(q.value);
    dialog.close();
    app.openChat(item.conversationId || item.id);
  }

  function addRow(primary, build, id) {
    const el = node("div", "qs-row");
    el.id = "qs-opt-" + id;
    el.setAttribute("role", "option");
    el.setAttribute("aria-selected", "false");
    build(el);
    const index = rows.length;
    el.addEventListener("mousemove", () => active !== index && setActive(index, false));
    el.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      primary();
    });
    rows.push({ el, primary });
    return el;
  }

  function renderIdle() {
    list.replaceChildren();
    rows = [];
    const recent = readRecent();
    if (recent.length) {
      const sec = node("section", "qs-group");
      sec.append(node("h3", null, "Recent searches"));
      recent.forEach((term, i) =>
        sec.append(
          addRow(
            () => {
              q.value = term;
              run();
            },
            (el) => {
              const ic = controlIcon("search");
              el.append(ic, node("span", "qs-title", term));
            },
            "recent-" + i,
          ),
        ),
      );
      list.append(sec);
    }
    if (!attachOnly && app.go) {
      const sec = node("section", "qs-group");
      sec.append(node("h3", null, "Go to"));
      for (const [page, label, ic] of DESTINATIONS)
        sec.append(
          addRow(
            () => {
              dialog.close();
              app.go(page);
            },
            (el) => el.append(controlIcon(ic), node("span", "qs-title", label)),
            "go-" + page,
          ),
        );
      list.append(sec);
    }
    setActive(0, false);
  }

  function renderResults(data, query) {
    list.replaceChildren();
    rows = [];
    const items = collapseConversations(data.items || []).slice(0, 30);
    const more = (data.total || 0) > (data.items || []).length ? "+" : "";
    status.textContent = items.length
      ? items.length + more + (items.length === 1 && !more ? " result" : " results")
      : query.trim()
        ? "No matches for “" + query.trim() + "”."
        : "";
    for (const [kind, group] of groupResults(items)) {
      const sec = node("section", "qs-group");
      sec.append(node("h3", null, KIND_LABEL[kind] || kind));
      group.forEach((item, i) => {
        const isChat = kind === "Conversation" && !attachOnly;
        const primary = isChat ? () => open(item) : () => attach(item);
        sec.append(
          addRow(
            primary,
            (el) => {
              el.append(controlIcon(KIND_ICON[kind] || "source"));
              const body = node("div", "qs-body");
              const title = node("span", "qs-title");
              title.append(highlight(item.title, query));
              const meta = node(
                "span",
                "qs-meta",
                item.matchCount > 1 ? item.matchCount + " matching messages" : item.source || "",
              );
              const excerpt = node("span", "qs-excerpt");
              excerpt.append(highlight(item.excerpt || "", query));
              body.append(title, meta, excerpt);
              const actions = node("div", "qs-actions");
              const attachBtn = node("button", "qs-action", "Attach excerpt");
              attachBtn.type = "button";
              attachBtn.tabIndex = -1;
              attachBtn.onclick = () => attach(item);
              actions.append(attachBtn);
              if (isChat) {
                const openBtn = node("button", "qs-action", "Open conversation");
                openBtn.type = "button";
                openBtn.tabIndex = -1;
                openBtn.onclick = () => open(item);
                actions.append(openBtn);
              }
              el.append(body, actions);
              el._attach = () => attach(item);
            },
            kind + "-" + i,
          ),
        );
      });
      list.append(sec);
    }
    setActive(0, false);
  }

  let ticket = 0;
  let timer;
  async function run() {
    const seq = ++ticket;
    const query = q.value;
    // Attaching is a browse task, so an empty query still lists every source.
    if (!query.trim() && !attachOnly) {
      status.textContent = "";
      renderIdle();
      return;
    }
    const data = await app.knowledge("search", { query });
    if (seq !== ticket || !dialog.open) return;
    renderResults(data, query);
  }
  const fail = (e) => (status.textContent = e.message);
  q.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => run().catch(fail), 110);
  };
  q.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(active + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(active - 1);
    } else if ((e.key === "Home" && e.ctrlKey) || (e.key === "ArrowUp" && e.metaKey)) {
      e.preventDefault();
      setActive(0);
    } else if ((e.key === "End" && e.ctrlKey) || (e.key === "ArrowDown" && e.metaKey)) {
      e.preventDefault();
      setActive(rows.length - 1);
    } else if (e.key === "Enter" && active >= 0 && rows[active]) {
      e.preventDefault();
      const row = rows[active];
      if (modKey(e) && row.el._attach) row.el._attach();
      else row.primary();
    }
  });
  run().catch(fail);
}
