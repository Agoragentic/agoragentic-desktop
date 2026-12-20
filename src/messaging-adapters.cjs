"use strict";

const MAX_PAGE = 100;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_COMMAND_CHARS = 4000;
const clean = (v, n = 240) => String(v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, n);
function normalizeIncoming(value) { return String(value ?? "").replace(/\r\n?/g, "\n").trim().slice(0, MAX_COMMAND_CHARS).trimEnd(); }
function normalizeReply(platform, value) { const max = platform === "discord" ? 2000 : 4000; return String(value ?? "").replace(/\r\n?/g, "\n").trim().slice(0, max).trimEnd(); }
function safeToken(value) { return typeof value === "string" && value.length >= 16 && value.length <= 4096 && !/[\r\n]/.test(value); }
function boundedError(platform, status) {
  if (status === 401) return accessError("invalid_auth");
  if (status === 403) return accessError("missing_scope");
  return Error(`${platform} gateway returned HTTP ${Number(status) || 0}.`);
}
// Keep the provider payload out of both the workspace and the renderer.
function accessError(code, message = "The messaging provider denied this request.") {
  const error = Error(message);
  if (["token_expired", "token_revoked", "invalid_auth", "missing_scope", "not_in_channel"].includes(code)) error.botAccess = code;
  return error;
}
function normalize(platform, row, channelId) {
  if (!row || typeof row !== "object" || Array.isArray(row) || typeof (platform === "slack" ? row.ts : row.id) !== "string" || !/^\d+(?:\.\d+)?$/.test(platform === "slack" ? row.ts : row.id)) throw Error(`${platform} returned an invalid message identity.`);
  const content = platform === "slack" ? row.text : row.content;
  if (typeof content !== "string") throw Error(`${platform} returned an invalid message body.`);
  if (platform === "slack") return { id: clean(row.ts, 80), channelId: clean(row.channel?.id || channelId, 100), authorId: clean(row.user, 100), automated: Boolean(row.bot_id || row.subtype || (row.type && row.type !== "message")), text: normalizeIncoming(row.text), createdAt: row.ts ? new Date(Number(row.ts) * 1000).toISOString() : "", threadId: row.thread_ts || null };
  return { id: clean(row.id, 100), channelId: clean(row.channel_id || channelId, 100), authorId: clean(row.author?.id || row.authorId || row.user_id, 100), automated: Boolean(row.author?.bot || row.webhook_id || (row.type !== undefined && row.type !== 0)), text: normalizeIncoming(row.content), createdAt: row.timestamp ? new Date(row.timestamp).toISOString() : "", threadId: row.thread_id || null };
}
function createHttp({ platform, token, fetchImpl = fetch }) {
  if (!safeToken(token)) throw Error("Messaging gateway token is invalid.");
  const auth = platform === "slack" ? { Authorization: `Bearer ${token}` } : { Authorization: `Bot ${token}` };
  async function request(url, init = {}) {
    const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000);
    const response = await fetchImpl(url, { ...init, signal, redirect: "error", headers: { Accept: "application/json", ...auth, ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers || {}) } });
    if (!response.body?.getReader) throw Error(`${platform} gateway returned an unsupported response.`);
    const reader = response.body.getReader(); let size = 0; const chunks = [];
    const abort=()=>{void reader.cancel().catch(()=>{});}; signal.addEventListener("abort",abort,{once:true});
    try {
      signal.throwIfAborted();
      while (true) { const part = await reader.read(); signal.throwIfAborted(); if (part.done) break; size += part.value.byteLength; if (size > MAX_RESPONSE_BYTES) { await reader.cancel().catch(() => {}); throw Error(`${platform} gateway response exceeded the preview limit.`); } chunks.push(Buffer.from(part.value)); }
    } finally { signal.removeEventListener("abort",abort); reader.releaseLock(); }
    const raw = Buffer.concat(chunks).toString("utf8");
    if (!response.ok) { const error = boundedError(platform, response.status); if (response.status === 429) { const retry = Number(response.headers.get("retry-after")); error.retryAfterMs = Number.isFinite(retry) ? Math.max(1000, retry * 1000) : platform === "slack" ? 60000 : 30000; } throw error; }
    let data; try { data = raw ? JSON.parse(raw) : {}; } catch { throw Error(`${platform} gateway returned invalid JSON.`); }
    if (platform === "slack" && data.ok === false) throw accessError(data.error, "Slack rejected the gateway request.");
    return data;
  }
  return { request };
}
function createSlackAdapter({ token, fetchImpl } = {}) {
  const { request } = createHttp({ platform: "slack", token, fetchImpl });
  return {
    platform: "slack",
    async history({ channelId, cursor, after, signal } = {}) {
      const q = new URLSearchParams({ channel: channelId, limit: "15", ...(after ? { oldest: after } : {}), ...(cursor ? { cursor } : {}) });
      const data = await request(`https://slack.com/api/conversations.history?${q}`, { signal });
      if (data.ok !== true || !Array.isArray(data.messages)) throw Error("Slack returned an invalid history response.");
      if (data.has_more === true && !data.response_metadata?.next_cursor) throw Error("Slack history is incomplete but supplied no continuation cursor.");
      return { messages: data.messages.map((m) => normalize("slack", m, channelId)), nextCursor: clean(data.response_metadata?.next_cursor, 200) || null, cursorMode: "cursor" };
    },
    async send({ channelId, text, threadId, signal } = {}) {
      const data = await request("https://slack.com/api/chat.postMessage", { method: "POST", signal, body: JSON.stringify({ channel: channelId, text: normalizeReply("slack", text), unfurl_links: false, unfurl_media: false, link_names: false, ...(threadId ? { thread_ts: threadId } : {}) }) });
      if (data.ok !== true || typeof data.ts !== "string" || !/^\d+(?:\.\d+)?$/.test(data.ts) || data.ts.length > 80 || (data.channel != null && data.channel !== channelId)) throw Error("Slack did not confirm the reply.");
      return { id: clean(data.ts, 80) };
    },
  };
}
function createDiscordAdapter({ token, fetchImpl } = {}) {
  const { request } = createHttp({ platform: "discord", token, fetchImpl });
  return {
    platform: "discord",
    async history({ channelId, cursor, after, before, signal } = {}) {
      const q = new URLSearchParams({ limit: String(MAX_PAGE), ...((before || cursor) ? { before: before || cursor } : {}) });
      const rows = await request(`https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}/messages?${q}`, { signal });
      if (!Array.isArray(rows)) throw Error("Discord returned an invalid history response.");
      const messages = rows.map((m) => normalize("discord", m, channelId));
      return { messages, nextCursor: messages.length === MAX_PAGE ? messages.at(-1)?.id || null : null, cursorMode: "before" };
    },
    async send({ channelId, text, signal } = {}) {
      const data = await request(`https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}/messages`, { method: "POST", signal, body: JSON.stringify({ content: normalizeReply("discord", text), allowed_mentions: { parse: [] } }) });
      if (typeof data.id !== "string" || !/^\d{1,100}$/.test(data.id) || (data.channel_id != null && data.channel_id !== channelId)) throw Error("Discord did not confirm the reply.");
      return { id: clean(data.id, 100) };
    },
  };
}
module.exports = { MAX_PAGE, MAX_COMMAND_CHARS, clean, normalizeIncoming, normalizeReply, normalize, createSlackAdapter, createDiscordAdapter };
