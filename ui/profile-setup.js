// Prime's setup cards (Linger's AnotherMe opening): connect one work account, then share links or files.
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const button = (text, run, cls = "btn") => {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = run;
  return b;
};
const LABELS = { gmail: "Gmail", outlook: "Outlook", googlecalendar: "Google Calendar", github: "GitHub", notion: "Notion" };

export function appendProfileSetupCard(article, app, message) {
  if (typeof app.profileSetup !== "function") return;
  const card = el("div", "profile-setup-card");
  card.dataset.setup = message.setup;
  article.append(card);
  if (message.setupResult) { card.append(el("p", "profile-setup-result", "✓ " + message.setupResult)); return; }
  const status = el("p", "status"); status.setAttribute("role", "status");
  let timer = null, drawn = false, disposed = false, renderRevision = 0, unsubscribe = null;
  card.append(status);
  const fail = (e) => { status.textContent = e.message; };
  async function render() {
    const revision = ++renderRevision;
    clearTimeout(timer);
    if (disposed || !card.isConnected) { disposed = true; unsubscribe?.(); return; }
    // The chat attaches the message after this card is built, so only a later refresh stops when it is gone.
    if (drawn && !card.isConnected) return;
    drawn = true;
    let st;
    try { st = await app.profileSetup("status"); } catch (e) { return fail(e); }
    if (revision !== renderRevision || disposed || !card.isConnected) return;
    const direct = {};
    if (typeof app.accounts === "function") {
      for (const provider of ["google", "github"]) {
        try { direct[provider] = await app.accounts("status", { provider }); } catch { direct[provider] = null; }
      }
    }
    if (revision !== renderRevision || disposed || !card.isConnected) return;
    if (st.stage !== message.setup) { card.replaceChildren(el("p", "profile-setup-result", "✓ " + ((message.setup === "apps" ? st.appsResult : st.sourcesResult) || "Answered"))); return; }
    const body = el("div", "profile-setup-body");
    if (message.setup === "apps") {
      const live = new Map((st.connected || []).map((c) => [c.id, { ...c, status: c.status || "connected", connected: c.connected !== false }]));
      const mergeDirect = (provider, ids) => {
        const snapshot = direct[provider];
        if (!snapshot) {
          if (provider === "google") for (const id of ids) live.delete(id);
          return;
        }
        for (const id of ids) {
          let status = snapshot.status;
          if (provider === "google") {
            // Ignore legacy managed rows and stale setup snapshots after a grant changes.
            live.delete(id);
            if (snapshot.connected && Array.isArray(snapshot.googleServices) && snapshot.googleServices.includes(id)) status = "connected";
            else if (status !== "pending" && status !== "error") continue;
          }
          if (["connected", "pending", "error"].includes(status))
            live.set(id, { id, label: LABELS[id] || id, status, error: snapshot.error || null, direct: provider, canLearn: false });
        }
      };
      mergeDirect("google", ["gmail", "googlecalendar"]);
      mergeDirect("github", ["github"]);
      const connected = new Set([...live].filter(([, item]) => item.status === "connected" || item.connected === true).map(([id]) => id));
      const row = (ids) => {
        const list = el("div", "profile-setup-apps");
        for (const id of ids) {
          const current = live.get(id), isConnected = connected.has(id), pending = current?.status === "pending" || current?.status === "authorizing";
          const viewerOnly = current?.direct === "google" || (st.viewerOnlyApps || []).includes(id);
          const item = el("div", "profile-setup-app" + (isConnected ? " is-connected" : pending ? " is-pending" : ""));
          item.append(el("strong", "", LABELS[id] || id));
          if (isConnected) item.append(el("span", "mcp-state is-ok", viewerOnly ? "Connected · viewer only" : "Connected"));
          else if (pending) item.append(el("span", "mcp-state", "Connecting…"));
          else {
            if (current?.error) item.append(el("span", "mcp-state is-error", "Connection failed — retry"));
            item.append(button(current?.error ? "Retry" : "Connect", async (event) => {
            event.currentTarget.disabled = true;
            status.textContent = "Opening " + (LABELS[id] || id) + "…";
            try {
              const directProvider = id === "gmail" || id === "googlecalendar" ? "google" : id === "github" ? "github" : null;
              if (directProvider === "google" && !direct.google?.configured) {
                status.textContent = "Google sign-in is unavailable. Check Google setup in Connections.";
                app.openConnections?.();
                return;
              }
              if (directProvider && typeof app.accounts === "function" && direct[directProvider]?.configured) await app.accounts("connect", directProvider === "google" ? { provider: "google", googleService: id } : { provider: directProvider });
              else {
                const snap = await app.managed("snapshot");
                if (!snap.configured) { status.textContent = "Add your Composio key in Connections first, then connect here."; app.openConnections?.(); return; }
                await app.managed("connect", { provider: id });
              }
              status.textContent = "Finish signing in in your browser. This card updates when it's connected.";
            } catch (e) { fail(e); event.currentTarget.disabled = false; }
            }));
          }
          if (viewerOnly) item.append(el("p", "muted", "Read-only Workspace view; not used for profile learning."));
          if (current?.error && !isConnected && !pending) item.append(el("p", "status error", current.error));
          list.append(item);
        }
        return list;
      };
      body.append(row(st.apps), el("p", "muted", "More options"), row(st.moreApps));
      const actions = el("div", "agent-card-actions");
      const done = button("Done", async () => { done.disabled = true; try { await app.profileSetup("apps", { decision: "done" }); await render(); } catch (e) { fail(e); done.disabled = false; } }, "btn primary");
      done.disabled = connected.size === 0;
      actions.append(done, button("Skip for now", async () => { try { await app.profileSetup("apps", { decision: "skipped" }); await render(); } catch (e) { fail(e); } }));
      body.append(actions);
      timer = setTimeout(render, 4000);
    } else {
      const links = el("ul", "profile-setup-list");
      for (const l of st.links || []) links.append(el("li", "", "🔗 " + (l.title || l.url)));
      for (const f of st.files || []) links.append(el("li", "", "📄 " + f.title));
      const input = Object.assign(el("input"), { type: "url", placeholder: "https://your-site.com", maxLength: 2048 });
      input.setAttribute("aria-label", "Website or portfolio link");
      const add = button("Add link", async () => {
        add.disabled = true; status.textContent = "Reading the page…";
        try { await app.profileSetup("addLink", { url: input.value.trim() }); status.textContent = ""; await render(); } catch (e) { fail(e); add.disabled = false; }
      });
      input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); add.click(); } };
      const linkRow = el("div", "profile-setup-link"); linkRow.append(input, add);
      const files = button("Upload resume or work samples", async () => { try { await app.profileSetup("addFile"); await render(); } catch (e) { fail(e); } });
      const shared = (st.links || []).length + (st.files || []).length;
      const actions = el("div", "agent-card-actions");
      actions.append(button("That's all", async () => { try { await app.profileSetup("sources", { decision: "done" }); await render(); } catch (e) { fail(e); } }, "btn primary"),
        button(shared ? "Skip the rest" : "Skip", async () => { try { await app.profileSetup("sources", { decision: "skipped" }); await render(); } catch (e) { fail(e); } }));
      body.append(links, linkRow, files, el("p", "muted", "Up to " + st.maxLinks + " links and " + st.maxFiles + " files. Everything stays on this computer."), actions);
    }
    card.replaceChildren(body, status);
  }
  if (typeof app.onState === "function") unsubscribe = app.onState(() => { void render(); });
  setTimeout(() => void render(), 0);
}
