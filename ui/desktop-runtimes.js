const el = (tag, cls, text) => {
  const item = document.createElement(tag);
  item.className = cls || "";
  if (text !== undefined) item.textContent = text;
  return item;
};
function button(text, fn) {
  const b = el("button", "btn", text);
  b.type = "button";
  b.onclick = async () => { b.disabled = true; try { await fn(); } finally { b.disabled = false; } };
  return b;
}
export async function mountRuntimes(root, app, { embedded = false } = {}) {
  const page = el("div", "stack"), status = el("p", "status"), list = el("div","stack");
  status.setAttribute("role", "status");
  page.append(embedded ? el("h3", "", "Runtimes on this PC") : el("h1", "", "Runtimes"), status, list);
  root.replaceChildren(page);
  const section = title => { const s = el("section","panel stack"); s.append(el("h2","",title)); list.append(s); return s; };
  async function load(action = "inventory") {
    const response = await app.desktopRuntimes(action);
    const data = response.inventory || response;
    list.replaceChildren();
    status.textContent = response.inventory ? (response.ok ? "Bundled inference files found." : "Missing components: " + response.missing.join(", ")) : "";
    const agent = section("Conversation runtime");
    agent.append(el("p","muted","Choose how local conversations use workspace tools."));
    for (const [mode,title] of [["prime","Prime Agent"],["desktop","Direct model"],["pi","Pi · local tool calling"]]) {
      const active = data.mode === mode;
      const b = button(title + (active ? " · selected" : ""),async () => {
        try { await app.desktopRuntimes("setRuntime",{mode}); await load(); } catch (e) { status.textContent = e.message; }
      });
      b.disabled = active;
      agent.append(b);
    }
    const builtins = section("Installed with Agoragentic");
    for (const x of data.builtins) {
      const row=el("div","runtime-row");
      row.append(el("strong","",x.label),el("span","muted",x.present ? x.version || "Installed" : "Missing"));
      builtins.append(row);
    }
    builtins.append(button("Verify bundled files",() => load("verify")));
    const local = section("Local model servers");
    local.append(el("p","muted",data.selectedServer.reason));
    const found = el("div","stack");
    local.append(el("p","muted","Magnitude uses its own GPU, RAM and SSD resource manager. Desktop only tests and selects its local OpenAI-compatible endpoint; it does not install, start or stop Magnitude."));
    local.append(button("Find local model servers", async () => {
      found.replaceChildren(el("p","muted","Finding local model servers…"));
      try {
        const results = await app.desktopRuntimes("discoverServers");
        found.replaceChildren();
        for (const x of results) {
          const row=el("div","stack");
          row.append(el("strong","",x.label),el("span","muted",x.reason));
          if (x.models?.length) {
            const select = el("select"); select.setAttribute("aria-label", x.label + " model");
            for (const model of x.models) select.append(new Option(model, model));
            const result = el("span","muted runtime-test-result");
            const use = el("div","runtime-test-actions");
            const test = button("Test selected model", async () => {
              test.disabled = true;
              select.disabled = true;
              use.replaceChildren();
              result.textContent = "Testing the selected model… The first reply may take time while it loads.";
              try {
                const checked = await app.desktopRuntimes("testServer",{id:x.id,model:select.value});
                result.textContent = checked.reason;
                if (checked.runnable) use.append(button("Use " + checked.model, async () => {
                  try { await app.desktopRuntimes("selectServer",{id:checked.id,proof:checked.proof,endpoint:checked.endpoint,model:checked.model}); await load(); }
                  catch(e) { status.textContent=e.message; }
                }));
              } catch(e) { status.textContent=e.message; }
              finally { test.disabled = false; select.disabled = false; }
            });
            select.onchange = () => { result.textContent = ""; use.replaceChildren(); };
            row.append(select, test, result, use);
          }
          found.append(row);
        }
      } catch(e) { found.textContent=e.message; }
    }),found);
    const shell = section("Project shell");
    shell.append(el("p","muted","Allow your agent to list files and summarize file types in an imported project with Windows PowerShell."));
    const projects = await app.desktopRuntimes("shellProjects");
    if(!projects.length)shell.append(el("p","muted","Import a folder in Projects & agents to enable its shell tools."));
    for(const project of projects){
      const label=el("label","row");
      const allow=el("input");allow.type="checkbox";allow.checked=project.enabled;
      allow.onchange=async()=>{try{await app.desktopRuntimes("configureShell",{id:project.id,enabled:allow.checked});}catch(e){allow.checked=!allow.checked;status.textContent=e.message;}};
      label.append(allow,document.createTextNode(project.name));shell.append(label);
    }
    const cli = section("Other tools on this PC");
    for (const x of data.external) cli.append(el("div","runtime-row",x.label+" · "+(x.detected?x.location:"Not found")));
  }
  await load();
}

