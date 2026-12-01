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
  let timer = null, drawn = false;
  card.append(status);
  const fail = (e) => { status.textContent = e.message; };
  async function render() {
    clearTimeout(timer);
    // The chat attaches the message after this card is built, so only a later refresh stops when it is gone.
    if (drawn && !card.isConnected) return;
    drawn = true;
    let st;
    try { st = await app.profileSetup("status"); } catch (e) { return fail(e); }
    if (st.stage !== message.setup) { card.replaceChildren(el("p", "profile-setup-result", "✓ " + ((message.setup === "apps" ? st.appsResult : st.sourcesResult) || "Answered"))); return; }
    const body = el("div", "profile-setup-body");
    if (message.setup === "apps") {
      const connected = new Set(st.connected.map((c) => c.id));
      const row = (ids) => {
        const list = el("div", "profile-setup-apps");
        for (const id of ids) {
          const item = el("div", "profile-setup-app" + (connected.has(id) ? " is-connected" : ""));
          item.append(el("strong", "", LABELS[id] || id));
          if (connected.has(id)) item.append(el("span", "mcp-state is-ok", "Connected"));
          else item.append(button("Connect", async () => {
            status.textContent = "Opening " + (LABELS[id] || id) + "…";
            try {
              const snap = await app.managed("snapshot");
              if (!snap.configured) { status.textContent = "Add your Composio key in Connections first, then connect here."; app.openConnections?.(); return; }
              await app.managed("connect", { provider: id });
              status.textContent = "Finish signing in in your browser. This card updates when it's connected.";
            } catch (e) { fail(e); }
          }));
          list.append(item);
        }
        return list;
      };
      body.append(row(st.apps), el("p", "muted", "More options"), row(st.moreApps));
      const actions = el("div", "agent-card-actions");
      const done = button("Done", async () => { done.disabled = true; try { await app.profileSetup("apps", { decision: "done" }); await render(); } catch (e) { fail(e); done.disabled = false; } }, "btn primary");
      done.disabled = !connected.size;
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
  setTimeout(() => void render(), 0);
}
