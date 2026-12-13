// Local, review-only drafts for completed source changes. This module never
// sends, schedules, authorizes, or contacts a source; the parent chat renderer
// decides where to mount the opt-in offer.
const DRAFT_PREFIX = "agoragentic:scan-draft:";
const SNOOZE_MS = 24 * 60 * 60 * 1000;

const text = (value, max = 500) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const keyFor = receipt => DRAFT_PREFIX + text(receipt?.scanId, 160) + ":" + text(receipt?.runId, 160);

export function scanDraftEligible(receipt) {
  if (!receipt || receipt.status !== "changed" || !Array.isArray(receipt.sources) || !receipt.sources.length) return false;
  if (receipt.sources.some(source => source?.status !== "checked")) return false;
  return Array.isArray(receipt.changes) && receipt.changes.some(change => /^https:\/\//i.test(String(change?.url || "")));
}

export function buildScanDraft(receipt) {
  if (!scanDraftEligible(receipt)) return null;
  const changes = receipt.changes.filter(change => /^https:\/\//i.test(String(change?.url || ""))).slice(0, 64);
  const lines = ["Review note — source changes found", ""];
  for (const change of changes) {
    const kind = text(change.kind || "changed", 30);
    const title = text(change.title || change.url, 220);
    lines.push("- " + kind + ": " + title, "  " + change.url);
  }
  lines.push("", "This is a local draft for review. Nothing has been sent.");
  return { title: "Review source changes", text: lines.join("\n"), urls: changes.map(change => change.url), count: changes.length };
}

function readState(storage, key) {
  try {
    const raw = storage?.getItem(key);
    const value = raw ? JSON.parse(raw) : {};
    return value && typeof value === "object" ? value : {};
  } catch { return {}; }
}
function writeState(storage, key, value) {
  try { storage?.setItem(key, JSON.stringify(value)); } catch { /* private browsing or quota: draft still works in memory */ }
}

export function mountScanDraft(host, receipt, { storage = globalThis.localStorage, clipboard = globalThis.navigator?.clipboard, notify = () => {} } = {}) {
  if (!host || !scanDraftEligible(receipt)) return null;
  const key = keyFor(receipt);
  const saved = readState(storage, key);
  if (saved.dismissed === true || (Number.isFinite(saved.snoozeUntil) && saved.snoozeUntil > Date.now())) return null;
  const draft = buildScanDraft(receipt);
  if (!draft) return null;
  const node = document.createElement("div");
  node.className = "scan-draft";
  const button = document.createElement("button");
  button.type = "button"; button.className = "btn ghost small"; button.textContent = "Draft a review note";
  const showEditor = () => {
    node.replaceChildren();
    const heading = document.createElement("strong"); heading.textContent = draft.title;
    const field = document.createElement("textarea"); field.rows = Math.min(14, Math.max(5, draft.text.split("\n").length)); field.maxLength = 12000; field.value = typeof saved.text === "string" ? saved.text : draft.text;
    field.setAttribute("aria-label", "Editable local scan review draft");
    field.addEventListener("input", () => writeState(storage, key, { ...readState(storage, key), text: field.value, dismissed: false, snoozeUntil: null }));
    const actions = document.createElement("div"); actions.className = "owner-memory-actions";
    const copy = document.createElement("button"); copy.type = "button"; copy.className = "btn ghost small"; copy.textContent = "Copy draft";
    copy.onclick = async () => { try { await clipboard.writeText(field.value); notify("Draft copied."); } catch { notify("Copy is unavailable; select the draft text to copy it."); } };
    const snooze = document.createElement("button"); snooze.type = "button"; snooze.className = "btn ghost small"; snooze.textContent = "Snooze 24 hours";
    snooze.onclick = () => { writeState(storage, key, { ...readState(storage, key), text: field.value, snoozeUntil: Date.now() + SNOOZE_MS, dismissed: false }); node.remove(); };
    const dismiss = document.createElement("button"); dismiss.type = "button"; dismiss.className = "btn ghost small"; dismiss.textContent = "Dismiss";
    dismiss.onclick = () => { writeState(storage, key, { ...readState(storage, key), text: field.value, dismissed: true, snoozeUntil: null }); node.remove(); };
    actions.append(copy, snooze, dismiss);
    node.append(heading, document.createElement("p"), field, actions);
    node.querySelector("p").textContent = draft.count + " changed URL" + (draft.count === 1 ? "" : "s") + " · local draft only";
    field.focus();
  };
  button.onclick = showEditor;
  node.append(button);
  host.append(node);
  return { key, draft, showEditor, node };
}

export { DRAFT_PREFIX, SNOOZE_MS };
