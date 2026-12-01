// Agoragentic tools → Project context (ECF Core): compile each project into source-preserving context and ask it
// questions with file citations. Agents use the same thing through "Ask about your projects".
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const btn = (text, cls, run) => { const b = el("button", cls, text); b.type = "button"; b.onclick = run; return b; };

export async function mountProjectContext(host, app) {
  if (typeof app.projectContext !== "function") return;
  const panel = el("section", "panel stack project-context");
  panel.append(el("h2", "", "Project context (ECF Core)"), el("p", "muted", "Compile a project into context agents can cite: files, code symbols and a policy that keeps secrets, keys and local databases out. Saved in Desktop's data folder; your project isn't changed. Turn on \"Ask about your projects\" for an agent to let it use this."));
  const list = el("div", "project-context-list");
  const status = el("p", "status"); status.setAttribute("role", "status");
  panel.append(list, status);
  host.append(panel);
  async function draw() {
    let rows;
    try { rows = await app.projectContext("list"); } catch (e) { status.textContent = e.message; return; }
    list.replaceChildren();
    if (!rows.length) { list.append(el("p", "muted", "No projects yet. Import one from Projects & agents.")); return; }
    for (const r of rows) {
      const row = el("div", "project-context-row");
      const words = el("div");
      words.append(el("strong", "", r.name), el("small", "muted", r.context ? " · compiled " + new Date(r.context.compiledAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) + " · " + r.context.sources + " sources, " + r.context.symbols + " code symbols, " + r.context.blocked + " blocked by policy" : r.hasFolder ? " · not compiled yet" : " · no local folder"));
      const compile = btn(r.context ? "Recompile" : "Compile", "btn", async () => { compile.disabled = true; compile.setAttribute("aria-busy", "true"); try { await app.projectContext("compile", { id: r.id }); await draw(); } catch (e) { status.textContent = e.message; compile.disabled = false; compile.removeAttribute("aria-busy"); } });
      compile.disabled = !r.hasFolder;
      row.append(words, compile);
      if (r.context) {
        const ask = el("form", "project-context-ask");
        const q = Object.assign(el("input"), { placeholder: "Ask " + r.name + "… e.g. where is the login handled?", maxLength: 400 }); q.setAttribute("aria-label", "Question about " + r.name);
        const go = el("button", "btn ghost", "Ask"); go.type = "submit";
        const out = el("ol", "project-context-results");
        ask.append(q, go);
        ask.onsubmit = async (e) => {
          e.preventDefault(); if (!q.value.trim()) return;
          go.disabled = true;
          try {
            const a = await app.projectContext("ask", { id: r.id, query: q.value.trim() });
            out.replaceChildren(...(a.results.length ? a.results.map((x) => { const li = el("li"); li.append(el("strong", "", x.path || x.source || "source"), el("small", "muted", x.symbols ? " · " + x.symbols.slice(0, 6).join(", ") : ""), el("p", "muted", x.excerpt.slice(0, 260))); return li; }) : [el("li", "muted", "Nothing in this project matches.")]));
          } catch (err) { status.textContent = err.message; }
          go.disabled = false;
        };
        row.append(ask, out);
      }
      list.append(row);
    }
  }
  await draw();
}
