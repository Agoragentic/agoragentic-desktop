"use strict";
// Custom connectors: any MCP server the user adds by URL (Streamable HTTP) or by command (stdio on this PC).
// Each tool has a policy: allow (runs when an agent calls it), ask (posts an approval card first) or off.
// Tools the server marks read-only default to allow; everything else defaults to ask.
const crypto = require("node:crypto");
const freefall = require("./freefall.cjs");

const MAX_SERVERS = 24, MAX_TOOLS = 60, MAX_LOG = 80, MAX_RESULT = 12000, IDLE_MS = 3 * 60e3;
const MAX_ACTIVE_APPROVALS = 40, MAX_APPROVAL_HISTORY = 80, EXPIRES_MS = 24 * 3600000;
const heldEffect = (row) => ["running", "unknown", "awaiting-external-approval"].includes(row.status);
const { hashActionArgs } = require("./risk-fork-enforcement.cjs");
// Tool identifiers passed to the classifier must be opaque references (no
// whitespace). Display names are not identifiers; use the server id and a
// whitespace-normalized tool name, and match the same shape in the verifier.
const riskForkTool = (serverRef, toolName) => String(serverRef) + "/" + String(toolName).replace(/\s+/g, "_");
const approvalOpen = (row) => row.status === "waiting" || heldEffect(row);
const approvalExpired = (row, now) => {
  const created = Date.parse(row.created);
  return !Number.isFinite(created) || now - created >= EXPIRES_MS;
};
const digest = (value) => crypto.createHash("sha256").update(JSON.stringify(value, (_key, v) =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)).digest("hex");
const operationKey = ({ serverId, tool, args }) => digest([serverId, tool, args]);
const definitionKey = (server, { name, title, description, schema, readOnly }) =>
  digest([server.id, ...(server.freefall ? ["freefall"] : []), server.transport, server.url, server.command, server.args, server.cwd, name, title, description, schema, readOnly]);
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
async function sdkOpen(server, secrets, signal) {
  signal?.throwIfAborted();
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
  // Freefall imports its Python stack before answering initialize. Allow a
  // cold disk start without retrying a task or changing other connectors.
  try {
    await client.connect(transport, { timeout: server.freefall ? 120000 : 30000, signal });
    // FastMCP reports its SDK version, not Freefall's release. Check the
    // server name here and the supported tool contract during discovery.
    if (server.freefall && client.getServerVersion()?.name !== "freefall")
      throw Error("The selected CLI did not identify itself as Freefall.");
  }
  catch (error) { await client.close().catch(() => {}); throw error; }
  return client;
}

