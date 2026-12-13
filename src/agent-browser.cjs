"use strict";
const { createHash } = require("node:crypto");

// The default partition is retained for backwards compatibility. Personal
// agents receive their own persistent Chromium partition and BrowserWindow.
const PARTITION = "persist:agoragentic-agent-browser";
const MAX_TEXT = 6000,
  MAX_ELEMENTS = 60;
const CHANGES =
  /\b(buy|purchase|order|checkout|check out|pay|place|submit|send|post|publish|share|delete|remove|cancel|unsubscribe|subscribe|confirm|book|reserve|sign up|register|apply|transfer|accept|agree|save|update|upload|reply|comment|follow|invite|donate|vote)\b/i;
const clean = (v, n) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
const keyFor = (who) => {
  const id = typeof who === "string" ? who : who?.agentId;
  return id ? `agent:${String(id)}` : "default";
};
const partitionFor = (key) =>
  key === "default"
    ? PARTITION
    : `${PARTITION}-${createHash("sha256").update(key).digest("hex").slice(0, 20)}`;

const SNAPSHOT = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none"; };
  const label = (e) => (e.getAttribute("aria-label") || e.innerText || e.value || e.placeholder || e.title || e.name || e.alt || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const sensitive = (e) => e.type === "password" || /cc-|one-time-code|credit|card|cvc|cvv/i.test((e.autocomplete || "") + " " + (e.name || "") + " " + (e.id || ""));
  const formValues = (f) => { const o = {}; if (!f) return o; for (const x of f.elements) { if (!x.name || x.type === "hidden" || x.type === "submit" || x.tagName === "BUTTON" || sensitive(x)) continue; o[label(x) || x.name] = (x.tagName === "SELECT" ? x.selectedOptions[0]?.text || x.value : String(x.value || "")).slice(0, 120); } return o; };
  let n = 0; const items = []; document.querySelectorAll("[data-agoragentic-id]").forEach((e) => e.removeAttribute("data-agoragentic-id"));
  for (const e of document.querySelectorAll("a[href], button, input, select, textarea, [role=button], [role=link], [contenteditable=true]")) {
    if (!vis(e) || e.disabled || items.length >= ${MAX_ELEMENTS}) continue; const id = String(++n); e.setAttribute("data-agoragentic-id", id); const tag = e.tagName.toLowerCase();
    const kind = tag === "a" || e.getAttribute("role") === "link" ? "link" : tag === "input" || tag === "textarea" || e.isContentEditable ? "field" : tag === "select" ? "select" : "button";
    items.push({ id, kind, label: label(e), type: e.type || null, href: tag === "a" ? e.href : null, submits: kind === "button" && !!e.form && (e.type === "submit" || e.tagName === "INPUT"), getForm: kind === "button" && !!e.form && (e.form.getAttribute("method") || "get").toLowerCase() === "get", form: kind === "button" && e.form ? formValues(e.form) : undefined, options: kind === "select" ? [...e.options].slice(0, 30).map((o) => o.text.trim().slice(0, 60)) : undefined, ...(kind === "select" ? { value: e.selectedOptions[0]?.text || "" } : {}), sensitive: kind === "field" && sensitive(e), value: kind === "field" && !sensitive(e) && !e.hasAttribute("data-agoragentic-vault") ? String(e.value || "").slice(0, 60) : undefined });
  }
  return { url: location.href, title: document.title, text: (document.body?.innerText || "").replace(/\\n{3,}/g, "\\n\\n").slice(0, ${MAX_TEXT}), elements: items };
})()`;

function createAgentBrowser({
  BrowserWindow,
  session,
  trustCheck,
  queueApproval,
  runAuthorized = (_request, work) => work({ markDispatched() {} }),
  heldApproval = () => null,
  allowed = () => true,
  withdrawApproval = () => {},
  onChange = () => {},
  record = () => {},
  vault = null,
  riskFork = null,
}) {
  const contexts = new Map();
  async function authorizeBrowser({ tool, args, who, approvalId }) {
    if (!riskFork) return;
    await riskFork.authorize({
      route: "browser.action",
      tool,
      args: { ...(args || {}), agentId: who?.agentId },
      identity: {
        agentId: who?.agentId,
        conversationId: who?.conversationId,
        runId: who?.runId,
        approvalId,
      },
    });
  }
  const mayUseBrowser = (agentId) => {
    if (agentId && !allowed(agentId)) throw Error("This agent is no longer allowed to use the browser.");
  };
  function status() {
    const agents = [...contexts.values()]
      .filter((c) => c.win && !c.win.isDestroyed())
      .map((c) => ({
        agentId: c.agentId,
        agentName: c.agentName,
        open: true,
        visible: c.win.isVisible(),
        control: c.control,
        controlEpoch:c.controlEpoch, windowId:c.win.id,
        url: c.win.webContents.getURL(),
        title: c.win.webContents.getTitle(),
      }));
    const d = agents.find((a) => a.agentId === null) || {
      open: false,
      control: "agent",
    };
    return { ...d, agents };
  }
  const notify = () => onChange(status());
  function ensure(whoOrKey = "default") {
    const key =
      typeof whoOrKey === "string" &&
      (whoOrKey === "default" || whoOrKey.startsWith("agent:"))
        ? whoOrKey
        : keyFor(whoOrKey);
    let c = contexts.get(key);
    if (c?.win && !c.win.isDestroyed()) return c;
    const meta = typeof whoOrKey === "object" ? whoOrKey : {};
    const part = partitionFor(key);
    const ses = session.fromPartition(part);
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.on?.("will-download", (event) => event.preventDefault());
    const win = new BrowserWindow({
      width: 1180,
      height: 820,
      show: false,
      title: meta.agentName
        ? `Agent browser · ${meta.agentName}`
        : "Agent browser",
      autoHideMenuBar: true,
      webPreferences: {
        partition: part,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
      },
    });
    c = {
      key,
      agentId: key === "default" ? null : String(meta.agentId || key.slice(6)),
      agentName: meta.agentName || (key === "default" ? "Desktop" : "Agent"),
      win,
      lastSnapshot: null,
      visited: [],
      held: new Map(),
      control: "agent",
      controlEpoch: 0,
      pageEpoch: 0,
    };
    contexts.set(key, c);
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void win.loadURL(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (e, url) => {
      if (!/^https?:/i.test(url)) e.preventDefault();
    });
    const changed = () => notify();
    const navigated = () => {
      c.pageEpoch++;
      c.lastSnapshot = null;
      notify();
    };
    win.webContents.on("did-navigate", (_e, url) => {
      if (c.visited.at(-1) !== url) c.visited = [...c.visited, url].slice(-30);
    });
    win.webContents.on("did-navigate", navigated);
    win.webContents.on("did-navigate-in-page", navigated);
    win.webContents.on("page-title-updated", changed);
    win.on("closed", () => {
      contexts.delete(key);
      notify();
    });
    return c;
  }
  const ensureFor = (who) => ensure(who || "default");
  const requireSnapshot = (c, expected = c.lastSnapshot) => {
    if (!expected || c.lastSnapshot !== expected || c.snapshotPageEpoch !== c.pageEpoch ||
        c.win.webContents.getURL() !== expected.url)
      throw Error("The browser page changed. Read the page again before acting.");
    return expected;
  };
  const browserIdentity = (who, tool, args = {}) => {
    const c = ensureFor(who);
    const page = c.win.webContents.getURL() || "";
    const context = { page };
    if (tool === "browser_open") return { ...context, target: clean(args.url, 2048) };
    if (tool === "browser_click" || tool === "browser_type") {
      requireSnapshot(c);
      const id = String(args.id ?? "");
      const element = c.lastSnapshot?.elements.find((item) => item.id === id);
      return {
        ...context,
        elementId: id,
        elementLabel: element?.label || "",
        elementKind: element?.kind || "",
        elementHref: element?.href || null,
      };
    }
    return context;
  };
  const canAgentAct = (c, epoch = c.controlEpoch) => {
    if (c.control === "user")
      throw Error(
        "The user has taken over this browser. Ask them to return control before continuing.",
      );
    if (epoch !== c.controlEpoch)
      throw Error(
        "Browser control changed while this step was running. Read the page again before continuing.",
      );
  };
  function settle(c, min = 250, max = 8000, epoch = c.controlEpoch) {
    const wc = c.win.webContents;
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          clearTimeout(cap);
          wc.off("did-stop-loading", finish);
          setTimeout(() => {
            try {
              canAgentAct(c, epoch);
              resolve();
            } catch (e) {
              reject(e);
            }
          }, 150);
        }
      };
      const cap = setTimeout(finish, max);
      wc.on("did-stop-loading", finish);
      setTimeout(() => {
        if (!wc.isLoading()) finish();
      }, min);
    });
  }
  async function snapshot(c, epoch = c.controlEpoch) {
    canAgentAct(c, epoch);
    const pageEpoch = c.pageEpoch;
    const s = await c.win.webContents.executeJavaScriptInIsolatedWorld(999, [
      { code: SNAPSHOT },
    ]);
    canAgentAct(c, epoch);
    if (pageEpoch !== c.pageEpoch || s.url !== c.win.webContents.getURL())
      throw Error("The browser page changed while reading. Read the page again.");
    c.lastSnapshot = s;
    c.snapshotPageEpoch = pageEpoch;
    return s;
  }
  const view = (s) => ({
    url: s.url,
    title: s.title,
    text: s.text,
    elements: s.elements.map(
      ({ id, kind, label, href, type, sensitive, value, options }) => ({
        id,
        kind,
        label,
        ...(options ? { options } : {}),
        ...(href ? { href } : {}),
        ...(type && kind === "field" ? { type } : {}),
        ...(sensitive ? { sensitive: true } : {}),
        ...(value ? { value } : {}),
      }),
    ),
    next: "If the answer isn't on this page, click the link that most likely has it (browser_click with its number) and keep going until you have it.",
  });
  async function open(url, who) {
    const c = ensureFor(who);
    const epoch = c.controlEpoch;
    canAgentAct(c, epoch);
    url = String(url || "").trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url))
      throw Error("Give a full https:// address.");
    // Agent-initiated navigation is an outbound read. Classify and record it
    // before the page load; owner-initiated opens do not carry an agent id.
    if (riskFork && who?.agentId) {
      await riskFork.authorize({
        route: "browser.read",
        tool: "browser_open",
        args: { url },
        identity: { agentId: who.agentId, conversationId: who.conversationId, runId: who.runId },
      });
      // The owner may take control while enforcement is checked.
      canAgentAct(c, epoch);
    }
    await c.win
      .loadURL(url, {
        userAgent: c.win.webContents
          .getUserAgent()
          .replace(/Electron\/\S+\s?/, ""),
      })
      .catch((e) => {
        if (!/ERR_ABORTED/.test(e.message)) throw e;
      });
    await settle(c, 250, 8000, epoch);
    return view(await snapshot(c, epoch));
  }
  const element = (c, id) => {
    requireSnapshot(c);
    const el = c.lastSnapshot?.elements.find((e) => e.id === String(id));
    if (!el)
      throw Error("Read the page first, then use an element number from it.");
    return el;
  };
  async function act(c, code, epoch = c.controlEpoch, beforeDispatch) {
    canAgentAct(c, epoch);
    beforeDispatch?.();
    const result = await c.win.webContents.executeJavaScriptInIsolatedWorld(
      999,
      [{ code }],
    );
    canAgentAct(c, epoch);
    return result;
  }
  const target = (id) =>
    "document.querySelector('[data-agoragentic-id=\"" +
    String(Number(id)) +
    "\"]')";
  async function guarded(c, { who, tool, args, describe, run, signal }) {
    canAgentAct(c);
    signal?.throwIfAborted();
    const approval = { serverId: "builtin:browser", tool, args: { ...args, agentId: who.agentId } };
    const blocked = () => {
      const receiptId = heldApproval(approval);
      return receiptId && { receiptId, effectStatus: "unknown", message: "Check the previous browser approval before repeating this action." };
    };
    const beforeTrust = blocked();
    if (beforeTrust) return beforeTrust;
    const decision = await trustCheck({
      conversationId: who.conversationId,
      agentId: who.agentId,
      agentName: who.agentName,
      app: "Browser",
      tool,
      description: describe,
      args,
      signal,
    }).catch(() => null);
    signal?.throwIfAborted();
    mayUseBrowser(who.agentId);
    const afterTrust = blocked();
    if (afterTrust) return afterTrust;
    const key = [args.page, tool, args.button || args.field || ""].join("\n");
    if (decision?.decision === "allow") {
      if (c.held.has(key)) {
        withdrawApproval(c.held.get(key));
        c.held.delete(key);
      }
      const result = await runAuthorized({ ...approval, serverName: "Browser", agentId: who.agentId,
        agentName: who.agentName, conversationId: who.conversationId, trustQuote: decision.quote },
      async ({ approvalId, markDispatched }) => {
        await authorizeBrowser({ tool, args: approval.args, who, approvalId });
        return run(() => { signal?.throwIfAborted(); mayUseBrowser(who.agentId); markDispatched(); });
      });
      record({
        app: "Browser",
        tool,
        agentName: who.agentName,
        result: "ran",
        detail: "allowed by your request: “" + clean(decision.quote, 120) + "”",
      });
      return result;
    }
    if (c.held.has(key)) withdrawApproval(c.held.get(key));
    const pendingId = queueApproval({
      ...approval,
      serverName: "Browser",
      agentId: who.agentId,
      agentName: who.agentName,
      conversationId: who.conversationId,
      why: decision?.reason || "",
    });
    c.held.set(key, pendingId);
    record({
      app: "Browser",
      tool,
      agentName: who.agentName,
      result: "waiting for approval",
    });
    return {
      needsApproval: true,
      pendingId,
      heldBecause: decision?.reason || "",
      message:
        "This step can change something and the permission check held it. An approval card was added to the conversation.",
    };
  }
  async function click(id, who, signal) {
    const c = ensureFor(who);
    const el = element(c, id);
    const expected = c.lastSnapshot;
    const run = async (beforeDispatch) => {
      requireSnapshot(c, expected);
      const epoch = c.controlEpoch;
      const ok = await act(
        c,
        "(() => { const e = " +
          target(id) +
          "; if (!e) return false; e.scrollIntoView({block:'center'}); e.click(); return true; })()",
        epoch,
        beforeDispatch,
      );
      if (!ok) throw Error("That element is gone. Read the page again.");
      await settle(c, 250, 8000, epoch);
      return view(await snapshot(c, epoch));
    };
    if (
      el.kind === "link" ||
      ((!el.submits || el.getForm) && !CHANGES.test(el.label))
    )
      return run();
    const fields = el.form && Object.keys(el.form).length ? el.form : null;
    return guarded(c, {
      who,
      tool: "click",
      args: {
        page: c.lastSnapshot.url,
        button: el.label,
        ...(fields ? { form: fields } : {}),
      },
      describe: "Press “" + el.label + "” on " + c.lastSnapshot.url,
      run, signal,
    });
  }
  async function fill(c, id, text, submit, expected = c.lastSnapshot, beforeDispatch) {
    requireSnapshot(c, expected);
    const epoch = c.controlEpoch;
    const ok = await act(
      c,
      "(() => { const e = " +
        target(id) +
        "; if (!e) return false; e.focus(); if (e.isContentEditable) e.textContent = " +
        JSON.stringify(text) +
        "; else if (e.tagName === 'SELECT') { const want = " +
        JSON.stringify(text.trim().toLowerCase()) +
        "; const o = [...e.options].find((o) => o.text.trim().toLowerCase() === want || o.value.toLowerCase() === want) || [...e.options].find((o) => o.text.toLowerCase().includes(want)); if (!o) return 'no-option'; e.value = o.value; } else { const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value')?.set; set ? set.call(e, " +
        JSON.stringify(text) +
        ") : (e.value = " +
        JSON.stringify(text) +
        "); } e.dispatchEvent(new Event('input', {bubbles:true})); e.dispatchEvent(new Event('change', {bubbles:true})); " +
        (submit
          ? "if (e.form) { e.form.requestSubmit ? e.form.requestSubmit() : e.form.submit(); } else e.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}));"
          : "") +
        " return true; })()",
      epoch,
      beforeDispatch,
    );
    if (ok === "no-option")
      throw Error("That dropdown has no option like that.");
    if (!ok) throw Error("That field is gone. Read the page again.");
    await settle(c, submit ? 400 : 60, 8000, epoch);
    return view(await snapshot(c, epoch));
  }
  async function type(id, text, submit, who, signal) {
    const c = ensureFor(who);
    const el = element(c, id);
    const expected = c.lastSnapshot;
    if (el.kind !== "field" && el.kind !== "select")
      throw Error("That element isn't a text field.");
    if (el.sensitive)
      throw Error(
        "That's a password, card or code field. Ask the user to fill it in the Agent browser window themselves.",
      );
    text = String(text ?? "").slice(0, 2000);
    const run = (beforeDispatch) => fill(c, id, text, submit, expected, beforeDispatch);
    if (
      !submit ||
      /search|query|find|^q$/i.test(el.label + " " + (el.type || ""))
    )
      return run();
    return guarded(c, {
      who,
      tool: "submit_form",
      args: { page: c.lastSnapshot.url, field: el.label, text },
      describe:
        "Type into “" + el.label + "” and submit on " + c.lastSnapshot.url,
      run, signal,
    });
  }
  async function fillLogin(c, beforeDispatch, epoch = c.controlEpoch) {
    const url = c.win.webContents.getURL();
    const login = await vault?.loginFor(url);
    if (!login)
      throw Error(
        "There's no saved login for this site. Sign in yourself in the Agent browser window.",
      );
    if (c.win.webContents.getURL() !== url)
      throw Error("The sign-in page changed before the saved login could be filled.");
    const filled = await act(
      c,
      "(() => { const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; }; const pw = [...document.querySelectorAll('input[type=password]')].find(vis); if (!pw) return 'nopw'; const fields = [...(pw.form || document).querySelectorAll('input')].filter((e) => vis(e) && /^(text|email|tel|)$/.test(e.type) && !/search/i.test(e.name + e.id)); const user = fields.filter((e) => e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING).pop() || fields[0]; const put = (e, v) => { e.setAttribute('data-agoragentic-vault', ''); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; e.focus(); set.call(e, v); e.dispatchEvent(new Event('input', {bubbles:true})); e.dispatchEvent(new Event('change', {bubbles:true})); }; if (user) put(user, " +
        JSON.stringify(login.username) +
        "); put(pw, " +
        JSON.stringify(login.password) +
        "); return user ? 'both' : 'pw'; })()",
      epoch,
      beforeDispatch,
    );
    if (filled === "nopw")
      throw Error(
        "There's no password field on this page. Open the sign-in page first.",
      );
    return {
      filled: true,
      site: login.origin,
      message: "Filled the saved login. Now press the sign-in button.",
    };
  }
  function tools(who) {
    return [
      {
        wire: "browser_open",
        label: "Browser · open",
        description: "Open a web page in this agent's private browser profile.",
        parameters: {
          type: "object",
          properties: { url: { type: "string" } },
          required: ["url"],
        },
        host: "desktop-browser",
        trustedReadOnly: true,
        identity: (a) => browserIdentity(who, "browser_open", a),
        execute: (a) => open(a.url, who),
      },
      {
        wire: "browser_read",
        label: "Browser · read",
        description: "Read the current page in this agent's private browser.",
        parameters: { type: "object", properties: {} },
        host: "desktop-browser",
        trustedReadOnly: true,
        identity: (a) => browserIdentity(who, "browser_read", a),
        execute: async () => {
          const c = ensureFor(who);
          return view(await snapshot(c));
        },
      },
      {
        wire: "browser_click",
        label: "Browser · click",
        description:
          "Click a numbered element in this agent's private browser; changing actions require approval.",
        parameters: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
        host: "desktop-browser",
        trustedReadOnly: false,
        identity: (a) => browserIdentity(who, "browser_click", a),
        execute: (a, signal) => click(a.id, who, signal),
      },
      {
        wire: "browser_type",
        label: "Browser · type",
        description:
          "Type into a non-sensitive field in this agent's private browser.",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string" },
            text: { type: "string" },
            submit: { type: "boolean" },
          },
          required: ["id", "text"],
        },
        host: "desktop-browser",
        trustedReadOnly: false,
        identity: (a) => browserIdentity(who, "browser_type", a),
        execute: (a, signal) => type(a.id, a.text, a.submit === true, who, signal),
      },
      {
        wire: "browser_sign_in",
        label: "Browser · sign in",
        description:
          "Fill the saved login for this exact site in this agent's private browser.",
        parameters: { type: "object", properties: {} },
        host: "desktop-browser",
        trustedReadOnly: false,
        identity: (a) => browserIdentity(who, "browser_sign_in", a),
        execute: async (_args, signal) => {
          const c = ensureFor(who);
          return guarded(c, {
            who,
            tool: "sign_in",
            args: { page: c.win.webContents.getURL() },
            describe: "Sign in on " + c.win.webContents.getURL(),
            run: (beforeDispatch) => fillLogin(c, beforeDispatch),
            signal,
          });
        },
      },
      {
        wire: "browser_back",
        label: "Browser · back",
        description: "Go back one page in this agent's private browser.",
        parameters: { type: "object", properties: {} },
        host: "desktop-browser",
        trustedReadOnly: false,
        identity: (a) => browserIdentity(who, "browser_back", a),
        execute: async () => {
          const c = ensureFor(who);
          canAgentAct(c);
          if (c.visited.length < 2) throw Error("There's no earlier page.");
          c.visited.pop();
          const prev = c.visited.pop();
          await c.win.loadURL(prev).catch((e) => {
            if (!/ERR_ABORTED/.test(e.message)) throw e;
          });
          await settle(c);
          return view(await snapshot(c));
        },
      },
    ].map(tool => ({ ...tool, execute: (args, signal) => {
      signal?.throwIfAborted();
      mayUseBrowser(who.agentId);
      return tool.execute(args, signal);
    } }));
  }
  async function runApproved(tool, args, who = {}) {
    if (who.approvalId && (args?.agentId || null) !== (who.agentId || null))
      throw Error("The approved browser profile changed.");
    mayUseBrowser(args?.agentId);
    const c = ensure(args?.agentId ? `agent:${args.agentId}` : "default");
    const epoch = c.controlEpoch;
    canAgentAct(c, epoch);
    await authorizeBrowser({ tool, args, who, approvalId: who.approvalId });
    if (
      tool === "sign_in"
        ? c.win.webContents.getURL() !== args.page
        : !c.lastSnapshot || c.lastSnapshot.url !== args.page || c.win.webContents.getURL() !== args.page
    )
      throw Error(
        "The browser has moved on from that page. Ask the agent to try again.",
      );
    const fresh = await snapshot(c, epoch);
    if (fresh.url !== args.page) throw Error("The browser page changed before the approved action.");
    let dispatched = false;
    const beforeDispatch = () => { mayUseBrowser(args?.agentId); dispatched = true; };
    try {
      if (tool === "click") {
        const matches = fresh.elements.filter((e) => e.label === args.button);
        if (matches.length !== 1) throw Error("The approved button is missing or ambiguous on this page.");
        const [el] = matches;
        if (JSON.stringify(el.form || {}) !== JSON.stringify(args.form || {}))
          throw Error("The form changed after you approved it.");
        const clicked = await act(c, "(() => { const e = " + target(el.id) +
          "; if (!e) return false; e.click(); return true; })()", epoch, beforeDispatch);
        if (clicked === false) { dispatched = false; throw Error("That button is no longer on the page."); }
      } else if (tool === "sign_in") {
        return (await fillLogin(c, beforeDispatch, epoch)).message;
      } else if (tool === "submit_form") {
        const matches = fresh.elements.filter(e => e.kind === "field" && e.label === args.field && !e.sensitive);
        if (matches.length !== 1) throw Error("The approved field is missing or ambiguous on this page.");
        await fill(c, matches[0].id, String(args.text ?? ""), true, fresh, beforeDispatch);
        return "Submitted.";
      } else throw Error("Unknown browser step.");
      await settle(c, 250, 8000, epoch);
      const after = await snapshot(c, epoch);
      return "Done. Now on " + after.title + " (" + after.url + ").";
    } catch (error) {
      if (dispatched) throw Object.assign(Error("The browser action may have happened. Inspect the destination before retrying.", { cause: error }), { effectStatus: "unknown" });
      throw error;
    }
  }
  async function rpc(action, payload = {}) {
    if (action === "status") return status();
    const key=payload.agentId ? `agent:${payload.agentId}` : "default";
    if (payload.windowId!=null) {
      const open=contexts.get(key);
      if (!open?.win || open.win.isDestroyed() || open.win.id!==payload.windowId || open.controlEpoch!==payload.controlEpoch)
        throw Error("Browser ownership changed. Reopen the task to continue.");
    }
    const c = ensure(key);
    if (action === "show") {
      if (!c.win.webContents.getURL()) await c.win.loadURL("about:blank");
      c.win.show();
      c.win.focus();
      notify();
      return status();
    }
    if (action === "hide") {
      if (c.win && !c.win.isDestroyed()) c.win.hide();
      notify();
      return status();
    }
    if (action === "takeover") {
      c.control = "user";
      c.controlEpoch++;
      c.win.show();
      c.win.focus();
      notify();
      return status();
    }
    if (action === "returnControl") {
      c.control = "agent";
      c.controlEpoch++;
      notify();
      return status();
    }
    if (action === "close") {
      if (c.win && !c.win.isDestroyed()) c.win.close();
      return status();
    }
    if (action === "clearData") {
      await session.fromPartition(partitionFor(c.key)).clearStorageData();
      return status();
    }
    throw Error("Unknown browser action.");
  }
  return {
    tools,
    rpc,
    runApproved,
    status,
    close: () => {
      for (const c of contexts.values())
        if (c.win && !c.win.isDestroyed()) c.win.destroy();
      contexts.clear();
    },
  };
}

module.exports = {
  createAgentBrowser,
  CHANGES,
  PARTITION,
  partitionFor,
  keyFor,
  SNAPSHOT_FOR_TESTS: SNAPSHOT,
};
