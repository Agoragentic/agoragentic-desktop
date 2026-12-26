"use strict";

const LIMIT = 20;
const clamp = (value, max) => String(value || "").trim().slice(0, max);
const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
const SECRET_KEY = /token|secret|password|api.?key|authorization|refresh/i;
function safe(value, depth = 0) {
  if (depth > 5) return "[bounded]";
  if (Array.isArray(value)) return value.slice(0, LIMIT).map((x) => safe(x, depth + 1));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, item]) => [
    key, SECRET_KEY.test(key) ? "[redacted]" : safe(item, depth + 1),
  ]));
}
function boundedResult(value) {
  const output = safe(value);
  const serialized = JSON.stringify(output);
  return serialized.length <= 12000 ? output : { message: "Tool output was truncated.", output: serialized.slice(0, 11800) };
}

const TOOL_CATALOG = Object.freeze([
  { name:"prime.goal",description:"Start a persistent workspace goal with delegated research and a verified deliverable." },
  { name: "project.shell", description: "Run a local PowerShell directory listing or file-type summary for a project with shell access." },
  { name: "knowledge.search", description: "Search local Knowledge and connected-source records." },
  { name: "knowledge.latest_brief", description: "Read the latest cited agent brief." },
  { name: "workspace.snapshot", description: "Read current projects, tasks, handoffs, and recent agent activity." },
  { name: "connections.snapshot", description: "List connected-source status and bounded record summaries." },
  { name: "memory.recall", description: "Recall bounded local Agoragentic Memory evidence." },
  { name: "memory.search_chats", description: "Search what the user and the assistant said in past chats." },
  { name: "agent.run_brief", description: "Run a bounded, isolated child-agent brief from approved local evidence." },
  { name: "rsi.evaluate", description: "Evaluate local guidance against bounded deterministic examples." },
  { name: "harness.validate", description: "Run the official local Harness/ECF validation for a registered project." },
  { name: "platforms.read", description: "Read already-approved MCP/A2A text resources." },
  { name:"integrations.search",description:"Search the bundled Agoragentic integration directory. Returns source references and maturity for discovery only." },
  { name: "marketplace.search", description: "Search the public Marketplace catalog without purchasing or executing." },
  { name: "web.search", description: "Search the web. Returns titles, links and snippets. Use recency (day, week, month, year) for news and site to stay on one website." },
  { name: "web.open", description: "Read one web page as text, by its https:// address." },
  { name: "connections.refresh", description: "Refresh one already-authorized read-only connector." },
  { name: "plan.premortem", description: "Run a premortem on a plan: imagine it failed six months from now and list why, with warning signs and fixes. Give the plan, who it's for and what success looks like; then rewrite the generic reasons for this plan." },
]);