function createMcpConnectors({ getState, updateState, screenPrivacy, encrypt = async (v) => v, decrypt = async (v) => v, openClient = sdkOpen, now = Date.now, trustCheck = null, onLog = null, builtins = {}, riskFork = null }) {
  const read = () => getState().mcpConnectors || { servers: [], log: [], pending: [] };
  const write = (fn) => updateState((s) => fn((s.mcpConnectors ??= { servers: [], log: [], pending: [] }), s));
  const find = (id) => { const s = (read().servers || []).find((x) => x.id === id); if (!s) throw Error("This connector was removed."); return s; };
  const live = new Map(); // id -> {client, timer}

  function syncApproval(st, row) {
    const chat = row.conversationId && st.conversations?.find(c => c.id === row.conversationId);
    if (!chat) return null;
    const activeIds = (chat.pendingMcp || []).filter(id => id !== row.id);
    chat.pendingMcp = approvalOpen(row) ? [...activeIds, row.id] : activeIds;
    return chat;
  }

  function trimApprovalHistory(m) {
    const referenced = new Set((m.pending || []).filter(approvalOpen).map(p => p.args?.requestApprovalId).filter(Boolean));
    const oldest = (m.pending || []).filter(p => !approvalOpen(p) && !referenced.has(p.id)).slice(MAX_APPROVAL_HISTORY);
    if (oldest.length) {
      const dropped = new Set(oldest.map(p => p.id));
      m.pending = m.pending.filter(p => !dropped.has(p.id));
    }
  }

  if ((read().pending || []).some(p => p.status === "running")) write((m, st) => {
    for (const row of m.pending) {
      if (row.status !== "running") continue;
      const beforeDispatch = row.authorization && !row.dispatchedAt;
      Object.assign(row, { status: beforeDispatch ? "failed" : "unknown", decidedAt: new Date(now()).toISOString(),
        error: beforeDispatch ? "Desktop closed before dispatching the trusted action."
          : "Desktop closed before recording the outcome. Check the destination before retrying." });
      syncApproval(st, row);
      for (const charge of m.pending) {
        if (charge.status !== "waiting" || charge.serverId !== "builtin:x402" || charge.args?.requestApprovalId !== row.id) continue;
        Object.assign(charge, { status: "failed", decidedAt: row.decidedAt,
          error: "The initial POST did not reach a confirmed local outcome. No charge was dispatched." });
        syncApproval(st, charge);
      }
    }
  });

  const visible = ({ token, env, ...s }) => ({ ...s, hasToken: !!token, envNames: s.envNames || [] });
  async function secrets(server) {
    return { token: server.token ? await decrypt(server.token) : "", env: server.env ? JSON.parse(await decrypt(server.env)) : {} };
  }
  function drop(id) { const c = live.get(id); if (!c) return; clearTimeout(c.timer); live.delete(id); Promise.resolve(c.client.close?.()).catch(() => {}); }
  async function withClient(server, fn, signal) {
    let entry = live.get(server.id);
    if (!entry) {
      const credentials = await secrets(server);
      signal?.throwIfAborted();
      entry = { client: await openClient(server, credentials, signal) };
      if (signal?.aborted) {
        await Promise.resolve(entry.client.close?.()).catch(() => {});
        signal.throwIfAborted();
      }
      live.set(server.id, entry);
    }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => drop(server.id), IDLE_MS);
    entry.timer.unref?.();
    try { return await fn(entry.client); } catch (e) { if (!signal?.aborted) drop(server.id); throw e; }
  }

  async function discover(server) {
    const listed = await withClient(server, (c) => server.freefall
      ? c.listTools(undefined, { timeout: 15000 }) : c.listTools());
    const prior = new Map((server.tools || []).map((t) => [t.name, t]));
    if (server.freefall) return freefall.discover(listed.tools || [], prior);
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
    return register(server);
  }

  async function addFreefall({ consent, executable }) {
    if (consent !== true) throw Error("Review Freefall screen sharing before connecting.");
    if ((read().servers || []).some(s => s.freefall)) throw Error("Freefall is already connected.");
    if ((read().servers || []).length >= MAX_SERVERS) throw Error("Remove a connector before adding another.");
    return register({ id: crypto.randomUUID(), name: "Freefall", freefall: true,
      transport: "command", command: freefall.command(executable), args: ["mcp"], created: new Date(now()).toISOString() });
  }

  async function register(server) {
    try { server.tools = await discover(server); server.status = "connected"; server.error = null; }
    catch (e) {
      drop(server.id);
      if (server.freefall && e.code === "ENOENT")
        throw Error("Freefall CLI not found. Install it and enter the full executable path.");
      throw Error("Couldn't connect: " + clean(e.message, 240));
    }
    server.lastSeen = new Date(now()).toISOString();
    try {
      write((m, st) => {
        if (server.freefall) {
          if (m.servers?.some(s => s.freefall)) throw Error("Freefall is already connected.");
          const prime = st.personalAgents?.agents?.find(a => a.primary);
          if (!prime) throw Error("Open Prime to finish setting up your primary agent, then try again.");
          if ((prime.connectors || []).length >= 8) throw Error("Remove a connector from Prime before adding Freefall.");
          prime.connectors = [...(prime.connectors || []), server.id];
        }
        m.servers = [...(m.servers || []), server];
      });
    } catch (e) { drop(server.id); throw e; }
    return visible(server);
  }
  async function refresh(id) {
    const server = find(id);
    drop(id);
    let tools, error = null;
    try { tools = await discover(server); } catch (e) { if (server.freefall) drop(id); error = clean(e.message, 240); }
    write((m) => { const s = (m.servers || []).find((x) => x.id === id); if (!s) return;
      if (tools) { s.tools = tools; s.lastSeen = new Date(now()).toISOString(); }
      s.status = error ? "error" : "connected"; s.error = error; });
    return visible(find(id));
  }
  function remove(id) {
    drop(id);
    write((m, st) => {
      m.servers = (m.servers || []).filter((x) => x.id !== id);
      for (const row of m.pending || []) {
        if (row.serverId !== id || row.status !== "waiting") continue;
        Object.assign(row, { status: "failed", decidedAt: new Date(now()).toISOString(), error: "The connector was removed before approval." });
        syncApproval(st, row);
      }
      trimApprovalHistory(m);
      for (const a of st.personalAgents?.agents || []) a.connectors = (a.connectors || []).filter((c) => c !== id);
    });
    return true;
  }
  function setPolicy(id, tool, policy) {
    if (!POLICIES.includes(policy)) throw Error("Choose Allow, Ask first or Off.");
    if (policy === "allow" && find(id).freefall) throw Error("Freefall requires approval for each call.");
    write((m) => { const t = (m.servers || []).find((x) => x.id === id)?.tools?.find((x) => x.name === tool); if (!t) throw Error("That tool is gone. Refresh the connector."); t.policy = policy; });
    return visible(find(id));
  }
  function log(entry) {
    try { onLog?.(entry); } catch {}
    write((m) => { m.log = [{ at: new Date(now()).toISOString(), ...entry }, ...(m.log || [])].slice(0, MAX_LOG); });
  }

  async function execute(server, tool, args, beforeDispatch = () => {}, signal, context = {}) {
    signal?.throwIfAborted();
    // Risk Fork enforcement runs before the connector can open a session or
    // dispatch. The bound approval identity is verified against the pending
    // operation so a reused or cross-session approval cannot authorize it.
    if (riskFork) {
      await riskFork.authorize({
        route: "mcp.tool_call",
        tool: riskForkTool(server.id || server.name, tool.name),
        args: args || {},
        identity: {
          agentId: context.agentId,
          conversationId: context.conversationId,
          runId: context.runId,
          approvalId: context.approvalId,
        },
        mcp: { serverRef: server.id || server.name, origin: server.url, trust: "unknown" },
      });
    }
    screenPrivacy?.checkTool(tool.name);
    let key;
    try {
      const result = await withClient(server, (c) => {
        signal?.throwIfAborted();
        // A view can start while an approval, policy check or CLI launch waits.
        screenPrivacy?.checkTool(tool.name);
        beforeDispatch();
        signal?.throwIfAborted();
        key = screenPrivacy?.begin(server.id, tool.name);
        return c.callTool({ name: tool.name, arguments: args || {} }, undefined, { timeout: 120000, signal });
      }, signal);
      const text = resultText(result);
      if (result?.isError) throw Error(clean(text, 400));
      if (server.freefall) return freefall.format(tool.name, args, result, MAX_RESULT,
        tasks => screenPrivacy?.observe(server.id, key, tasks));
      return text;
    } finally { if (key) screenPrivacy.finish(key); }
  }

  // Tools an agent may use: the agent's connectors, minus tools set to Off.
  function toolsFor(serverIds) {
    const ids = new Set(serverIds || []);
    const out = [];
    for (const s of read().servers || []) {
      if (!ids.has(s.id) || (s.freefall && s.status !== "connected")) continue;
      for (const t of s.tools || []) if (t.policy !== "off") out.push({ wire: wireName(s, t), serverId: s.id, serverName: s.name, tool: t.name, policy: t.policy,
        description: (s.name + ": " + (t.description || t.title || t.name)).slice(0, 400) + (t.policy === "ask" ? " (The user must approve each call.)" : ""), parameters: t.schema });
    }
    return out;
  }

  function assertAgentConnector(agentId, serverId) {
    if (agentId && !getState().personalAgents?.agents?.find(a => a.id === agentId)?.connectors?.includes(serverId))
      throw Error("This agent is no longer allowed to use that connector.");
  }

  function assertFreefallRequest(server, tool, agentId, conversationId) {
    if (server.status !== "connected" || tool.policy !== "ask")
      throw Error("Refresh Freefall and use Ask first for each call.");
    if (!agentId || !conversationId || !getState().conversations?.some(c => c.id === conversationId && c.agentId === agentId))
      throw Error("Request Freefall from the assigned agent’s chat so you can review it.");
  }

  function heldApproval(request, exceptId) {
    const fingerprint = operationKey(request);
    return (read().pending || []).find(row => row.id !== exceptId && row.serverId === request.serverId && heldEffect(row) &&
      (row.operationKey || operationKey(row)) === fingerprint)?.id;
  }

  // Called from an agent's turn. Ask-first tools post an approval card and return without running.
  async function call({ serverId, tool, args, agentId = null, agentName = "", conversationId = null, signal }) {
    signal?.throwIfAborted();
    assertAgentConnector(agentId, serverId);
    const server = find(serverId);
    const t = (server.tools || []).find((x) => x.name === tool);
    if (!t || t.policy === "off") throw Error("That tool is turned off.");
    if (server.freefall) assertFreefallRequest(server, t, agentId, conversationId);
    screenPrivacy?.checkTool(tool);
    const safeArgs = server.freefall ? freefall.prepare(tool, args === undefined ? {} : args)
      : args && typeof args === "object" && !Array.isArray(args) ? structuredClone(args) : {};
    if (JSON.stringify(safeArgs).length > 16000) throw Error("The tool input is too large.");
    const operation = { serverId, tool, args: safeArgs };
    const blocking = (exceptId) => heldApproval(operation, exceptId);
    const blocked = () => {
      const receiptId = blocking();
      return receiptId && { effectStatus: "unknown", receiptId,
        message: "This operation already has a running or unknown approval. Check its receipt before retrying." };
    };
    const existing = blocked();
    if (existing) return existing;
    const assertCurrent = (exceptId) => {
      signal?.throwIfAborted();
      assertAgentConnector(agentId, serverId);
      const current = find(serverId);
      const currentTool = current.tools?.find(x => x.name === tool);
      if (!currentTool || currentTool.policy !== t.policy || definitionKey(current, currentTool) !== definitionKey(server, t))
        throw Error("The connector tool definition or policy changed. Refresh and request it again.");
      if (blocking(exceptId)) throw Error("An approval for this operation is already running or unknown.");
    };
    const run = (authorization, trustQuote) =>
      runAuthorized({ ...operation, serverName: server.name, agentId, agentName, conversationId, authorization, trustQuote, toolDefinition: definitionKey(server, t) },
        ({ approvalId, args, markDispatched }) => execute(server, t, args, () => {
          assertCurrent(approvalId);
          markDispatched();
        }, signal, { agentId, conversationId, approvalId }));
    let trust = null;
    if (!server.freefall && t.policy === "ask" && trustCheck && conversationId) {
      // Nod's trust check: run it now only if your own recent words in this conversation ask for exactly this.
      trust = await trustCheck({ conversationId, agentId, agentName, app: server.name, tool, description: t.description || t.title || "", args: safeArgs, signal }).catch(() => null);
      signal?.throwIfAborted();
      if (trust?.decision === "allow") {
        try {
          const text = await run("trusted-request", trust.quote);
          log({ serverId, server: server.name, tool, agentName, result: "ran", trust: "allowed by your request: “" + clean(trust.quote, 160) + "”" });
          return { result: text, allowedBy: trust.quote };
        } catch (e) {
          log({ serverId, server: server.name, tool, agentName, result: "failed", error: clean(e.message, 240), trust: "allowed by your request" });
          throw e;
        }
      }
    }
    if (t.policy === "ask") {
      const held = blocked();
      if (held) return held;
      assertCurrent();
      const pendingId = queue({ serverId, serverName: server.name, tool, args: safeArgs, agentId, agentName, conversationId,
        why: trust?.reason, toolDefinition: definitionKey(server, t) });
      log({ serverId, server: server.name, tool, agentName, result: "waiting for approval" });
      return { needsApproval: true, pendingId, message: "This needs the user's approval. An approval card was added to the conversation; tell the user what you asked to do and that it will run when they approve it." };
    }
    try {
      const text = await run("connector-policy");
      log({ serverId, server: server.name, tool, agentName, result: "ran" });
      return { result: text };
    } catch (e) {
      log({ serverId, server: server.name, tool, agentName, result: "failed", error: clean(e.message, 240) });
      throw e;
    }
  }

  function saveApproval({ serverId, serverName, tool, args, agentId = null, agentName = "", conversationId = null, why = "", toolDefinition = null, intentKey = null, authorization = "trusted-request", trustQuote = "" }, status) {
    const pending = { id: crypto.randomUUID(), serverId, serverName, tool, args: structuredClone(args), agentId,
      agentName: clean(agentName, 80), conversationId, created: new Date(now()).toISOString(), status,
      ...(status === "running" ? { startedAt: new Date(now()).toISOString(), authorization, trustQuote: String(trustQuote || "").slice(0, 300) } : {}),
      ...(why ? { why: clean(why, 240) } : {}), ...(toolDefinition ? { toolDefinition } : {}), ...(intentKey ? { intentKey } : {}) };
    pending.operationKey = operationKey(pending);
    write((m, st) => {
      m.pending ??= [];
      for (const row of m.pending) {
        if (row.status === "waiting" && approvalExpired(row, now())) {
          Object.assign(row, { status: "expired", decidedAt: pending.created });
          syncApproval(st, row);
        }
      }
      const open = m.pending.filter(approvalOpen);
      if (open.some(row => heldEffect(row) && (row.operationKey || operationKey(row)) === pending.operationKey))
        throw Object.assign(Error("This operation already has a held approval. Verify its outcome before repeating it."), { effectStatus: "unknown" });
      // A known 402 advances one wallet intent to its charge step while the approved POST is still finishing.
      const walletTransition = intentKey && tool === "pay" && open.some(p => p.intentKey === intentKey && p.tool === "request" && p.status === "running");
      if (open.length >= MAX_ACTIVE_APPROVALS && !walletTransition)
        throw Error("The approval queue is full. Resolve waiting or unknown approvals first.");
      m.pending.unshift(pending);
      syncApproval(st, pending);
      trimApprovalHistory(m);
    });
    return pending;
  }

  // The renderer decides by ID. Only the exact host-stored request goes to the executor.
  function queue(request) {
    return saveApproval(request, "waiting").id;
  }

  function finish(p, status, output, error) {
    return write((m, st) => {
      const row = m.pending.find(y => y.id === p.id);
      if (!row || row.status !== "running") return false;
      Object.assign(row, { status, decidedAt: new Date(now()).toISOString(), error });
      const chat = syncApproval(st, row);
      if (chat) {
        chat.updated = row.decidedAt;
        const detail = status === "completed" ? " returned:\n" + output
          : status === "unknown" ? " has an unknown outcome: " + error
            : status === "awaiting-external-approval" ? " is waiting for approval at the destination: " + error
              : " failed before confirmation: " + error;
        chat.messages.push({ role: "assistant", kind: "mcp-tool-result", created: chat.updated,
          content: p.serverName + " · " + p.tool + detail,
          mcpCall: { pendingId: p.id, server: p.serverName, tool: p.tool, status },
          ...(p.agentName ? { agentId: p.agentId, agentName: p.agentName } : {}) });
      }
      trimApprovalHistory(m);
      return true;
    });
  }

  // Host only. The caller has already checked the user's words or free cap.
  // Commit the bound operation before a tool can reach its dispatch boundary.
  async function runAuthorized(request, worker) {
    const p = saveApproval(request, "running");
    let dispatched = false;
    const markDispatched = (refs) => {
      write(m => {
        const current = m.pending?.find(row => row.id === p.id);
      if (dispatched || current?.status !== "running" || current.dispatchedAt ||
            current.authorization !== p.authorization || operationKey(current) !== p.operationKey ||
            current.agentId !== p.agentId || current.conversationId !== p.conversationId ||
            current.trustQuote !== p.trustQuote || current.toolDefinition !== p.toolDefinition || m.pending.some(row => row.id !== p.id && heldEffect(row) &&
              (row.operationKey || operationKey(row)) === p.operationKey))
          throw Error("The trusted action changed or is no longer eligible to run.");
        current.dispatchedAt = new Date(now()).toISOString();
        if (refs?.quoteId) current.quoteId = clean(refs.quoteId, 128);
        if (refs?.providerId) current.providerId = clean(refs.providerId, 128);
      });
      dispatched = true;
    };
    let value, failure, status = "completed";
    try {
      value = await worker({ approvalId: p.id, agentId: p.agentId, conversationId: p.conversationId,
        args: structuredClone(p.args), markDispatched });
      if (["unknown", "failed", "awaiting-external-approval"].includes(value?.effectStatus)) status = value.effectStatus;
      else if (value?.status === "approval_required") status = "awaiting-external-approval";
      else if (!dispatched) throw Error("The trusted tool returned without reaching its dispatch boundary.");
    } catch (error) {
      failure = error;
      status = dispatched ? "unknown" : "failed";
    }
    let output = p.authorization === "connector-policy" ? "Completed under the connector's Allow policy."
      : p.authorization === "free-cap" ? "Completed with a zero-cost cap."
        : "Completed using the current request.";
    if (value?.receipt_id) output += " Provider receipt " + clean(value.receipt_id, 128) + ".";
    const detail = failure?.message || value?.message || "Desktop could not confirm the outcome.";
    try {
      if (!finish(p, status, output, status === "completed" ? null : clean(detail, 400)))
        throw Error("The trusted action checkpoint is missing.");
    } catch (error) {
      const resultStatus = dispatched ? "unknown" : "failed";
      try { finish(p, resultStatus, "", "Desktop could not record the trusted action's outcome."); } catch {}
      throw Object.assign(Error("Desktop could not record the trusted action's outcome. Check the destination before repeating it.", { cause: error }),
        { effectStatus: resultStatus });
    }
    if (failure && status === "unknown" && failure.effectStatus !== "unknown")
      throw Object.assign(Error(clean(failure.message || failure, 400), { cause: failure }), { name: failure.name || "Error", effectStatus: "unknown" });
    if (failure) throw failure;
    return value;
  }

  async function decide(pendingId, approve, { always = false } = {}) {
    const p = (read().pending || []).find(x => x.id === pendingId);
    if (!p || p.status !== "waiting") throw Error("This request was already handled.");
    const expires = approvalExpired(p, now());
    if (!approve || expires) {
      const status = approve ? "expired" : "denied";
      write((m, st) => {
        const row = m.pending.find(x => x.id === pendingId);
        Object.assign(row, { status, decidedAt: new Date(now()).toISOString() });
        const chat = syncApproval(st, row);
        if (chat && !approve) {
          chat.updated = row.decidedAt;
          chat.messages.push({ role: "assistant", kind: "mcp-tool-result", created: chat.updated,
            content: "You declined " + p.serverName + " · " + p.tool + ".",
            mcpCall: { pendingId, server: p.serverName, tool: p.tool, status },
            ...(p.agentName ? { agentId: p.agentId, agentName: p.agentName } : {}) });
        }
        trimApprovalHistory(m);
      });
      if (expires && approve) throw Error("This request expired after a day. Ask the agent again if you still want it.");
      log({ serverId: p.serverId, server: p.serverName, tool: p.tool, agentName: p.agentName, result: status });
      return { status, output: "", error: null };
    }

    write((m, st) => {
      const row = m.pending.find(x => x.id === pendingId);
      row.status = "running";
      row.startedAt = new Date(now()).toISOString();
      row.ownerApprovedAt = row.startedAt;
      syncApproval(st, row);
    });
    let status, output = "", error = null, dispatched = false;
    try {
      if (p.operationKey && operationKey(p) !== p.operationKey) throw Error("The stored approval arguments changed.");
      if (Object.hasOwn(builtins, p.serverId)) {
        if ((read().pending || []).some(row => row.id !== p.id && heldEffect(row) &&
            (row.operationKey || operationKey(row)) === (p.operationKey || operationKey(p))))
          throw Error("A previous approval still holds this operation. Verify its outcome before repeating it.");
        if (riskFork) {
          await riskFork.authorize({
            route: "mcp.tool_call",
            tool: riskForkTool(p.serverId, p.tool),
            args: p.args || {},
            identity: { agentId: p.agentId, conversationId: p.conversationId, approvalId: p.id },
            mcp: { serverRef: p.serverId, trust: "unknown" },
          });
        }
        const value = await builtins[p.serverId](p.tool, p.args, { agentId: p.agentId, agentName: p.agentName,
          conversationId: p.conversationId, approvalId: p.id });
        if (["unknown", "failed", "awaiting-external-approval"].includes(value?.effectStatus)) {
          status = value.effectStatus;
          error = clean(value.message, 400);
        } else {
          output = String(value);
        }
      } else {
        const validate = () => {
          assertAgentConnector(p.agentId, p.serverId);
          const server = find(p.serverId);
          const tool = server.tools?.find(x => x.name === p.tool);
          if (!tool || tool.policy === "off") throw Error("That tool is turned off.");
          if (server.freefall) {
            if (always) throw Error("Freefall requires approval for each call.");
            assertFreefallRequest(server, tool, p.agentId, p.conversationId);
            if (digest(freefall.prepare(p.tool, p.args)) !== digest(p.args))
              throw Error("Request a new Freefall approval with an explicit mode.");
          }
          if (!p.toolDefinition || definitionKey(server, tool) !== p.toolDefinition)
            throw Error("The connector tool definition changed. Request a fresh approval.");
          if ((read().pending || []).some(row => row.id !== p.id && heldEffect(row) &&
            row.serverId === p.serverId && (row.operationKey || operationKey(row)) === p.operationKey))
            throw Error("An approval for this operation is already running or unknown.");
          return { server, tool };
        };
        const { server, tool } = validate();
        output = await execute(server, tool, p.args, () => {
          validate();
          if (always) setPolicy(p.serverId, p.tool, "allow");
          dispatched = true;
        }, undefined, { agentId: p.agentId, conversationId: p.conversationId, approvalId: p.id });
      }
      status ??= "completed";
    } catch (e) {
      status = dispatched || e?.effectStatus === "unknown" ? "unknown" : "failed";
      error = clean(e?.message || e, 400);
    }
    finish(p, status, output, error);
    log({ serverId: p.serverId, server: p.serverName, tool: p.tool, agentName: p.agentName, result: status === "completed" ? "approved and ran" : status, error });
    return { status, output, error };
  }

  function verifyRiskForkApproval({ approvalId, identity = {}, tool, argsHash }) {
    const p = (read().pending || []).find((row) => row.id === approvalId);
    if (!p || !["running", "awaiting-external-approval"].includes(p.status)) return false;
    // Only an owner-decided card (ownerApprovedAt) or an existing owner-configured
    // authorization (connector Allow policy / owner-word trust check / free cap)
    // may satisfy a HIGH decision. A merely queued (waiting) row never can.
    if (!p.ownerApprovedAt && !["connector-policy", "trusted-request", "free-cap"].includes(p.authorization)) return false;
    if (identity.agentId && p.agentId !== identity.agentId) return false;
    if (identity.conversationId && p.conversationId !== identity.conversationId) return false;
    if (argsHash && hashActionArgs(p.args) !== argsHash) return false;
    if (tool && ![riskForkTool(p.serverId, p.tool), riskForkTool(p.serverName, p.tool), p.tool].includes(tool)) return false;
    return true;
  }

  function reconcile({ pendingId, conversationId, outcome }) {
    if (!["completed", "not_performed"].includes(outcome) || !conversationId) throw Error("Select a verified outcome.");
    return write((m, st) => {
      const row = (m.pending || []).find(x => x.id === pendingId && x.conversationId === conversationId);
      if (!row || !["unknown", "awaiting-external-approval"].includes(row.status) || !st.conversations?.some(c => c.id === conversationId))
        throw Error("This approval has no unresolved outcome to reconcile in this conversation.");
      Object.assign(row, { status: "reconciled", reconciliation: outcome, reconciledAt: new Date(now()).toISOString() });
      const chat = syncApproval(st, row);
      chat.updated = row.reconciledAt;
      chat.messages.push({ role: "assistant", kind: "mcp-tool-result", created: chat.updated,
        content: "You verified that " + row.serverName + " · " + row.tool +
          (outcome === "completed" ? " completed." : " did not run.") + " Reconciliation did not send another request.",
        mcpCall: { pendingId, server: row.serverName, tool: row.tool, status: row.status, reconciliation: outcome } });
      trimApprovalHistory(m);
      return { status: row.status, outcome };
    });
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
    if (action === "snapshot") {
      const m = read();
      const rows = (m.pending || []).filter(row => !p.conversationId || row.conversationId === p.conversationId)
        .map(({ operationKey, intentKey, toolDefinition, args, ...row }) => {
          if (row.serverId === "builtin:x402" && args?.paymentRequired) {
            const { paymentRequired, requestApprovalId, ...display } = args;
            return { ...row, args: display };
          }
          if (m.servers?.some(s => s.id === row.serverId && s.freefall)) return { ...row, args, freefall: true };
          return { ...row, args };
        });
      return { servers: (m.servers || []).map(visible), log: (m.log || []).slice(0, 30),
        pending: rows.filter(row => row.status === "waiting"),
        receipts: p.conversationId ? rows.filter(row => row.status !== "waiting") : [] };
    }
    if (action === "add") return add(p);
    if (action === "addGithub") return addGithub(p);
    if (action === "addFreefall") return addFreefall(p);
    if (action === "githubTokenUrl") return githubTokenUrl(p);
    if (action === "refresh") return refresh(String(p.id || ""));
    if (action === "remove") return remove(String(p.id || ""));
    if (action === "setPolicy") return setPolicy(String(p.id || ""), String(p.tool || ""), String(p.policy || ""));
    if (action === "approve") return decide(String(p.pendingId || ""), true, { always: p.always === true });
    if (action === "deny") return decide(String(p.pendingId || ""), false);
    if (action === "reconcile") return reconcile(p);
    throw Error("Unknown connector action.");
  }
  function close() { for (const id of [...live.keys()]) drop(id); }
  // An agent fixed its own mistake and the corrected step went through: the card for the wrong version goes away.
  function withdraw(pendingId) {
    write((m, st) => {
      const x = (m.pending || []).find((y) => y.id === pendingId && y.status === "waiting"); if (!x) return;
      x.status = "superseded"; x.decidedAt = new Date(now()).toISOString();
      syncApproval(st, x);
      trimApprovalHistory(m);
    });
  }
  return { rpc, toolsFor, call, close, queue, withdraw, heldApproval, runAuthorized, verifyRiskForkApproval };
}

module.exports = { createMcpConnectors, githubTokenUrl, checkGithubToken, GITHUB_MCP_URL, parseArgs, parseEnv, checkUrl, resultText, wireName, approvalExpired };

