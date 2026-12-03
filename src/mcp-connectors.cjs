"use strict";
// Custom connectors: any MCP server the user adds by URL (Streamable HTTP) or by command (stdio on this PC).
// Each tool has a policy: allow (runs when an agent calls it), ask (posts an approval card first) or off.
// Tools the server marks read-only default to allow; everything else defaults to ask.
const crypto = require("node:crypto");

const MAX_SERVERS = 24, MAX_TOOLS = 60, MAX_LOG = 80, MAX_RESULT = 12000, IDLE_MS = 3 * 60e3;
const POLICIES = ["allow", "ask", "off"];
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const wireName = (server, tool) => ("mcp_" + server.id.slice(0, 6) + "_" + tool.name.replace(/[^A-Za-z0-9_]/g, "_")).slice(0, 64);

// GitHub for Prime: GitHub's fine-grained token page, pre-filled, and GitHub's official remote MCP server.
const GITHUB_MCP_URL = "https://api.githubcopilot.com/mcp/";
const GITHUB_PERMISSIONS = { contents: "write", issues: "write", pull_requests: "write", actions: "read", workflows: "write", metadata: "read" };
function githubTokenUrl({ owner = "", days = 90 } = {}) {
  const q = new URLSearchParams({ name: "Agoragentic Desktop - Prime", description: "Lets Prime, the primary agent in Agoragentic Desktop, read and write repositories, issues and pull requests. Writes ask for approval in the app first.", expires_in: String(days), ...GITHUB_PERMISSIONS });
  if (/^[A-Za-z0-9-]{1,39}$/.test(owner)) q.set("target_name", owner);
  return "https://github.com/settings/personal-access-tokens/new?" + q.toString();
}
function checkGithubToken(token) {
  const t = String(token || "").trim();
  if (!/^(github_pat_[A-Za-z0-9_]{20,255}|gh[pousr]_[A-Za-z0-9]{30,255})$/.test(t)) throw Error("That doesn't look like a GitHub token. It should start with github_pat_.");
  return t;
}
function checkUrl(value) {
  let url;
  try { url = new URL(String(value || "")); } catch { throw Error("Enter the server's full URL, like https://example.com/mcp."); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && local)))
    throw Error("Use an https:// URL (or http:// on this computer) without a username or password in it.");
  return url.href;
}
function parseArgs(text) {
  // Splits a command line on spaces, keeping "quoted parts" together. No shell is used.
  const out = [];
  String(text || "").replace(/"([^"]*)"|(\S+)/g, (_, q, w) => { out.push(q ?? w); return ""; });
  return out.slice(0, 40);
}
function parseEnv(text) {
  const env = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) throw Error("Write each environment variable as NAME=value on its own line.");
    env[m[1]] = m[2];
  }
  if (Object.keys(env).length > 20) throw Error("Use at most 20 environment variables.");
  return env;
}
function resultText(result) {
  const parts = [];
  for (const c of result?.content || []) {
    if (c.type === "text") parts.push(c.text);
    else if (c.type === "resource" && typeof c.resource?.text === "string") parts.push(c.resource.text);
    else if (c.type) parts.push("[" + c.type + "]");
  }
  if (!parts.length && result?.structuredContent) parts.push(JSON.stringify(result.structuredContent));
  const text = parts.join("\n").trim() || "The tool returned nothing.";
  return text.length > MAX_RESULT ? text.slice(0, MAX_RESULT) + "\n…(truncated)" : text;
}

// Default transport: the MCP SDK. Tests pass their own openClient.
async function sdkOpen(server, secrets) {
  const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
  const client = new Client({ name: "agoragentic-desktop", version: "0.19.0" });
  let transport;
  if (server.transport === "http") {
    const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
    const headers = secrets.token ? { Authorization: "Bearer " + secrets.token } : {};
    transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers, redirect: "error" } });
  } else {
    const { StdioClientTransport, getDefaultEnvironment } = require("@modelcontextprotocol/sdk/client/stdio.js");
    transport = new StdioClientTransport({ command: server.command, args: server.args, cwd: server.cwd || undefined,
      env: { ...getDefaultEnvironment(), ...secrets.env }, stderr: "ignore" });
  }
  await client.connect(transport, { timeout: 30000 });
  return client;
}