function createAssistantTools(deps) {
  const state = () => deps.getState();
  const bounded = (items, limit = LIMIT) =>
    (Array.isArray(items) ? items : []).slice(0, Math.min(LIMIT, Math.max(1, Number(limit) || LIMIT)));
  const evidence = () =>
    bounded(deps.knowledge("search", { query: "" }).items).map((item) => ({
      ref: item.ref || item.id,
      type: item.kind || item.type,
      title: item.title,
      excerpt: String(item.excerpt || "").slice(0, 500),
    }));
  const readConnections = () => {
    const current = state();
    return {
      connected: bounded(current.composio?.connections || []).map((x) => ({
        id: x.id, provider: x.provider, status: x.status, userId: x.userId,
      })),
      managed: bounded(current.managed?.providers || current.connections?.records || []).map((x) => ({
        id: x.id, provider: x.provider || x.kind, title: x.title, observedAt: x.observedAt,
      })),
      citations: bounded(current.connections?.records || []).map((x) => ({
        ref: x.id, title: x.title, source: x.provenance?.path || x.provenance?.type,
        observedAt: x.observedAt,
      })),
    };
  };
  async function execute(name, input = {}, context = {}) {
    const tool = TOOL_CATALOG.find((x) => x.name === name);
    if (!tool) throw new Error("Unknown assistant tool.");
    // Local Risk Fork enforcement runs before any tool effect. A denial is a
    // tool failure: the effect never starts and the model must report it.
    if (deps.riskFork) {
      await deps.riskFork.authorize({
        route: "assistant.tool",
        tool: name,
        args: input,
        identity: {
          agentId: context.agentId,
          conversationId: context.conversationId,
          runId: context.runId || context.callId,
          approvalId: context.approvalId,
        },
      });
    }
    if(name==="prime.goal"){if(!deps.startGoal)throw Error("Goal runner unavailable.");return deps.startGoal(clamp(input.goal,2000));}
    if (name === "project.shell") {
      const project = deps.shell?.snapshot().find(p=>p.enabled && (p.id===input.projectId || p.name===input.projectName));
      if (!project) throw Error("Select a project with shell access in Runtimes.");
      return boundedResult(await deps.shell.inspect({projectId:project.id,operation:input.operation||"list",signal:input.signal}));
    }
    if (name === "knowledge.search") {
      const result = deps.knowledge("search", { query: clamp(input.query, 200), type: clamp(input.type, 32) });
      return boundedResult({ ...result, items: bounded(result.items).map((x) => ({ ...x, excerpt: String(x.excerpt || "").slice(0, 600) })) });
    }
    if (name === "knowledge.latest_brief") {
      const note = deps.knowledge("latestAgentBrief");
      return boundedResult(note ? { title: note.title, body: String(note.body).slice(0, 4000), updated: note.updated, citation: note.source } : { body: "", message: "No agent brief has been saved." });
    }
    if (name === "workspace.snapshot") {
      const current = state();
      return boundedResult({ projects: bounded(current.workspace?.projects), tasks: bounded(current.workspace?.tasks), handoffs: bounded(current.workspace?.handoffs), autopilot: clone(current.autopilot ? { running: current.autopilot.running, nextRunAt: current.autopilot.nextRunAt, receipts: bounded(current.autopilot.receipts, 8) } : {}), children: bounded(current.agentChildren, 12) });
    }
    if (name === "plan.premortem") {
      if (!deps.premortem) throw Error("The premortem tool is unavailable.");
      return deps.premortem.plan({ plan: input.plan, audience: input.audience, success: input.success });
    }
    if (name === "web.search" || name === "web.open") {
      if (!deps.webSearch) throw Error("Web search is unavailable.");
      return name === "web.search"
        ? deps.webSearch.search({ query: input.query, recency: input.recency, site: input.site, limit: input.limit })
        : deps.webSearch.open({ url: input.url, signal: input.signal }).catch((e) => {
          // Pages on this computer can't be read with web.open; an agent with its own browser can open them there.
          if (e?.code === "blocked") throw Error(e.message + " If you have the Browser tools, open it with browser_open instead.");
          throw e;
        });
    }
    if (name === "connections.snapshot") return boundedResult(readConnections());
    if (name === "connections.refresh") {
      const provider = clamp(input.provider, 40).toLowerCase();
      if (!/^(gmail|github|notion|google|drive|graph|slack)$/.test(provider))
        throw new Error("Choose an approved read-only connector.");
      if(deps.refreshSource)return boundedResult(await deps.refreshSource(provider));
      if (typeof deps.connections !== "function") throw new Error("Connector refresh is unavailable.");
      const status = await deps.connections("accountStatus", { provider });
      if (!status?.connected) throw new Error("That connector is not authorized.");
      const actions = { gmail: "readGmail", github: "readGithub", notion: "searchNotion", google: "readGmail", drive: "readGoogleDrive", graph: "readGraphCalendar", slack: "readSlack" };
      return boundedResult(await deps.connections(actions[provider], { provider, limit: 5, scheduled: false }));
    }
    if (name==="integrations.search")return require("./integration-discovery.cjs").searchIntegrations({query:clamp(input.query,160)});
    if (name === "marketplace.search") {
      const query = clamp(input.query, 160);
      if (!query) throw new Error("A Marketplace search term is required.");
      if (typeof deps.market !== "function") throw new Error("Marketplace is unavailable.");
      return boundedResult(await deps.market("search", { task: query }));
    }
    if (name === "memory.search_chats") {
      if (typeof deps.searchChats !== "function") return { results: [], message: "Chat search is unavailable." };
      return boundedResult({ query: clamp(input.query, 200), results: deps.searchChats(clamp(input.query, 200)) });
    }
    if (name === "memory.recall") {
      if (typeof deps.memory?.recall !== "function") return { items: [], message: "Memory is unavailable." };
      return boundedResult(await deps.memory.recall((state().workspace?.projects || []).slice(0, 8), input.signal || new AbortController().signal));
    }
    if (name === "platforms.read") {
      if (typeof deps.platforms?.runScheduled !== "function") return { items: [], message: "Approved platform resources are unavailable." };
      return boundedResult(await deps.platforms.runScheduled(input.signal || new AbortController().signal));
    }
    if (name === "rsi.evaluate") {
      const snap = await deps.lab.rpc("snapshot");
      if (input.run !== true) return { active: snap.active, runs: bounded(snap.runs, 6), requiresRun: true };
      const run = await deps.lab.rpc("start", { agentKey: "assistant-rsi-" + Date.now(), goal: clamp(input.goal, 500) || "Improve accurate source citation.", baseline: snap.active?.instruction || "Cite local evidence and identify uncertainty.", examples: [{ prompt: "Record [S1] is open. Which source supports open?", expected: "S1" }], limit: 1 });
      return boundedResult({ runId: run.id, status: run.status, bounded: true });
    }
    if (name === "harness.validate") {
      const project = (state().workspace?.projects || []).find((x) => x.id === input.projectId || x.name === input.projectName);
      if (!project) throw new Error("Choose a registered project.");
      if (typeof deps.validateProject !== "function") throw new Error("Harness validation is unavailable.");
      return boundedResult(await deps.validateProject(project, clamp(input.goal, 500) || "Validate the registered project."));
    }
    if (name === "agent.run_brief") {
      const goal = clamp(input.goal, 500);
      if (!goal) throw new Error("A brief goal is required.");
      if (typeof deps.runBrief !== "function") throw new Error("Agent brief runner is unavailable.");
      return boundedResult(await deps.runBrief(goal));
    }
    throw new Error("Tool is not available.");
  }
  async function route(text, options = {}) {
    const value = clamp(text, 1000);
    const signal = options.signal;
    let name, input = {};
    let match = value.match(/^\/brief\s+(.+)$/i);
    if (match) { name = "agent.run_brief"; input.goal = match[1]; }
    else if ((match=value.match(/^\/goal\s+(.+)$/i))){name="prime.goal";input.goal=match[1];}
    else if ((match = value.match(/^\/shell\s+(list|summary)\s+(.+)$/i))) { name="project.shell";input={operation:match[1].toLowerCase(),projectName:match[2].trim()}; }
    else if ((match = value.match(/^\/rsi\s+(.+)$/i))) { name = "rsi.evaluate"; input = { goal: match[1], run: true }; }
    else if ((match = value.match(/^\/harness\s+(.+)$/i))) { name = "harness.validate"; input.projectName = match[1]; }
    else if ((match = value.match(/^\/integrations(?:\s+(.+))?$/i))) {name="integrations.search";input.query=match[1]||"";}
    else if ((match = value.match(/^\/market\s+(.+)$/i))) { name = "marketplace.search"; input.query = match[1]; }
    else if ((match = value.match(/^\/search\s+(.+)$/i))) { name = "web.search"; input.query = match[1]; }
    else if ((match = value.match(/^\/open\s+(https?:\/\/\S+)$/i))) { name = "web.open"; input.url = match[1]; }
    else if ((match = value.match(/^\/sync\s+(gmail|github|notion|google|drive|graph|slack)$/i))) { name = "connections.refresh"; input.provider = match[1]; }
    else if (/^(show|read|get) (the )?(latest )?(agent )?brief$/i.test(value)) name = "knowledge.latest_brief";
    else if ((match = value.match(/^\/chats\s+(.+)$/i) || value.match(/^(?:search|find)(?: in)? (?:my )?(?:past |old |earlier )?(?:chats|conversations) (?:for|about)\s+(.+)$/i) || value.match(/^what did (?:i|we) (?:say|talk about|decide) (?:about|on|regarding)\s+(.+?)\??$/i))) { name = "memory.search_chats"; input.query = match[1]; }
    else if ((match = value.match(/^(search|find) (knowledge|workspace) for\s+(.+)$/i))) { name = "knowledge.search"; input.query = match[3]; }
    else if (/^(show|list) (my )?(projects|tasks|handoffs)$/i.test(value)) name = "workspace.snapshot";
    else return null;
    return { name, result: await execute(name, { ...input, signal }, options.context), sources: sourceRefs(name, input, state()) };
  }
  return { catalog: () => clone(TOOL_CATALOG), execute, route };
}

function sourceRefs(name, input, current) {
  if (name==="integrations.search")return [require("./upstream-integrations.json").sourceUrl];
  if (name === "knowledge.search") return ["knowledge.search"];
  if (name === "knowledge.latest_brief") return ["knowledge.latestAgentBrief"];
  if (name === "connections.refresh") return ["connection:" + input.provider];
  if (name === "harness.validate") return ["project:" + (input.projectName || input.projectId)];
  if (name === "workspace.snapshot") return ["workspace"];
  if (name === "web.open") return [input.url];
  if (name === "web.search") return ["web search"];
  if (name === "memory.search_chats") return ["past chats"];
  return [];
}

module.exports = { createAssistantTools, TOOL_CATALOG };

