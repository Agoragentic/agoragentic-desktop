// Which computer the interface runs on (from the preload), and how it should read there. The interface text is
// written for Windows; on macOS, shortcuts show ⌘ instead of Ctrl, and Windows-only wording is rewritten on the
// rendered page by macWording (as i18n.js does for languages), so Windows text and its translations stay unchanged.
const platform = globalThis.workspace?.platform || "win32";
export const isMac = platform === "darwin";
// The modifier for app shortcuts: ⌘ on macOS, Ctrl on Windows.
export const modKey = (e) => (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey);
export const MOD = isMac ? "⌘" : "Ctrl";

// The GPU local models run on (a Vulkan card on Windows, the Apple GPU through Metal), as src/hardware.cjs gpuOf.
export function gpuOf(hw) {
  if (!hw || !["vulkan", "metal"].includes(hw.backend)) return null;
  return hw.gpuDevice || (hw.backend === "vulkan" ? hw.vulkanDevice : hw.metalDevice) || null;
}
export const gpuApi = (hw) => (gpuOf(hw) ? (hw.backend === "metal" ? "Metal" : "Vulkan") : "CPU");
export const systemName = (p) => ({ win32: "Windows", darwin: "macOS", linux: "Linux" })[p] || p;

// Phrase-level rewrites, longest first. Applied to text and labels that contain them, outside user content.
export const MAC_WORDING = [
  [/Check Windows microphone privacy settings\./g, "Allow it in System Settings → Privacy & Security → Microphone."],
  [/Without one, dictation uses Windows' English recognizer\./g, "Download one to use dictation on this Mac."],
  [/Windows' reduce motion setting/g, "macOS' Reduce motion setting"],
  [/Open Desktop at Windows sign-in/g, "Open Desktop when you log in"],
  [/Windows sign-in startup/g, "Opening at login"],
  [/Windows notifications/g, "Notifications"],
  [/encrypted with Windows on this PC/g, "encrypted in your macOS Keychain on this Mac"],
  [/encrypted with Windows/g, "encrypted with your macOS Keychain"],
  [/this Windows account/g, "this Mac user account"],
  [/your Windows account permissions/g, "your macOS user account's permissions"],
  [/with Windows PowerShell/g, "on this Mac"],
  [/\bthis PC\b/g, "this Mac"],
  [/\bCtrl\+Shift\+N\b/g, "⌘⇧N"],
  [/\bCtrl Shift N\b/g, "⌘⇧N"],
  [/\bCtrl K\b/g, "⌘K"],
  [/\bCtrl Enter\b/g, "⌘ Return"],
  [/\bCtrl C\b/g, "⌘C"],
  [/^Ctrl$/g, "⌘"],
];
export function macWording(text) {
  if (!text || !/Windows|PC|Ctrl/.test(text)) return null;
  let out = text;
  for (const [re, to] of MAC_WORDING) out = out.replace(re, to);
  return out === text ? null : out;
}

const ATTRS = ["title", "aria-label", "placeholder", "data-tip"];
const SKIP = "script,style,code,pre,textarea,input,[contenteditable],[data-no-translate],.intelligent-answer-copy,.intelligent-generated-surface,.intelligent-answer,.voice-log,.thread,[role=log],article,.markdown,.note-body,.history-title,.pocket-notes-body";
// User and agent content (conversations, notes, answers) is never rewritten; only the interface's own text.
function rewrite(node) {
  if (node.nodeType === 3) {
    if (node.parentElement?.closest(SKIP)) return;
    const out = macWording(node.nodeValue);
    if (out !== null) node.nodeValue = out;
    return;
  }
  if (node.nodeType !== 1 || node.closest(SKIP)) return;
  for (const a of ATTRS) if (node.hasAttribute(a)) { const out = macWording(node.getAttribute(a)); if (out !== null) node.setAttribute(a, out); }
  for (const child of node.childNodes) rewrite(child);
}
// Marks the page with its platform (for the macOS title bar styles) and keeps macOS wording as content renders.
export function startPlatform(doc = document) {
  doc.documentElement.dataset.platform = platform;
  if (!isMac) return;
  rewrite(doc.body);
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "childList") r.addedNodes.forEach(rewrite);
      else rewrite(r.target);
    }
  }).observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
