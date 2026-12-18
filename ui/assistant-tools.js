const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

// Plain names for each tool; the code name stays beside it for reference.
const TITLES = {
  "prime.goal": "Start a goal for your agents", "project.shell": "List a project's files", "knowledge.search": "Search your library",
  "knowledge.latest_brief": "Read the latest agent brief", "workspace.snapshot": "See projects, tasks and agent work", "connections.snapshot": "See connected apps",
  "memory.recall": "Recall saved memory", "memory.search_chats": "Search past chats", "agent.run_brief": "Run a helper agent brief", "rsi.evaluate": "Test chat instructions",
  "harness.validate": "Check a project with Harness", "platforms.read": "Read approved MCP resources", "marketplace.search": "Search the marketplace",
  "web.search": "Search the web", "web.open": "Read a web page", "connections.refresh": "Refresh a connected app", "integrations.search": "Search integrations", "plan.premortem": "Premortem a plan",
};
export async function mountAssistantTools(root, app) {
  root.replaceChildren(el("h1", "", "Assistant tools"));
  root.append(el("p", "muted", "The tools your agents use, one at a time. Try one here to see exactly what it returns. They only read, except where a card says otherwise."));
  const pilot = el("article", "card");
  pilot.append(el("strong", "assistant-tool-head", "External supply search · PTC V2"));
  pilot.append(el("p", "muted", "Search bundled public metadata and inspect the first match. Leave the field blank to list sources. Read-only, with payments disabled."));
  const query = el("input", "field");
  query.placeholder = "Try mcp or x402";
  query.setAttribute("aria-label", "External supply search");
  query.maxLength = 160;
  const run = el("button", "btn", "Search");
  const tools = el("button", "btn ghost", "Available tools");
  const refresh = el("button", "btn ghost", "Refresh receipt");
  refresh.hidden = true;
  const controls = el("div", "assistant-tool-run");
  const summary = el("p", "muted");
  summary.setAttribute("role", "status");
  const details = el("details", "");
  details.hidden = true;
  const data = el("pre", "assistant-tools-output");
  details.append(el("summary", "", "Result and audit details"), data);
  controls.append(query, run, tools, refresh);
  const lookup = el("details", "");
  const previous = el("input", "field");
  previous.placeholder = "ptc2_…";
  previous.setAttribute("aria-label", "Previous run ID");
  previous.autocomplete = "off";
  const load = el("button", "btn ghost", "Look up receipt");
  const lookupControls = el("div", "assistant-tool-run");
  lookupControls.append(previous, load);
  lookup.append(el("summary", "", "Find a receipt by run ID"), lookupControls);
  pilot.append(controls, summary, details, lookup);
  root.append(pilot);

  let enabled = false;
  let busy = false;
  let runId;
  function setBusy(value) {
    busy = value;
    for (const control of [query, run, tools, refresh, previous, load]) control.disabled = busy || !enabled;
  }
  setBusy(true);
  try {
    enabled = (await app.ptcV2("status")).enabled === true;
    if (!enabled) summary.textContent = "To enable the local companion, start Desktop with AGORAGENTIC_PTC_V2_TOKEN configured.";
  } catch {
    summary.textContent = "The local companion is unavailable.";
  }
  lookup.hidden = !enabled;
  setBusy(false);

  async function request(action, payload) {
    if (!enabled || busy) return;
    setBusy(true);
    details.hidden = true;
    data.textContent = "";
    summary.textContent = "Reading local data…";
    if (action === "search" || (action === "statusRun" && payload.run_id !== runId)) {
      refresh.hidden = true;
      runId = undefined;
    }
    try {
      const reply = await app.ptcV2(action, payload);
      const id = reply.receipt?.run_id || reply.run_id;
      if (id) {
        runId = id;
        refresh.hidden = false;
      }
      const sources = reply.result?.sources;
      summary.textContent = reply.message || reply.result?.summary
        || (sources && sources.map(source => source.source_name).join(", "))
        || (reply.tools && reply.tools.map(tool => tool.name).join(", "))
        || (reply.receipt && "Run " + reply.receipt.status + " · " + reply.receipt.executor)
        || "No matching tools or sources.";
      data.textContent = JSON.stringify(reply, null, 2);
      details.hidden = false;
    } catch (error) {
      summary.textContent = error.message;
    } finally {
      setBusy(false);
    }
  }
  const search = () => request("search", { request_id: crypto.randomUUID(), query: query.value, limit: 3 });
  query.addEventListener("keydown", event => { if (event.key === "Enter") void search(); });
  run.addEventListener("click", search);
  tools.addEventListener("click", () => request("tools", {}));
  refresh.addEventListener("click", () => request("statusRun", { run_id: runId }));
  const findReceipt = () => request("statusRun", { run_id: previous.value.trim() });
  previous.addEventListener("keydown", event => { if (event.key === "Enter") void findReceipt(); });
  load.addEventListener("click", findReceipt);

  const list = el("div", "assistant-tools-list");
  const output = el("pre", "assistant-tools-output");
  root.append(list, output);
  const catalog = await app.assistantTools("catalog");
  for (const tool of catalog) {
    const row = el("article", "card");
    const head = el("div", "assistant-tool-head"); head.append(el("strong", "", TITLES[tool.name] || tool.name), el("code", "assistant-tool-id", tool.name));
    row.append(head, el("p", "muted", tool.description));
    const input = el("input", "field");
    input.placeholder = tool.name.includes("market") ? "Search term" : tool.name.includes("harness") ? "Registered project name" : tool.name.includes("brief") || tool.name.includes("rsi") ? "Goal (optional)" : "";
    if (tool.name==="prime.goal")input.placeholder="Goal for your agent team";
    if (tool.name==="project.shell")input.placeholder="Project name with shell access";
    if (tool.name==="connections.refresh")input.placeholder="Connected app, e.g. github";
    if (tool.name==="plan.premortem")input.placeholder="Your plan, e.g. open a second shop in Lisbon by spring";
    if (tool.name==="knowledge.search")input.placeholder="Search your knowledge";
    input.hidden = !input.placeholder;
    const run = el("button", "btn", "Run");
    run.type = "button";
    run.addEventListener("click", async () => {
      run.disabled = true;
      try {
        const value = input.value.trim();
        const args = { name: tool.name };
        if (tool.name === "marketplace.search") args.query = value || "public capabilities";
        if (tool.name === "harness.validate") args.projectName = value;
        if (tool.name === "agent.run_brief") args.goal = value || "Summarize current workspace evidence.";
        if (tool.name === "rsi.evaluate") {args.goal = value || "Improve accurate source citation.";args.run=true;}
        if (tool.name==="prime.goal")args.goal=value;
        if (tool.name === "project.shell") {args.projectName=value;args.operation="list";}
        if (["knowledge.search","integrations.search"].includes(tool.name))args.query=value;
        if (tool.name === "connections.refresh")args.provider=value;
        if (tool.name === "plan.premortem")args.plan=value;
        output.textContent = JSON.stringify(await app.assistantTools("execute", args), null, 2);
      }
      catch (error) { output.textContent = error.message; }
      finally { run.disabled = false; }
    });
    const line = el("div", "assistant-tool-run"); if (input.placeholder) line.append(input); line.append(run); row.append(line);
    list.append(row);
  }
}