function createMcpConnectors({ getState, updateState, encrypt = async (v) => v, decrypt = async (v) => v, openClient = sdkOpen, now = Date.now, trustCheck = null, onLog = null, builtins = {} }) {
  const read = () => getState().mcpConnectors || { servers: [], log: [], pending: [] };
  const write = (fn) => updateState((s) => fn((s.mcpConnectors ??= { servers: [], log: [], pending: [] }), s));
  const find = (id) => { const s = (read().servers || []).find((x) => x.id === id); if (!s) throw Error("This connector was removed."); return s; };
  const live = new Map(); // id -> {client, timer}

  const visible = ({ token, env, ...s }) => ({ ...s, hasToken: !!token, envNames: s.envNames || [] });
  async function secrets(server) {
    return { token: server.token ? await decrypt(server.token) : "", env: server.env ? JSON.parse(await decrypt(server.env)) : {} };
  }
  function drop(id) { const c = live.get(id); if (!c) return; clearTimeout(c.timer); live.delete(id); Promise.resolve(c.client.close?.()).catch(() => {}); }
  async function withClient(server, fn) {
    let entry = live.get(server.id);
    if (!entry) { entry = { client: await openClient(server, await secrets(server)) }; live.set(server.id, entry); }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => drop(server.id), IDLE_MS);
    entry.timer.unref?.();
    try { return await fn(entry.client); } catch (e) { drop(server.id); throw e; }
  }

  async function discover(server) {
    const listed = await withClient(server, (c) => c.listTools());
    const prior = new Map((server.tools || []).map((t) => [t.name, t]));
    return (listed.tools || []).slice(0, MAX_TOOLS).map((t) => {
      const readOnly = t.annotations?.readOnlyHint === true;
      const old = prior.get(t.name);
      return { name: clean(t.name, 120), title: clean(t.title || t.annotations?.title || "", 120), description: clean(t.description, 400), readOnly,
        schema: t.inputSchema && typeof t.inputSchema === "object" && JSON.stringify(t.inputSchema).length <= 4000 ? t.inputSchema : { type: "object", properties: {} },
        policy: old?.policy || (readOnly ? "allow" : "ask") };
    });
  }

  async function add(p) {
    const name = clean(p.name, 80);
    if (!name) throw Error("Name this connector.");
    if ((read().servers || []).length >= MAX_SERVERS) throw Error("Remove a connector before adding another.");
    const server = { id: crypto.randomUUID(), name, transport: p.transport === "command" ? "command" : "http", created: new Date(now()).toISOString() };
    if (server.transport === "http") {
      server.url = checkUrl(p.url);
      const token = String(p.token || "").trim();
      if (token) { if (token.length > 8192 || /\s/.test(token)) throw Error("The access token looks wrong."); server.token = await encrypt(token); }
    } else {
      const parts = parseArgs(p.command);
      if (!parts.length) throw Error("Enter the command that starts the server, like npx -y @modelcontextprotocol/server-everything.");
      server.command = parts[0]; server.args = parts.slice(1);
      server.cwd = clean(p.cwd, 400) || null;
      const env = parseEnv(p.env);
      server.envNames = Object.keys(env);
      if (server.envNames.length) server.env = await encrypt(JSON.stringify(env));
    }
    try { server.tools = await discover(server); server.status = "connected"; server.error = null; }
    catch (e) { drop(server.id); throw Error("Couldn't connect: " + clean(e.message, 240)); }
    server.lastSeen = new Date(now()).toISOString();
    write((m) => { m.servers = [...(m.servers || []), server]; });
    return visible(server);
  }
  async function refresh(id) {
    const server = find(id);
    drop(id);
    let tools, error = null;
    try { tools = await discover(server); } catch (e) { error = clean(e.message, 240); }
    write((m) => { const s = (m.servers || []).find((x) => x.id === id); if (!s) return;
      if (tools) { s.tools = tools; s.lastSeen = new Date(now()).toISOString(); }
      s.status = error ? "error" : "connected"; s.error = error; });
    return visible(find(id));
  }
  function remove(id) {
    drop(id);
    write((m, st) => {
      m.servers = (m.servers || []).filter((x) => x.id !== id);
      m.pending = (m.pending || []).filter((x) => x.serverId !== id);
      for (const a of st.personalAgents?.agents || []) a.connectors = (a.connectors || []).filter((c) => c !== id);
    });
    return true;
  }
  function setPolicy(id, tool, policy) {
    if (!POLICIES.includes(policy)) throw Error("Choose Allow, Ask first or Off.");
    write((m) => { const t = (m.servers || []).find((x) => x.id === id)?.tools?.find((x) => x.name === tool); if (!t) throw Error("That tool is gone. Refresh the connector."); t.policy = policy; });
    return visible(find(id));
  }
  function log(entry) {
    try { onLog?.(entry); } catch {}
    write((m) => { m.log = [{ at: new Date(now()).toISOString(), ...entry }, ...(m.log || [])].slice(0, MAX_LOG); });
  }

  async function execute(server, tool, args) {
    const result = await withClient(server, (c) => c.callTool({ name: tool.name, arguments: args || {} }, undefined, { timeout: 120000 }));
    const text = resultText(result);
    if (result?.isError) throw Error(clean(text, 400));
    return text;
  }

  // Tools an agent may use: the agent's connectors, minus tools set to Off.
  function toolsFor(serverIds) {
    const ids = new Set(serverIds || []);
    const out = [];
    for (const s of read().servers || []) {
      if (!ids.has(s.id)) continue;
      for (const t of s.tools || []) if (t.policy !== "off") out.push({ wire: wireName(s, t), serverId: s.id, serverName: s.name, tool: t.name, policy: t.policy,
        description: (s.name + ": " + (t.description || t.title || t.name)).slice(0, 400) + (t.policy === "ask" ? " (The user must approve each call.)" : ""), parameters: t.schema });
    }
    return out;
  }

  // Called from an agent's turn. Ask-first tools post an approval card and return without running.
  async function call({ serverId, tool, args, agentId = null, agentName = "", conversationId = null }) {
    const server = find(serverId);
    const t = (server.tools || []).find((x) => x.name === tool);
    if (!t || t.policy === "off") throw Error("That tool is turned off.");
    const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
    if (JSON.stringify(safeArgs).length > 16000) throw Error("The tool input is too large.");
    let trust = null;
    if (t.policy === "ask" && trustCheck && conversationId) {
      // Nod's trust check: run it now only if your own recent words in this conversation ask for exactly this.
      trust = await trustCheck({ conversationId, agentId, agentName, app: server.name, tool, description: t.description || t.title || "", args: safeArgs }).catch(() => null);
      if (trust?.decision === "allow") {
        try {
          const text = await execute(server, t, safeArgs);
          log({ serverId, server: server.name, tool, agentName, result: "ran", trust: "allowed by your request: “" + clean(trust.quote, 160) + "”" });
          return { result: text, allowedBy: trust.quote };
        } catch (e) {
          log({ serverId, server: server.name, tool, agentName, result: "failed", error: clean(e.message, 240), trust: "allowed by your request" });
          throw e;
        }
      }
    }
    if (t.policy === "ask") {
      const pending = { id: crypto.randomUUID(), serverId, serverName: server.name, tool, args: safeArgs, agentId, agentName: clean(agentName, 80), conversationId, created: new Date(now()).toISOString(), status: "waiting", ...(trust?.reason ? { why: clean(trust.reason, 240) } : {}) };
      write((m, st) => {
        m.pending = [pending, ...(m.pending || []).filter((p) => p.status === "waiting")].slice(0, 40);
        const chat = conversationId && st.conversations?.find((c) => c.id === conversationId);
        if (chat) chat.pendingMcp = [...(chat.pendingMcp || []), pending.id];
      });
      log({ serverId, server: server.name, tool, agentName, result: "waiting for approval" });
      return { needsApproval: true, pendingId: pending.id, message: "This needs the user's approval. An approval card was added to the conversation; tell the user what you asked to do and that it will run when they approve it." };
    }
    try {
      const text = await execute(server, t, safeArgs);
      log({ serverId, server: server.name, tool, agentName, result: "ran" });
      return { result: text };
    } catch (e) {
      log({ serverId, server: server.name, tool, agentName, result: "failed", error: clean(e.message, 240) });
      throw e;
    }
  }

  // An approval card for a built-in step (the agent's browser): approving runs it through `builtins[serverId]`.
  function queue({ serverId, serverName, tool, args, agentId = null, agentName = "", conversationId = null, why = "" }) {
    const pending = { id: crypto.randomUUID(), serverId, serverName, tool, args, agentId, agentName: clean(agentName, 80), conversationId, created: new Date(now()).toISOString(), status: "waiting", ...(why ? { why: clean(why, 240) } : {}) };
    write((m, st) => {
      m.pending = [pending, ...(m.pending || []).filter((p) => p.status === "waiting")].slice(0, 40);
      const chat = conversationId && st.conversations?.find((c) => c.id === conversationId);
      if (chat) chat.pendingMcp = [...(chat.pendingMcp || []), pending.id];
    });
    return pending.id;
  }
  const EXPIRES_MS = 24 * 3600000;
  async function decide(pendingId, approve, { always = false } = {}) {
    const p = (read().pending || []).find((x) => x.id === pendingId);
    if (!p || p.status !== "waiting") throw Error("This request was already handled.");
    // A request older than a day has expired: the situation it was made in has likely changed.
    if (approve && now() - Date.parse(p.created) >= EXPIRES_MS) { // at the boundary it's already expired (FiscGuard EXPIRY-001)
      write((m, st) => { const x = m.pending.find((y) => y.id === pendingId); if (x) x.status = "expired"; const chat = p.conversationId && st.conversations?.find((c) => c.id === p.conversationId); if (chat) chat.pendingMcp = (chat.pendingMcp || []).filter((id) => id !== pendingId); });
      throw Error("This request expired after a day. Ask the agent again if you still want it.");
    }
    // "Always allow": the narrow rule is this one tool on this one connector.
    if (approve && always && !Object.hasOwn(builtins, p.serverId)) setPolicy(p.serverId, p.tool, "allow");
    write((m) => { const x = m.pending.find((y) => y.id === pendingId); if (x) x.status = approve ? "running" : "denied"; });
    let status = "denied", output = "", error = null;
    if (approve) {
      try {
        if (Object.hasOwn(builtins, p.serverId)) output = String(await builtins[p.serverId](p.tool, p.args, { agentId: p.agentId, agentName: p.agentName, conversationId: p.conversationId }));
        else { const server = find(p.serverId); const t = (server.tools || []).find((x) => x.name === p.tool); if (!t || t.policy === "off") throw Error("That tool is turned off.");
          output = await execute(server, t, p.args); }
        status = "completed"; }
      catch (e) { status = "failed"; error = clean(e.message, 400); }
    }
    write((m, st) => {
      const x = m.pending.find((y) => y.id === pendingId); if (x) Object.assign(x, { status, decidedAt: new Date(now()).toISOString(), error });
      const chat = p.conversationId && st.conversations?.find((c) => c.id === p.conversationId);
      if (chat) {
        chat.pendingMcp = (chat.pendingMcp || []).filter((id) => id !== pendingId);
        chat.updated = new Date(now()).toISOString();
        chat.messages.push({ role: "assistant", kind: "mcp-tool-result", created: chat.updated,
          content: status === "completed" ? p.serverName + " · " + p.tool + " returned:\n" + output : status === "denied" ? "You declined " + p.serverName + " · " + p.tool + "." : p.serverName + " · " + p.tool + " failed: " + error,
          mcpCall: { pendingId, server: p.serverName, tool: p.tool, status }, ...(p.agentName ? { agentId: p.agentId, agentName: p.agentName } : {}) });
      }
    });
    log({ serverId: p.serverId, server: p.serverName, tool: p.tool, agentName: p.agentName, result: status === "completed" ? "approved and ran" : status, error });
    return { status, output, error };
  }

  // Adds (or re-keys) the GitHub connector and gives it to the primary agent.
  async function addGithub(p) {
    const token = checkGithubToken(p.token);
    const existing = (read().servers || []).find((x) => x.github);
    if (existing) remove(existing.id);
    const server = await add({ name: "GitHub", transport: "http", url: GITHUB_MCP_URL, token });
    write((m, st) => {
      const s = m.servers.find((x) => x.id === server.id); if (s) s.github = true;
      const prime = st.personalAgents?.agents?.find((a) => a.primary);
      if (prime) prime.connectors = [...new Set([...(prime.connectors || []), server.id])];
    });
    return { ...server, github: true };
  }

  async function rpc(action, p = {}) {
    if (action === "snapshot") { const m = read(); return { servers: (m.servers || []).map(visible), log: (m.log || []).slice(0, 30), pending: (m.pending || []).filter((x) => x.status === "waiting" && (!p.conversationId || x.conversationId === p.conversationId)) }; }
    if (action === "add") return add(p);
    if (action === "addGithub") return addGithub(p);
    if (action === "githubTokenUrl") return githubTokenUrl(p);
    if (action === "refresh") return refresh(String(p.id || ""));
    if (action === "remove") return remove(String(p.id || ""));
    if (action === "setPolicy") return setPolicy(String(p.id || ""), String(p.tool || ""), String(p.policy || ""));
    if (action === "approve") return decide(String(p.pendingId || ""), true, { always: p.always === true });
    if (action === "deny") return decide(String(p.pendingId || ""), false);
    throw Error("Unknown connector action.");
  }
  function close() { for (const id of [...live.keys()]) drop(id); }
  // An agent fixed its own mistake and the corrected step went through: the card for the wrong version goes away.
  function withdraw(pendingId) {
    write((m, st) => {
      const x = (m.pending || []).find((y) => y.id === pendingId && y.status === "waiting"); if (!x) return;
      x.status = "superseded"; x.decidedAt = new Date(now()).toISOString();
      const chat = x.conversationId && st.conversations?.find((c) => c.id === x.conversationId);
      if (chat) chat.pendingMcp = (chat.pendingMcp || []).filter((id) => id !== pendingId);
    });
  }
  return { rpc, toolsFor, call, close, queue, withdraw };
}

module.exports = { createMcpConnectors, githubTokenUrl, checkGithubToken, GITHUB_MCP_URL, parseArgs, parseEnv, checkUrl, resultText, wireName };
