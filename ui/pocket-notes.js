import { mountDictation } from "./dictation.js";
import { relativeTime } from "./conversation-context.js";
import { modKey } from "./os.js";

// Pocket notes: a floating panel for quick notes and dictation that stays open while you move around the app.
// Notes are saved to Knowledge with the source "Pocket note"; the unsaved draft survives closing the panel.

const DRAFT_KEY = "agoragentic.pocketDraft";
const SOURCE = "Pocket note";
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const button = (text, cls, run) => {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = run;
  return b;
};

// First line becomes the title, capped like Knowledge titles.
export function pocketTitle(text) {
  const first = String(text || "").trim().split("\n")[0].trim();
  return (first || "Pocket note").slice(0, 100);
}

let panel = null;

export function togglePocketNotes(app, api) {
  if (panel?.isConnected) return closePocketNotes();
  openPocketNotes(app, api);
}
export function closePocketNotes() {
  if (!panel) return;
  panel._dictation?.dispose?.();
  const trigger = panel._trigger;
  panel.remove();
  panel = null;
  document.querySelectorAll("[data-pocket-toggle]").forEach((b) => b.setAttribute("aria-expanded", "false"));
  trigger?.focus?.();
}

export function openPocketNotes(app, api) {
  if (panel?.isConnected) {
    panel.querySelector("textarea")?.focus();
    return;
  }
  panel = el("aside", "pocket-panel");
  panel.setAttribute("aria-label", "Pocket notes");
  panel._trigger = document.activeElement;
  document.querySelectorAll("[data-pocket-toggle]").forEach((b) => b.setAttribute("aria-expanded", "true"));

  const head = el("header", "pocket-head");
  head.append(el("h2", "", "Pocket notes"));
  const close = button("×", "pocket-close", closePocketNotes);
  close.setAttribute("aria-label", "Close pocket notes");
  head.append(close);

  const box = el("textarea", "pocket-box");
  box.rows = 5;
  box.maxLength = 4000;
  box.placeholder = "Write or dictate a note…";
  box.setAttribute("aria-label", "Pocket note");
  try { box.value = localStorage.getItem(DRAFT_KEY) || ""; } catch {}
  const toolbar = el("div", "pocket-toolbar");
  const hint = el("small", "muted pocket-hint", "Ctrl Enter saves");
  const save = button("Save note", "btn primary pocket-save", () => saveNote());
  toolbar.append(hint, save);
  const status = el("p", "pocket-status");
  status.setAttribute("role", "status");
  const list = el("div", "pocket-list");
  list.setAttribute("aria-label", "Recent pocket notes");

  panel.append(head, box, toolbar, status, list);
  document.body.append(panel);

  const canSave = () => Boolean(box.value.trim());
  const sync = () => {
    save.disabled = !canSave() || panel?._dictation?.busy;
    try { box.value ? localStorage.setItem(DRAFT_KEY, box.value) : localStorage.removeItem(DRAFT_KEY); } catch {}
  };
  box.addEventListener("input", sync);
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && modKey(e) && !e.isComposing) {
      e.preventDefault();
      if (canSave()) saveNote();
    }
  });
  panel.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel._dictation?.busy) {
      e.stopPropagation();
      closePocketNotes();
    }
  });
  if (api?.voice) panel._dictation = mountDictation({ box, toolbar, send: save, api, disabled: false, canSend: canSave });

  async function saveNote() {
    const value = box.value.trim();
    if (!value) return;
    save.disabled = true;
    try {
      await app.knowledge("remember", { title: pocketTitle(value), body: value, type: "note", source: SOURCE });
      box.value = "";
      sync();
      status.textContent = "Saved to Knowledge.";
      await renderList();
      box.focus();
    } catch (e) {
      status.textContent = e.message;
    } finally {
      sync();
    }
  }

  async function renderList() {
    let notes = [];
    try { notes = (await app.knowledge("recent", { limit: 40 })).filter((n) => n.source === SOURCE).slice(0, 12); } catch {}
    if (!panel?.isConnected) return;
    list.replaceChildren();
    if (!notes.length) {
      list.append(el("p", "muted pocket-empty", "Notes you save here also appear in Knowledge, where you can attach them to a chat."));
      return;
    }
    for (const n of notes) {
      const item = el("details", "pocket-item");
      const summary = el("summary");
      summary.append(el("span", "pocket-item-title", n.title), el("span", "pocket-item-when", relativeTime(n.updated)));
      const body = el("p", "pocket-item-body", n.body);
      const actions = el("div", "pocket-item-actions");
      actions.append(
        button("Attach to chat", "pocket-link", async () => {
          try {
            const attached = await app.knowledge("attach", { ref: n.id });
            app.openChatWithContext?.(attached);
          } catch (e) { status.textContent = e.message; }
        }),
        button("Copy", "pocket-link", async () => {
          try { await navigator.clipboard.writeText(n.body); status.textContent = "Copied."; } catch { status.textContent = "Copy failed."; }
        }),
      );
      const del = button("Delete", "pocket-link pocket-delete", async () => {
        if (del.dataset.confirm !== "1") {
          del.dataset.confirm = "1";
          del.textContent = "Delete permanently?";
          return;
        }
        try {
          await app.knowledge("delete", { id: n.id });
          status.textContent = "Note deleted.";
          await renderList();
        } catch (e) { status.textContent = e.message; }
      });
      actions.append(del);
      item.append(summary, body, actions);
      list.append(item);
    }
  }

  sync();
  void renderList();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}
