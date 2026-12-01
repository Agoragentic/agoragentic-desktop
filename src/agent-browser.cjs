"use strict";
// The agent's own browser, after Nod's "its own computer": a separate Chromium window (Electron's) with its own
// profile, so agents can do real web errands while your browser, cookies and the app stay apart. You can watch it,
// take over, or close it at any time.
//
// Reading (open a page, read it, scroll, follow a link) runs freely. A step that can change something (pressing a
// button such as Submit, Buy or Send, or typing and pressing Enter) goes through the trust check: it runs only if your
// own words asked for it; otherwise an approval card shows in the chat. It never types into password, card or
// one-time-code fields: you do those yourself in the window.
const { randomUUID } = require("node:crypto");

const PARTITION = "persist:agoragentic-agent-browser";
const MAX_TEXT = 6000, MAX_ELEMENTS = 60;
const CHANGES = /\b(buy|purchase|order|checkout|check out|pay|place|submit|send|post|publish|share|delete|remove|cancel|unsubscribe|subscribe|confirm|book|reserve|sign up|register|apply|transfer|accept|agree|save|update|upload|reply|comment|follow|invite|donate|vote)\b/i;
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// Runs inside the page, in an isolated world (page scripts can't see or change it). Tags interactive elements with
// numbers and returns the page text plus a list of them.
const SNAPSHOT = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none"; };
  const label = (e) => (e.getAttribute("aria-label") || e.innerText || e.value || e.placeholder || e.title || e.name || e.alt || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  // What a submit button sends: the form's fields by label (never passwords, cards or codes), so the trust check and the
  // approval card see "Tea: Earl Grey, Quantity: 2", not just "Place order".
  const formValues = (f) => { const o = {}; if (!f) return o; for (const x of f.elements) { if (!x.name || x.type === "hidden" || x.type === "submit" || x.tagName === "BUTTON" || sensitive(x)) continue; o[label(x) || x.name] = (x.tagName === "SELECT" ? x.selectedOptions[0]?.text || x.value : String(x.value || "")).slice(0, 120); } return o; };
  const sensitive = (e) => e.type === "password" || /cc-|one-time-code|credit|card|cvc|cvv/i.test((e.autocomplete || "") + " " + (e.name || "") + " " + (e.id || ""));
  let n = 0; const items = [];
  document.querySelectorAll("[data-agoragentic-id]").forEach((e) => e.removeAttribute("data-agoragentic-id"));
  for (const e of document.querySelectorAll("a[href], button, input, select, textarea, [role=button], [role=link], [contenteditable=true]")) {
    if (!vis(e) || e.disabled || items.length >= ${MAX_ELEMENTS}) continue;
    const id = String(++n); e.setAttribute("data-agoragentic-id", id);
    const tag = e.tagName.toLowerCase();
    const kind = tag === "a" || e.getAttribute("role") === "link" ? "link" : tag === "input" || tag === "textarea" || e.isContentEditable ? "field" : tag === "select" ? "select" : "button";
    items.push({ id, kind, label: label(e), type: e.type || null, href: tag === "a" ? e.href : null, submits: kind === "button" && !!e.form && (e.type === "submit" || e.tagName === "INPUT"), getForm: kind === "button" && !!e.form && (e.form.getAttribute("method") || "get").toLowerCase() === "get", form: kind === "button" && e.form ? formValues(e.form) : undefined, options: kind === "select" ? [...e.options].slice(0, 30).map((o) => o.text.trim().slice(0, 60)) : undefined, ...(kind === "select" ? { value: e.selectedOptions[0]?.text || "" } : {}), sensitive: kind === "field" && sensitive(e), value: kind === "field" && !sensitive(e) && !e.hasAttribute("data-agoragentic-vault") ? String(e.value || "").slice(0, 60) : undefined });
  }
  return { url: location.href, title: document.title, text: (document.body?.innerText || "").replace(/\\n{3,}/g, "\\n\\n").slice(0, ${MAX_TEXT}), elements: items };
})()`;

function createAgentBrowser({ BrowserWindow, session, trustCheck, queueApproval, withdrawApproval = () => {}, onChange = () => {}, record = () => {}, vault = null }) {
  const held = new Map(); // conversation + page + tool -> the card for a held step
  let win = null, lastSnapshot = null, visited = [];
  const world = 999;

  function ensure() {
    if (win && !win.isDestroyed()) return win;
    const ses = session.fromPartition(PARTITION);
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.on("will-download", (e) => e.preventDefault());
    win = new BrowserWindow({ width: 1180, height: 820, show: false, title: "Agent browser", autoHideMenuBar: true,
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false } });
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) void win.loadURL(url); return { action: "deny" }; });
    win.webContents.on("will-navigate", (e, url) => { if (!/^https?:/i.test(url)) e.preventDefault(); });
    const changed = () => onChange(status());
    win.webContents.on("did-navigate", (_e, url) => { if (visited.at(-1) !== url) visited = [...visited, url].slice(-30); });
    win.webContents.on("did-navigate", changed); win.webContents.on("did-navigate-in-page", changed); win.webContents.on("page-title-updated", changed);
    win.on("closed", () => { win = null; lastSnapshot = null; visited = []; onChange(status()); });
    return win;
  }
  // Wait for the page to settle after a step: until loading stops (or a short grace when nothing navigates).
  function settle(min = 250, max = 8000) {
    const wc = ensure().webContents;
    return new Promise((resolve) => {
      let done = false; const finish = () => { if (!done) { done = true; clearTimeout(cap); wc.off("did-stop-loading", finish); setTimeout(resolve, 150); } };
      const cap = setTimeout(finish, max);
      wc.on("did-stop-loading", finish);
      setTimeout(() => { if (!wc.isLoading()) finish(); }, min);
    });
  }
  function status() { return win && !win.isDestroyed() ? { open: true, visible: win.isVisible(), url: win.webContents.getURL(), title: win.webContents.getTitle() } : { open: false }; }

  async function snapshot() {
    const w = ensure();
    const s = await w.webContents.executeJavaScriptInIsolatedWorld(world, [{ code: SNAPSHOT }]);
    lastSnapshot = s;
    return s;
  }
  const view = (s) => ({ url: s.url, title: s.title, text: s.text, elements: s.elements.map(({ id, kind, label, href, type, sensitive, value, options }) => ({ id, kind, label, ...(options ? { options } : {}), ...(href ? { href } : {}), ...(type && kind === "field" ? { type } : {}), ...(sensitive ? { sensitive: true } : {}), ...(value ? { value } : {}) })),
    next: "If the answer isn't on this page, click the link that most likely has it (browser_click with its number) and keep going until you have it. Don't stop to ask the user to look." });

  async function open(url) {
    url = String(url || "").trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw Error("Give a full https:// address.");
    const w = ensure();
    await w.loadURL(url, { userAgent: w.webContents.getUserAgent().replace(/Electron\/\S+\s?/, "") }).catch((e) => { if (!/ERR_ABORTED/.test(e.message)) throw e; });
    await settle();
    return view(await snapshot());
  }
  function element(id) {
    const el = lastSnapshot?.elements.find((e) => e.id === String(id));
    if (!el) throw Error("Read the page first, then use an element number from it.");
    return el;
  }
  async function act(code) { return ensure().webContents.executeJavaScriptInIsolatedWorld(world, [{ code }]); }
  const target = (id) => "document.querySelector('[data-agoragentic-id=\"" + String(Number(id)) + "\"]')";

  async function guarded({ who, tool, args, describe, run }) {
    const decision = await trustCheck({ conversationId: who.conversationId, agentId: who.agentId, agentName: who.agentName, app: "Browser", tool, description: describe, args }).catch(() => null);
    const key = [who.conversationId, args.page, tool, args.button || args.field || ""].join("\n");
    if (decision?.decision === "allow") {
      if (held.has(key)) { withdrawApproval(held.get(key)); held.delete(key); }
      record({ app: "Browser", tool, agentName: who.agentName, result: "ran", detail: "allowed by your request: “" + clean(decision.quote, 120) + "”" }); return run();
    }
    if (held.has(key)) withdrawApproval(held.get(key)); // only the latest version of a step waits for you
    const pendingId = queueApproval({ serverId: "builtin:browser", serverName: "Browser", tool, args, agentId: who.agentId, agentName: who.agentName, conversationId: who.conversationId, why: decision?.reason || "" });
    held.set(key, pendingId);
    record({ app: "Browser", tool, agentName: who.agentName, result: "waiting for approval" });
    // Say why it was held: when the action doesn't match what the user said (a different item or amount), the agent can
    // correct the page and try again; a stale card can't run, because the form must still match what was approved.
    return { needsApproval: true, pendingId, heldBecause: decision?.reason || "", message: "This step can change something and the permission check held it" + (decision?.reason ? " (" + decision.reason + ")" : "") + ". If the page doesn't match what the user asked (a wrong item, quantity or field), don't ask the user: fix those fields now with browser_type and press the button again. Otherwise an approval card was added to the conversation: tell the user what you want to do and that it runs when they approve it." };
  }

  async function click(id, who) {
    const el = element(id);
    const run = async () => {
      const ok = await act("(() => { const e = " + target(id) + "; if (!e) return false; e.scrollIntoView({block:'center'}); e.click(); return true; })()");
      if (!ok) throw Error("That element is gone. Read the page again.");
      await settle();
      return view(await snapshot());
    };
    // Links, plain buttons, and the button of a GET form (a search or filter, which only reads) run right away.
    if (el.kind === "link" || ((!el.submits || el.getForm) && !CHANGES.test(el.label))) return run();
    const fields = el.form && Object.keys(el.form).length ? el.form : null;
    return guarded({ who, tool: "click", args: { page: lastSnapshot.url, button: el.label, ...(fields ? { form: fields } : {}) }, describe: "Press “" + el.label + "” on " + lastSnapshot.url + (fields ? " with " + Object.entries(fields).map(([k, v]) => k + ": " + v).join(", ") : ""), run });
  }
  async function type(id, text, submit, who) {
    const el = element(id);
    if (el.kind !== "field" && el.kind !== "select") throw Error("That element isn't a text field.");
    if (el.sensitive) throw Error("That's a password, card or code field. Ask the user to fill it in the Agent browser window themselves.");
    text = String(text ?? "").slice(0, 2000);
    const run = () => fill(id, text, submit);
    // Typing a search into a search box and pressing Enter is a read; submitting other forms can change something.
    const search = /search|query|find|^q$/i.test(el.label + " " + (el.type || ""));
    if (!submit || search) return run();
    return guarded({ who, tool: "submit_form", args: { page: lastSnapshot.url, field: el.label, text }, describe: "Type into “" + el.label + "” and submit on " + lastSnapshot.url, run });
  }
  async function fill(id, text, submit) {
    {
      const ok = await act("(() => { const e = " + target(id) + "; if (!e) return false; e.focus(); if (e.isContentEditable) e.textContent = " + JSON.stringify(text) + "; else if (e.tagName === 'SELECT') { const want = " + JSON.stringify(text.trim().toLowerCase()) + "; const o = [...e.options].find((o) => o.text.trim().toLowerCase() === want || o.value.toLowerCase() === want) || [...e.options].find((o) => o.text.toLowerCase().includes(want)); if (!o) return 'no-option'; e.value = o.value; } else { const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value')?.set; set ? set.call(e, " + JSON.stringify(text) + ") : (e.value = " + JSON.stringify(text) + "); } e.dispatchEvent(new Event('input', {bubbles:true})); e.dispatchEvent(new Event('change', {bubbles:true})); " +
        (submit ? "if (e.form) { e.form.requestSubmit ? e.form.requestSubmit() : e.form.submit(); } else e.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}));" : "") + " return true; })()");
      if (ok === "no-option") throw Error("That dropdown has no option like that. Choose one of the options it lists.");
      if (!ok) throw Error("That field is gone. Read the page again.");
      await settle(submit ? 400 : 60);
      return view(await snapshot());
    }
  }

  // Sign in with a login from the vault: the app types it into this page's form; the model never sees it.
  async function fillLogin() {
    const w = ensure(); const url = w.webContents.getURL();
    const login = await vault?.loginFor(url);
    if (!login) throw Error("There's no saved login for " + (() => { try { return new URL(url).origin; } catch { return "this page"; } })() + ". The user can add one in Settings → Vault, or sign in themselves in the Agent browser window.");
    const filled = await act("(() => { const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; };" +
      " const pw = [...document.querySelectorAll('input[type=password]')].find(vis); if (!pw) return 'nopw';" +
      " const fields = [...(pw.form || document).querySelectorAll('input')].filter((e) => vis(e) && /^(text|email|tel|)$/.test(e.type) && !/search/i.test(e.name + e.id));" +
      " const user = fields.filter((e) => e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING).pop() || fields[0];" +
      " const put = (e, v) => { e.setAttribute('data-agoragentic-vault', ''); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; e.focus(); set.call(e, v); e.dispatchEvent(new Event('input', {bubbles:true})); e.dispatchEvent(new Event('change', {bubbles:true})); };" +
      " if (user) put(user, " + JSON.stringify(login.username) + "); put(pw, " + JSON.stringify(login.password) + "); return user ? 'both' : 'pw'; })()");
    if (filled === "nopw") throw Error("There's no password field on this page. Open the sign-in page first.");
    return { filled: true, site: login.origin, message: "Filled the saved login for " + login.origin + ". Now press the sign-in button." };
  }

  // Tools for an agent's turn.
  function tools(who) {
    return [
      { wire: "browser_open", label: "Browser · open", description: "Open a web page in your own browser and read it, including pages on this computer the user gives you. Returns the page text and numbered elements (links, buttons, fields); follow links to find what you need.", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] }, execute: (a) => open(a.url) },
      { wire: "browser_read", label: "Browser · read", description: "Read the current page again: its text and numbered elements.", parameters: { type: "object", properties: {} }, execute: async () => view(await snapshot()) },
      { wire: "browser_click", label: "Browser · click", description: "Click a numbered element. Links run right away; buttons that change something (submit, buy, send, delete…) run only if the user asked for that, otherwise they wait for approval.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, execute: (a) => click(a.id, who) },
      { wire: "browser_type", label: "Browser · type", description: "Type into a numbered field, or choose a dropdown option by passing its text; set submit to press Enter. Never for passwords, card numbers or codes: the user types those.", parameters: { type: "object", properties: { id: { type: "string" }, text: { type: "string" }, submit: { type: "boolean" } }, required: ["id", "text"] }, execute: (a) => type(a.id, a.text, a.submit === true, who) },
      { wire: "browser_sign_in", label: "Browser · sign in", description: "Fill this page's sign-in form with the user's saved login for this exact site (from their vault). You never see the login. Then click the sign-in button.", parameters: { type: "object", properties: {} },
        execute: async () => guarded({ who, tool: "sign_in", args: { page: ensure().webContents.getURL() }, describe: "Sign in with your saved login on " + ensure().webContents.getURL(), run: fillLogin }) },
      { wire: "browser_back", label: "Browser · back", description: "Go back one page.", parameters: { type: "object", properties: {} }, execute: async () => { if (visited.length < 2) throw Error("There's no earlier page."); visited.pop(); const prev = visited.pop(); await ensure().loadURL(prev).catch((e) => { if (!/ERR_ABORTED/.test(e.message)) throw e; }); await settle(); return view(await snapshot()); } },
    ];
  }

  // An approved step from the card: it runs only if the browser is still on the same page with the same element.
  async function runApproved(tool, args) {
    if (tool === "sign_in" ? ensure().webContents.getURL() !== args.page : (!lastSnapshot || lastSnapshot.url !== args.page)) throw Error("The browser has moved on from that page. Ask the agent to try again.");
    const fresh = await snapshot();
    if (tool === "click") { const el = fresh.elements.find((e) => e.label === args.button); if (!el) throw Error("That button is no longer on the page."); if (args.form && JSON.stringify(el.form || {}) !== JSON.stringify(args.form)) throw Error("The form changed after you approved it, so nothing was sent. Ask the agent to try again."); await act("(() => { const e = " + target(el.id) + "; e?.click(); })()"); }
    else if (tool === "sign_in") { const out = await fillLogin(); return out.message; }
    else if (tool === "submit_form") { const el = fresh.elements.find((e) => e.kind === "field" && e.label === args.field && !e.sensitive); if (!el) throw Error("That field is no longer on the page."); lastSnapshot = fresh; const after = await fill(el.id, String(args.text ?? ""), true); return "Submitted. Now on " + after.title + " (" + after.url + ")."; }
    else throw Error("Unknown browser step.");
    await settle();
    const after = await snapshot();
    return "Done. Now on " + after.title + " (" + after.url + ").";
  }

  async function rpc(action) {
    if (action === "status") return status();
    if (action === "show") { const w = ensure(); if (!w.webContents.getURL()) await w.loadURL("about:blank"); w.show(); w.focus(); return status(); }
    if (action === "hide") { if (win && !win.isDestroyed()) win.hide(); return status(); }
    if (action === "close") { if (win && !win.isDestroyed()) win.close(); return { open: false }; }
    if (action === "clearData") { await session.fromPartition(PARTITION).clearStorageData(); return status(); }
    throw Error("Unknown browser action.");
  }
  return { tools, rpc, runApproved, status, close: () => { if (win && !win.isDestroyed()) win.destroy(); } };
}

module.exports = { createAgentBrowser, CHANGES, PARTITION, SNAPSHOT_FOR_TESTS: SNAPSHOT };
