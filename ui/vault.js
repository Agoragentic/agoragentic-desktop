// Settings → Vault (Nod): logins for exact sites. The app types them into the Agent browser's sign-in form itself;
// agents and models never see them. Cards and one-time codes aren't stored.
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const btn = (text, cls, run) => { const b = el("button", cls, text); b.type = "button"; b.onclick = run; return b; };

export async function mountVault(host, app) {
  if (typeof app.vault !== "function") { host.append(el("p", "muted", "The vault is unavailable here.")); return; }
  const card = el("div", "settings-card vault-card");
  const status = el("p", "status"); status.setAttribute("role", "status");
  host.append(card);
  let data;
  function draw() {
    card.replaceChildren(el("p", "muted", "Save a login for one exact site. When an agent signs in there in its own browser, the app fills the form itself: the agent and the model never see your username or password, and a look-alike address gets nothing. Cards and one-time codes aren't stored; you type those in the Agent browser window."));
    const list = el("div", "vault-list");
    if (!data.logins.length) list.append(el("p", "muted", "No saved logins."));
    for (const x of data.logins) {
      const row = el("div", "settings-kv vault-row");
      const words = el("div");
      words.append(el("strong", "", x.label || new URL(x.origin).host), el("small", "muted", " " + x.origin + " · " + x.username + (x.lastUsed ? " · last used " + new Date(x.lastUsed).toLocaleDateString() : "")));
      row.append(words, btn("Remove", "btn ghost", async () => { try { data = await app.vault("remove", { id: x.id }); draw(); } catch (e) { status.textContent = e.message; } }));
      list.append(row);
    }
    const form = el("form", "vault-form");
    const site = Object.assign(el("input"), { type: "url", placeholder: "https://example.com", required: true, autocomplete: "off" }); site.setAttribute("aria-label", "Site address");
    const user = Object.assign(el("input"), { type: "text", placeholder: "Username or email", required: true, autocomplete: "off" }); user.setAttribute("aria-label", "Username or email");
    const pass = Object.assign(el("input"), { type: "password", placeholder: "Password", required: true, autocomplete: "new-password" }); pass.setAttribute("aria-label", "Password");
    const save = el("button", "btn primary", "Save login"); save.type = "submit";
    form.append(site, user, pass, save);
    form.onsubmit = async (e) => {
      e.preventDefault(); save.disabled = true;
      try { data = await app.vault("add", { site: site.value, username: user.value, password: pass.value }); pass.value = ""; status.textContent = "Saved, encrypted for this Windows account."; draw(); }
      catch (err) { status.textContent = err.message; save.disabled = false; }
    };
    card.append(list, el("h3", "", "Add a login"), form, status);
  }
  try { data = await app.vault("list"); draw(); } catch (e) { card.append(el("p", "status", e.message)); }
}
