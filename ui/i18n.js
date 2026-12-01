// Interface language, as in Linger: English (the source and fallback) or Simplified Chinese, kept per device.
// The interface text is written in English across many modules, so translation happens on the rendered page:
// text and labels that exactly match an entry in the catalog are swapped, and a MutationObserver keeps new
// content translated. Message content, code, inputs and anything marked data-no-translate are never changed.
// Switching back to English restores the original text.
export const LANGUAGES = [
  { tag: "en", name: "English" },
  { tag: "zh-CN", name: "简体中文" },
];
export const LANGUAGE_KEY = "agoragentic.language";
const ATTRS = ["placeholder", "aria-label", "title", "alt", "data-caption", "data-tip"];
const SKIP = "script,style,code,pre,textarea,input,[contenteditable],[data-no-translate],.intelligent-answer-copy,.intelligent-generated-surface,.voice-log,.mcp-args,.thread-day,.history-title,.pocket-notes-body";

let catalog = null, patterns = [], language = "en", observer = null;
const originals = new WeakMap(); // text node -> English text
const originalAttrs = new WeakMap(); // element -> {attr: English}

// Catalog entries may hold {n} or {name}: "{n} tools" matches "3 tools" and keeps the value.
export function compile(cat) {
  return Object.entries(cat).filter(([k]) => /\{\w+\}/.test(k)).map(([k, v]) => {
    const names = [];
    const re = new RegExp("^" + k.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\\?\{(\w+)\\?\}/g, (_, n) => { names.push(n); return n === "n" ? "(\\d[\\d,.]*)" : "(.+?)"; }) + "$");
    return { re, names, out: v };
  });
}
export function translateText(text, cat = catalog, pats = patterns) {
  if (!cat || !text) return null;
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed || trimmed.length > 400) return null;
  let hit = cat[trimmed];
  if (hit === undefined) {
    for (const p of pats) {
      const m = p.re.exec(trimmed);
      if (!m) continue;
      hit = p.out.replace(/\{(\w+)\}/g, (_, n) => { const v = m[p.names.indexOf(n) + 1] ?? ""; return n === "n" ? v : (translateText(v, cat, pats)?.trim() ?? v); });
      break;
    }
  }
  if (hit === undefined) return null;
  const lead = /^\s*/.exec(text)[0], tail = /\s*$/.exec(text)[0];
  return lead + hit + tail;
}
const skipped = (node) => { const e = node.nodeType === 1 ? node : node.parentElement; return !e || !!e.closest(SKIP); };

function translateNode(root) {
  if (!root) return;
  if (root.nodeType === 3) return translateTextNode(root);
  if (root.nodeType !== 1 && root.nodeType !== 11) return;
  if (root.nodeType === 1 && skipped(root)) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n.nodeType === 1 && n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let n = root.nodeType === 1 ? root : walker.nextNode();
  for (; n; n = walker.nextNode()) n.nodeType === 3 ? translateTextNode(n) : translateAttrs(n);
}
function translateTextNode(t) {
  if (skipped(t)) return;
  const english = originals.has(t) && t.nodeValue === originals.get(t).shown ? originals.get(t).en : t.nodeValue;
  const out = language === "en" ? null : translateText(english);
  if (out !== null && out !== t.nodeValue) { originals.set(t, { en: english, shown: out }); t.nodeValue = out; }
  else if (language === "en" && originals.has(t) && t.nodeValue === originals.get(t).shown) { t.nodeValue = originals.get(t).en; originals.delete(t); }
}
function translateAttrs(e) {
  const saved = originalAttrs.get(e) || {};
  for (const a of ATTRS) {
    if (!e.hasAttribute(a)) continue;
    const cur = e.getAttribute(a);
    const english = saved[a] && cur === saved[a].shown ? saved[a].en : cur;
    const out = language === "en" ? null : translateText(english);
    if (out !== null && out !== cur) { saved[a] = { en: english, shown: out }; e.setAttribute(a, out); }
    else if (language === "en" && saved[a] && cur === saved[a].shown) { e.setAttribute(a, saved[a].en); delete saved[a]; }
  }
  originalAttrs.set(e, saved);
}

function observe() {
  observer?.disconnect();
  observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "childList") r.addedNodes.forEach(translateNode);
      else if (r.type === "characterData") translateTextNode(r.target);
      else if (r.type === "attributes") translateAttrs(r.target);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

export function getLanguage() { return language; }
export async function setLanguage(tag) {
  const next = LANGUAGES.some((l) => l.tag === tag) ? tag : "en";
  if (next !== "en") {
    catalog = (await import("./locale-" + next + ".js")).default;
    patterns = compile(catalog);
  }
  language = next;
  localStorage.setItem(LANGUAGE_KEY, next);
  document.documentElement.lang = next;
  observer?.disconnect();
  translateNode(document.body);
  document.title = language === "en" ? "Agoragentic Desktop" : (translateText("Agoragentic Desktop") || document.title);
  if (next === "en") { catalog = null; patterns = []; observer = null; }
  else observe();
}
export async function startI18n() {
  const saved = localStorage.getItem(LANGUAGE_KEY);
  if (saved && saved !== "en") await setLanguage(saved).catch(() => {});
}
