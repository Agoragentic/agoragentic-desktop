// Web search: which backends agents can search with, as in Linger's Connected apps page.
// DuckDuckGo works with no key; the others use your own API key, stored encrypted.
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

export async function mountWebSearch(root, app) {
  const section = el("section", "web-search");
  section.setAttribute("aria-labelledby", "web-search-title");
  root.append(section);
  const status = el("p", "agents-status");
  status.setAttribute("role", "status");
  async function render(editing) {
    const snap = await app.webSearch("snapshot");
    section.replaceChildren();
    const h = el("h2", "", "Web search"); h.id = "web-search-title";
    const first = snap.backends.find((b) => b.id === snap.order[0]);
    section.append(h, el("p", "muted", "Agents search the web with the first ready backend, in this order: " + snap.order.map((id) => snap.backends.find((b) => b.id === id).name).join(", ") + ". Page reads start on this computer unless you select an external reader. Now searching with " + first.name + "."), status);
    const reader = snap.reader;
    if (reader?.supported) {
      const card = el("article", "web-search-card" + (reader.enabled ? " is-ready" : ""));
      const title = el("div", "mcp-card-top");
      const ready = reader.installed && reader.enabled;
      const label = ready ? (reader.limit ? "Automatic" : "Waiting for memory") : reader.enabled ? "Download needed" : "Off";
      title.append(el("strong", "", "JavaScript pages · Obscura"), el("span", "mcp-state " + (ready ? "is-ok" : "is-off"), label));
      card.append(title, el("p", "muted", "For public HTTPS pages that show only a loading screen, Desktop can open the page again and run its scripts locally. Sites can load additional resources. Your saved logins stay separate."));
      card.append(el("p", "muted", "Game Mode limits automatic reads to one at a time. Turning this off keeps the download."));
      const change = button(ready ? "Turn off" : reader.installed ? "Enable automatic reading" : "Download and enable (≈44 MB)", async () => {
        change.disabled = true;
        status.textContent = ready ? "Turning off…" : "Checking Obscura " + reader.version + "…";
        try {
          await app.webSearch("obscura", { enabled: !ready });
          await render();
          status.textContent = ready ? "Obscura is off." : "Obscura is ready for automatic reads.";
        } catch (error) {
          change.disabled = false;
          status.textContent = error.message;
        }
      });
      const actions = el("div", "agent-card-actions");
      actions.append(change);
      if (reader.enabled && !reader.installed) actions.append(button("Turn off", async () => {
        try { await app.webSearch("obscura", { enabled: false }); await render(); }
        catch (error) { status.textContent = error.message; }
      }));
      card.append(actions);
      section.append(card);
    }
    const grid = el("div", "web-search-grid");
    for (const b of snap.backends) {
      const card = el("article", "web-search-card" + (b.ready ? " is-ready" : ""));
      card.dataset.backend = b.id;
      const top = el("div", "mcp-card-top");
      const name = el("div");
      name.append(el("strong", "", b.name), el("span", "muted", b.description));
      top.append(name, el("span", "mcp-state " + (b.ready ? "is-ok" : "is-off"), b.keyless ? "Ready, no key" : b.hasKey ? "Key saved" : "Needs a key"));
      card.append(top, el("p", "muted", b.freeTier));
      const actions = el("div", "agent-card-actions");
      if (!b.keyless) {
        if (editing === b.id) {
          const key = Object.assign(el("input"), { type: "password", placeholder: b.name + " API key", autocomplete: "off" });
          key.setAttribute("aria-label", b.name + " API key");
          const save = button("Save", async () => {
            status.textContent = "";
            try { await app.webSearch("setKey", { backend: b.id, key: key.value }); const t = await app.webSearch("test", { backend: b.id }); await render(); status.textContent = b.name + " works: " + t.results.length + " results for a test search."; }
            catch (e) { await render(); status.textContent = e.message; }
          }, "btn primary");
          actions.append(key, save, button("Cancel", () => render()));
          queueMicrotask(() => key.focus());
        } else {
          actions.append(button(b.hasKey ? "Replace key" : "Add key", () => render(b.id), "btn"), button("Get a key", () => app.webSearch("openKeyPage", { backend: b.id }), "btn ghost"));
          if (b.hasKey) actions.append(button("Remove", async () => { await app.webSearch("removeKey", { backend: b.id }); await render(); }, "btn ghost"));
        }
      } else actions.append(button("Try it", async () => {
        status.textContent = "";
        try { const t = await app.webSearch("test", { backend: b.id }); status.textContent = b.name + " works: " + t.results.length + " results for a test search."; } catch (e) { status.textContent = e.message; }
      }));
      card.append(actions);
      grid.append(card);
    }
    section.append(grid);
  }
  await render();
}
