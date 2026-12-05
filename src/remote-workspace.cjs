"use strict";
// Read-only workspace sharing is opt-in and independent of agent tool authority.
const http = require("node:http");
const { randomUUID, randomBytes, timingSafeEqual } = require("node:crypto");
const { sshTarget, sshWorkspaceFetch } = require("./remote-workspace-ssh.cjs");
const SCHEMA = "agoragentic.workspace.read.v1";
const MAX_BYTES = 256 * 1024;
const text = (value, size = 160) => typeof value === "string" ? value.slice(0, size) : "";
const same = (a, b) => typeof a === "string" && typeof b === "string" && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
function endpoint(value) {
  const u = new URL(value);
  if (u.username || u.password || u.search || u.hash || !["", "/"].includes(u.pathname)) throw Error("Use the server origin without credentials, a path or query.");
  if (u.protocol !== "https:" && !(u.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(u.hostname))) throw Error("Use HTTPS, or a loopback address through SSH.");
  return u.origin;
}
function limit(value, fallback = 20) {
  const n = value === undefined || value === null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > 50) throw Error("Choose a page size between 1 and 50.");
  return n;
}
function workspaceRead(state, share, operation, input = {}) {
  const selected = new Set(share.conversationIds || []);
  const chats = (state.conversations || []).filter(c => selected.has(c.id));
  const count = limit(input.limit), offset = Number(input.offset || 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) throw Error("Invalid page offset.");
  if (operation === "capabilities") return { schema: SCHEMA, hostId: share.hostId, label: text(share.label || "Desktop"), operations: ["sessions", "messages", "models", "schedules"], readOnly: true };
  if (operation === "sessions") {
    const query = text(input.query, 160).toLowerCase();
    const matches = chats.filter(c => !query || text(c.title, 1000).toLowerCase().includes(query) || (c.messages || []).some(m => text(m.content, 20000).toLowerCase().includes(query)));
    return { entries: matches.slice(offset, offset + count).map(c => ({ id: text(c.id), title: text(c.title), updated: text(c.updated), messageCount: (c.messages || []).length })), next: offset + count < matches.length ? offset + count : null };
  }
  if (operation === "messages") {
    const chat = chats.find(c => c.id === input.id);
    if (!chat) throw Error("This conversation is not shared.");
    const rows = chat.messages || [];
    return { entries: rows.slice(offset, offset + count).map(m => ({ role: m.role === "user" ? "user" : "assistant", content: text(m.content, 4000), created: text(m.created) })), next: offset + count < rows.length ? offset + count : null };
  }
  if (operation === "models") return { entries: [ { id: "starter", label: "Built-in starter", provider: "starter" }, ...Object.values(state.modelLibrary?.models || {}).map(m => ({ id: text(m.id), label: text(m.label || m.name || m.id), provider: "library" })) ].slice(0, 50) };
  if (operation === "schedules") {
    const goalChats = new Map();
    for (const chat of state.conversations || []) for (const message of (chat.messages || []).slice(-128)) {
      if (message.goalId && !goalChats.has(message.goalId)) goalChats.set(message.goalId, chat.id);
    }
    const rows = [
      ...(state.chatSchedules || []).map(s => ({ ...s, kind: "Chat schedule" })),
      ...(state.agentScans || []).map(s => ({ ...s, kind: "Source scan" })),
      ...(state.roomSkills || []).filter(s => s.schedule || s.sourceTrigger?.enabled).map(s => ({ ...s, kind: "Room skill", next: s.nextRunAt || s.sourceTrigger?.nextPollAt, lastRun: (state.roomSkillRuns || []).find(r => r.skillId === s.id) })),
      ...(state.goalRoutines || []).map(s => ({ ...s, kind: "Goal routine", conversationId: (state.primeGoals || []).find(g => g.id === s.goalId)?.conversationId || goalChats.get(s.goalId), next: s.nextRunAt, lastRun: s.lastRun || s.history?.[0] })),
    ].filter(s => selected.has(s.conversationId));
    return { entries: rows.slice(offset, offset + count).map(s => ({ id: text(s.id), kind: s.kind, conversationId: text(s.conversationId), enabled: s.enabled === true, next: s.next ?? null, lastRun: s.lastRun ? { result: text(s.lastRun.result) || text(s.lastRun.status), started: s.lastRun.startedAt ?? s.lastRun.at ?? null, completed: s.lastRun.completedAt ?? s.lastRun.finishedAt ?? null } : null })), next: offset + count < rows.length ? offset + count : null };
  }
  throw Error("This workspace supports read operations only.");
}
async function responseJson(response) {
  if (!response.ok) throw Error("Remote workspace returned HTTP " + response.status + ".");
  if (!response.headers.get("content-type")?.includes("application/json")) throw Error("Remote workspace returned an unsupported response.");
  const reader = response.body.getReader(); let length = 0; const chunks = [];
  try { while (true) { const r = await reader.read(); if (r.done) break; length += r.value.length; if (length > MAX_BYTES) throw Error("Remote response exceeds the preview limit."); chunks.push(Buffer.from(r.value)); } }
  finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function createRemoteWorkspaces({ getState, updateState, encrypt, decrypt, fetchImpl = fetch, sshFetch = sshWorkspaceFetch, serverFactory = http.createServer }) {
  let server = null, actualPort = null, serving = null, stopped = false;
  const pending = new Map(), active = new Map(); let transition = Promise.resolve();
  const read = () => getState().remoteWorkspaces || { connections: [] };
  const write = fn => updateState(s => fn(s.remoteWorkspaces ??= { connections: [] }));
  function serial(fn) { const result = transition.then(fn); transition = result.catch(() => {}); return result; }
  const publicConnection = ({ token, ...row }) => row;
  function receipt(hostId, operation, result) {
    write(s => { s.receipts = [...(s.receipts || []), { id: randomUUID(), hostId, operation, result, at: new Date().toISOString() }].slice(-100); });
  }
  async function closeServer(instance) {
    if (instance) { instance.closeAllConnections?.(); await new Promise(resolve => instance.close(resolve)); }
  }
  async function stopServer() {
    const old = server; server = null; actualPort = null; serving = null;
    await closeServer(old);
  }
  async function bindServer(port) {
    const instance = serverFactory((req, res) => {
      const reply = (status, data) => { let body = JSON.stringify(data); if (Buffer.byteLength(body) > MAX_BYTES) { status = 413; body = JSON.stringify({error:"Preview limit exceeded"}); } res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body), "cache-control": "no-store", "x-content-type-options": "nosniff" }); res.end(body); };
      const current = read().share;
      const share = serving?.share;
      if (stopped || instance !== server || req.method !== "GET" || req.headers.origin || !current?.enabled || current.revision !== share?.revision || !same(req.headers.authorization, "Bearer " + serving?.key)) return reply(403, { error: "Access denied" });
      try {
        const url = new URL(req.url, "http://127.0.0.1");
        const operation = /^\/v1\/workspace\/([a-z]+)$/.exec(url.pathname)?.[1];
        if (!operation) return reply(404, { error: "Unsupported operation" });
        reply(200, { schema: SCHEMA, hostId: share.hostId, data: workspaceRead(getState(), current, operation, Object.fromEntries(url.searchParams)) });
      } catch { reply(400, { error: "Invalid or unshared read request" }); }
    });
    instance.requestTimeout = 15000; instance.headersTimeout = 10000; instance.maxHeadersCount = 20;
    await new Promise((resolve, reject) => { instance.once("error", reject); instance.listen(port, "127.0.0.1", resolve); });
    return instance;
  }
  async function startServer() {
    const share = read().share;
    if (stopped || !share?.enabled || server) return;
    const key = await decrypt(share.token), candidate = await bindServer(share.port);
    if (stopped) { await closeServer(candidate); return; }
    serving = { share, key }; server = candidate; actualPort = candidate.address().port;
  }
  async function remote(row, operation, input = {}, signal) {
    const base = endpoint(row.url), url = new URL("/v1/workspace/" + operation, base);
    for (const key of ["id", "query", "limit", "offset"]) if (input[key] !== undefined) url.searchParams.set(key, String(input[key]));
    const token = row.plainToken ?? await decrypt(row.token);
    const request = { method: "GET", headers: { Authorization: "Bearer " + token, Accept: "application/json" }, redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) };
    const result = await responseJson(await (row.ssh ? sshFetch(row.ssh, url, request) : fetchImpl(url, request)));
    if (result.schema !== SCHEMA || typeof result.hostId !== "string" || !/^[a-f0-9-]{36}$/.test(result.hostId) || (row.hostId && result.hostId !== row.hostId)) throw Error("The remote host identity changed. Reconnect and review it.");
    return result;
  }
  const ready = serial(startServer).catch(() => {});
  function snapshot() {
    const state = read();
    return { connections: (state.connections || []).map(publicConnection), sharing: { enabled: Boolean(server), configured: state.share?.enabled === true, port: actualPort, hostId: state.share?.hostId || null, conversationIds: state.share?.conversationIds || [] }, conversations: (getState().conversations || []).map(c => ({ id: c.id, title: text(c.title) })), receipts: state.receipts || [] };
  }
  async function rpc(action, input = {}) {
    await ready;
    if (stopped) throw Error("Remote workspaces are closed.");
    if (action === "snapshot") return snapshot();
    if (action === "share") return serial(async () => {
      if (stopped) throw Error("Remote workspaces are closed.");
      if (input.confirmReadAccess !== true || !Array.isArray(input.conversationIds) || input.conversationIds.length > 100) throw Error("Select conversations and acknowledge read access first.");
      const ids = [...new Set(input.conversationIds)];
      if (!ids.length || ids.some(id => !getState().conversations.some(c => c.id === id))) throw Error("Choose existing conversations to share.");
      const port = Number(input.port ?? 18766);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Choose a port from 1024 to 65535.");
      const token = randomBytes(32).toString("base64url"), encrypted = await encrypt(token);
      if (stopped) throw Error("Remote workspaces are closed.");
      const share = { enabled: true, revision: randomUUID(), hostId: read().share?.hostId || randomUUID(), label: text(input.label || "Desktop"), conversationIds: ids, port, token: encrypted };
      const previous = server;
      const candidate = server && actualPort === port ? server : await bindServer(port);
      try {
        if (stopped) throw Error("Remote workspaces are closed.");
        write(s => { s.share = share; });
      } catch (error) { if (candidate !== previous) await closeServer(candidate); throw error; }
      serving = { share, key: token }; server = candidate; actualPort = candidate.address().port;
      const result = { ...snapshot(), accessKey: token };
      if (previous !== candidate) await closeServer(previous);
      return result;
    });
    if (action === "stopSharing") return serial(async () => { write(s => { if (s.share) s.share = { ...s.share, enabled: false, token: null, revision: randomUUID() }; }); await stopServer(); return rpc("snapshot"); });
    if (action === "probe") {
      const ssh = input.transport === "ssh" ? sshTarget(input.ssh || {}) : null;
      const url = ssh ? "http://127.0.0.1:" + ssh.workspacePort : endpoint(input.url), token = String(input.token || "");
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw Error("Enter the remote Desktop access key.");
      const found = await remote({ url, ssh, plainToken: token }, "capabilities");
      if (found.data?.schema !== SCHEMA || found.data.readOnly !== true || !Array.isArray(found.data.operations)) throw Error("Remote workspace capabilities are incompatible.");
      const ticket = randomUUID(); pending.clear(); pending.set(ticket, { url, ssh, token: await encrypt(token), hostId: found.hostId, label: text(found.data.label), expires: Date.now() + 120000 });
      return { ticket, hostId: found.hostId, label: text(found.data.label), operations: found.data.operations.filter(x => ["sessions", "messages", "models", "schedules"].includes(x)) };
    }
    if (action === "connect") {
      const offer = pending.get(input.ticket); pending.delete(input.ticket);
      if (!offer || offer.expires < Date.now() || input.confirmHostId !== offer.hostId) throw Error("Probe the server and confirm its host identity first.");
      const { expires, ...data } = offer;
      write(s => { s.connections = [...(s.connections || []), { ...data, id: randomUUID(), revision: randomUUID() }]; });
      return rpc("snapshot");
    }
    if (action === "disconnect") {
      write(s => { s.connections = (s.connections || []).filter(c => c.id !== input.id); });
      for (const request of active.values()) if (request.id === input.id) request.controller.abort();
      return rpc("snapshot");
    }
    if (action === "cancelRead") {
      const request = active.get(input.requestId);
      if (request) request.controller.abort();
      return { cancelled: Boolean(request) };
    }
    if (action === "read") {
      if (!["sessions", "messages", "models", "schedules"].includes(input.operation)) throw Error("Only workspace reads are supported.");
      const row = read().connections?.find(c => c.id === input.id);
      if (!row) throw Error("Connect this workspace first.");
      const requestId = input.requestId || randomUUID();
      if (!/^[a-f0-9-]{36}$/.test(requestId) || active.has(requestId)) throw Error("Invalid or active remote read identity.");
      const controller = new AbortController(); active.set(requestId, { id: row.id, controller });
      try {
        const result = await remote(row, input.operation, input.query || {}, controller.signal);
        controller.signal.throwIfAborted();
        if (stopped || !read().connections?.some(c => c.id === row.id && c.revision === row.revision)) throw Error("The connection changed before this read finished.");
        receipt(row.hostId, input.operation, "completed");
        return { hostId: row.hostId, observedAt: new Date().toISOString(), untrusted: true, data: result.data };
      } catch (error) { throw Error(controller.signal.aborted ? "Remote read cancelled." : error.message.replace(/Bearer\s+\S+/gi, "[redacted]")); }
      finally { active.delete(requestId); }
    }
    throw Error("Unknown remote workspace action.");
  }
  async function close() { stopped = true; pending.clear(); for (const r of active.values()) r.controller.abort(); await serial(stopServer); }
  return { rpc, close };
}
module.exports = { createRemoteWorkspaces, workspaceRead, endpoint, SCHEMA };
