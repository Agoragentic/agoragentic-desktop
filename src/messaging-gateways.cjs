"use strict";
const { randomUUID } = require("node:crypto");
const { createSlackAdapter, createDiscordAdapter, normalizeReply } = require("./messaging-adapters.cjs");
const PREFIX = "/agora ";
const COMMAND_PREFIXES = ["!agora ", PREFIX];
const PLATFORMS = new Set(["slack", "discord"]);
const MAX_PAGES = 20, LEDGER_LIMIT = 2048;
const DEFAULT_AGENT_TIMEOUT_MS = 120000;
const PROGRESS_STAGES = new Set(["resource-wait", "model-request", "sending"]);
const readState = (getState) => getState().messagingGateways || { configs: {}, ledger: {} };
const compareMessageId = (a, b) => { const x = String(a || ""), y = String(b || ""); if (/^\d+$/.test(x) && /^\d+$/.test(y)) { try { return BigInt(x) < BigInt(y) ? -1 : BigInt(x) > BigInt(y) ? 1 : 0; } catch {} } return x.localeCompare(y); };
const safeId = (v, n = 160) => typeof v === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(v) ? v : null;
function commandText(message, gateway) {
  if (message.channelId !== gateway.channelId || message.authorId !== gateway.ownerId || message.automated) return null;
  const prefix = COMMAND_PREFIXES.find(prefix => message.text.startsWith(prefix));
  return prefix ? message.text.slice(prefix.length).trim() : null;
}
function readFailure(error) {
  switch (error?.botAccess) {
    case "token_revoked": return "The bot token was revoked. Stop replies and enable them with a valid token.";
    case "token_expired": return "The bot token expired. Stop replies and enable them with a valid token.";
    case "invalid_auth": return "The provider rejected the bot token. Check the token and enable replies again.";
    case "not_in_channel":
    case "missing_scope": return "The bot lacks permission to read this channel. Check its membership and permissions.";
    default: return "The gateway check did not complete. Review the connection and try again.";
  }
}

function resourceReasonCode(details) {
  const reason = String(details?.reason || "").toLowerCase();
  if (/busy|active|engine/.test(reason)) return "engine-busy";
  if (/memory|vram|ram|headroom|pressure/.test(reason)) return "memory-headroom";
  if (/resource|admission|paused|available|constrained/.test(reason)) return "resource-admission";
  return "unknown-resource";
}

function createMessagingGateways({ getState, updateState, encrypt, decrypt, send, adapters = {}, now = () => Date.now(), agentTimeoutMs = DEFAULT_AGENT_TIMEOUT_MS, onLedgerChange = null } = {}) {
  if (typeof getState !== "function" || typeof updateState !== "function" || typeof encrypt !== "function" || typeof decrypt !== "function" || typeof send !== "function") throw new TypeError("gateway dependencies are required");
  const active = new Map(), enabling = new Map(), enableIntent = new Map(); let closed = false;
  const write = fn => { const result = updateState(s => fn(s.messagingGateways ??= { configs: {}, ledger: {} })); if (typeof onLedgerChange === "function") onLedgerChange(); return result; };
  const trimLedger = s => { const rows = Object.entries(s.ledger || {}); const unresolved = rows.filter(([, v]) => ["unknown", "reserved"].includes(v.state) || !v.receiptProjected && ["completed", "skipped"].includes(v.state)); const projected = rows.filter(([, v]) => v.receiptProjected === true && ["completed", "skipped"].includes(v.state)).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)); if (rows.length <= LEDGER_LIMIT) return; const slots = Math.max(0, LEDGER_LIMIT - unresolved.length); s.ledger = Object.fromEntries([...unresolved, ...projected.slice(0, slots)]); };
  const config = platform => readState(getState).configs?.[platform];
  const adapterFor = async (platform, c) => {
    const token = await decrypt(c.token);
    if (adapters[platform]) return adapters[platform](token);
    return platform === "slack" ? createSlackAdapter({ token }) : createDiscordAdapter({ token });
  };
  async function establishBaseline(platform, revision, candidate, intent) {
    const controller = new AbortController(); enabling.set(platform, { revision, controller });
    try {
      const adapter = await adapterFor(platform, candidate);
      controller.signal.throwIfAborted();
      const result = await adapter.history({ channelId: candidate.channelId, signal: controller.signal });
      controller.signal.throwIfAborted();
      const current = config(platform);
      if (closed || enableIntent.get(platform) !== intent || !current || current.revision !== revision || current.enabling !== true) throw Error("Gateway configuration changed during baseline.");
      const newest = (result.messages || []).map(m => m.id).filter(Boolean).sort(compareMessageId).at(-1) || null;
      write(s => { const row = s.configs[platform]; if (!row || row.revision !== revision || row.enabling !== true) throw Error("Gateway configuration changed during baseline."); row.enabled = true; row.enabling = false; row.baselineMessageId = newest; row.checkpointMessageId = newest; row.baselineInitialized = true; row.lastReadAt = now(); row.lastReadKind = "baseline"; row.lastError = null; });
      return { enabled: true, status: "baseline_set", ignored: (result.messages || []).length };
    } catch (error) {
      write(s => { const row = s.configs[platform]; if (row?.revision === revision && row.enabling === true) delete s.configs[platform]; });
      throw error;
    } finally { if (enabling.get(platform)?.revision === revision) enabling.delete(platform); }
  }
  async function pages(adapter, channelId, signal, after, firstOnly = false) {
    const all = [], seen = new Set(); let cursor = null, cursorMode = "cursor";
    for (let page = 0; page < MAX_PAGES; page++) {
      signal?.throwIfAborted();
      const result = await adapter.history({ channelId, cursor: cursorMode === "cursor" ? cursor : null, before: cursorMode === "before" ? cursor : null, after, signal });
      for (const message of result.messages || []) { if (!message.id || seen.has(message.id)) continue; seen.add(message.id); all.push(message); if (after && cursorMode === "before" && compareMessageId(message.id, after) <= 0) return all; }
      if (firstOnly || !result.nextCursor) return all;
      cursor = String(result.nextCursor); cursorMode = result.cursorMode || "cursor";
    }
    throw Error("Messaging history exceeded the bounded page limit; no messages were skipped.");
  }
  async function poll(platform) {
    const c = config(platform);
    if (!c?.enabled || c.paused) return { status: c?.paused ? "paused" : "stopped" };
    const controller = new AbortController(), epoch = c.revision, runKey = platform + ":" + epoch;
    if (active.has(runKey)) return { status: "busy" };
    if (c.nextPollAt && now() < c.nextPollAt) return { status: "backoff", retryAt: c.nextPollAt };
    active.set(runKey, controller);
    try {
      write(s => { const row=s.configs[platform];if(row?.revision===epoch){row.nextPollAt=now()+60000;row.lastCheckedAt=now();} });
      const adapter = await adapterFor(platform, c);
      let messages;
      if (platform === "slack" && c.baselineInitialized) {
        // One history page per minute also works with Slack's restricted tier.
        // Preserve a partial collection across polls/restarts; never advance the
        // delivery checkpoint until the entire bounded range is collected.
        const pending=c.pendingHistory || {messages:[],cursor:null,pages:0};
        if (pending.pages>=MAX_PAGES) throw Error("Messaging history exceeded the bounded page limit; no messages were skipped.");
        const result=await adapter.history({channelId:c.channelId,cursor:pending.cursor,after:c.checkpointMessageId,signal:controller.signal});
        controller.signal.throwIfAborted();if(config(platform)?.revision!==epoch)throw Error("Gateway configuration changed.");
        // Stage only eligible command content. Other messages need an identity
        // for checkpoint ordering, not their author, text or thread metadata.
        const staged=result.messages.map(m=>commandText(m, c) !== null?m:{id:m.id,channelId:c.channelId,authorId:"",automated:true,text:""});
        const combined=[...pending.messages,...staged];
        if(combined.length>MAX_PAGES*100)throw Error("Messaging history exceeded the bounded page limit; no messages were skipped.");
        if(result.nextCursor){write(s=>{const row=s.configs[platform];if(row?.revision===epoch)row.pendingHistory={messages:combined,cursor:result.nextCursor,pages:pending.pages+1};});return {status:"collecting",count:combined.length};}
        messages=[...new Map(combined.map(message=>[message.id,message])).values()];
      } else messages=await pages(adapter,c.channelId,controller.signal,c.checkpointMessageId||null,!c.baselineInitialized);
      controller.signal.throwIfAborted();
      messages.sort((a,b)=>compareMessageId(a.id,b.id));
      const fresh = config(platform); if (!fresh || fresh.revision !== epoch || !fresh.enabled) throw Error("Gateway configuration changed.");
      if (!fresh.baselineInitialized) { const newest = messages.at(-1)?.id || null; write(s => { const row = s.configs[platform]; if (row?.revision === epoch) { row.baselineMessageId = newest; row.checkpointMessageId = newest; row.baselineInitialized = true; row.lastReadAt = now(); row.lastReadKind = "baseline"; row.lastError = null; } }); return { status: "baseline_set", ignored: messages.length }; }
      // Commit only after the complete range is available, independently of
      // whether any reply is subsequently requested, generated or delivered.
      write(s => {
        const row = s.configs[platform];
        if (!row?.enabled || row.revision !== epoch) throw Error("Gateway configuration changed.");
        delete row.pendingHistory;
        row.lastReadAt = now();
        row.lastReadKind = "history";
        row.lastError = null;
      });
      const after = messages.filter(m => !fresh.checkpointMessageId || compareMessageId(m.id, fresh.checkpointMessageId) > 0);
      for (const message of after) {
        if (controller.signal.aborted || config(platform)?.revision !== epoch) return { status: "unknown", reason: "Gateway changed during processing." };
        const body = commandText(message, fresh);
        if (body === null) { write(s => { const row = s.configs[platform]; if (row?.revision === epoch) row.checkpointMessageId = message.id; trimLedger(s); }); continue; }
        const id = `${platform}:${fresh.channelId}:${message.id}`;
        const prior = readState(getState).ledger?.[id];
        if (prior?.state === "completed" || prior?.state === "skipped") { write(s => { const row = s.configs[platform]; if (row?.revision === epoch) row.checkpointMessageId = message.id; trimLedger(s); }); continue; }
        if (prior?.state === "unknown" || prior?.state === "reserved") { write(s => { const row = s.configs[platform]; if (row?.revision === epoch) { row.paused = true;row.pauseReceiptId=id; } }); return { status: "paused", reason: "An earlier gateway run is unresolved." }; }
        if (Object.values(readState(getState).ledger || {}).filter(v => ["unknown", "reserved"].includes(v.state) || !v.receiptProjected && ["completed","skipped"].includes(v.state)).length >= LEDGER_LIMIT) { write(s => { const row = s.configs[platform]; if (row?.revision === epoch) row.paused = true; }); return { status: "paused", reason: "Unresolved gateway receipt limit reached." }; }
        const runId = randomUUID();
        write(s => { s.ledger[id] = { id, runId, state: "reserved", at: now(), platform, channelId:fresh.channelId, ownerId:fresh.ownerId, revision:epoch, messageId: message.id, progress:{ stage:"model-request", at:now() } }; trimLedger(s); });
        let phase = "model-request", terminal = false;
        const progress = event => {
          if (terminal || !event || !PROGRESS_STAGES.has(event.type)) return;
          const stage = event.type, reasonCode = stage === "resource-wait" ? resourceReasonCode(event.details) : undefined;
          phase = stage;
          write(s => { const item=s.ledger[id]; if (!item || item.state !== "reserved" || item.runId !== runId || item.revision !== epoch) return; item.progress = reasonCode ? { stage, reasonCode, at:now() } : { stage, at:now() }; });
        };
        let result;
        let timeout;
        try {
          const work = send({ agentId: fresh.agentId, replyModel: fresh.replyModel, text: body, source: { platform, channelId: fresh.channelId, ownerId: fresh.ownerId, messageId: message.id, revision: epoch }, runId, signal: controller.signal, onProgress: progress });
          result = await Promise.race([work, new Promise((_, reject) => { timeout = setTimeout(() => { controller.abort(); reject(Error("Agent gateway reply timed out.")); }, agentTimeoutMs); })]);
        }
        catch { terminal = true; write(s => { const item=s.ledger[id]; if (item) { item.state = "unknown"; item.failureStage = phase; } const row = s.configs[platform]; if (row?.revision === epoch) row.paused = true; }); return { status: "unknown", runId }; }
        finally { clearTimeout(timeout); }
        if (controller.signal.aborted || config(platform)?.revision !== epoch) { terminal = true; write(s => { const item=s.ledger[id]; if (item) { item.state = "unknown"; item.failureStage = phase; } }); return { status: "unknown", runId }; }
        const text = normalizeReply(platform, typeof result === "string" ? result : result?.text);
        if (!text || typeof text !== "string") { terminal = true; write(s => { const item=s.ledger[id]; if (item) { item.state = "unknown"; item.failureStage = phase; } const row = s.configs[platform]; if (row?.revision === epoch) row.paused = true; }); return { status: "unknown", runId }; }
        if (controller.signal.aborted || config(platform)?.revision !== epoch) { terminal = true; write(s => { const item=s.ledger[id]; if (item) { item.state = "unknown"; item.failureStage = phase; } }); return { status: "unknown", runId }; }
        progress({ type:"sending" });
        try { const sent = await adapter.send({ channelId: fresh.channelId, text, threadId: platform === "slack" ? message.threadId || message.id : undefined, signal: controller.signal });
          if (!safeId(sent?.id)) throw Error("The provider did not confirm the reply.");
          write(s => { s.ledger[id].providerMessageId = sent.id; });
        }
        catch { terminal = true; write(s => { const item=s.ledger[id]; if (item) { item.state = "unknown"; item.failureStage = phase; } const row = s.configs[platform]; if (row?.revision === epoch) row.paused = true; }); return { status: "unknown", runId }; }
        terminal = true;
        write(s => { s.ledger[id].state = "completed"; s.ledger[id].receiptProjected = false; s.ledger[id].completedAt = now(); const row = s.configs[platform]; if (row?.revision === epoch) row.checkpointMessageId = message.id; trimLedger(s); });
      }
      return { status: "idle" };
    } catch (error) { write(s=>{const row=s.configs[platform];if(row?.revision===epoch){row.lastError=readFailure(error);if(error.retryAfterMs)row.nextPollAt=now()+Math.max(60000,error.retryAfterMs);}});if(error.retryAfterMs)return {status:"backoff"};throw error; }
    finally { active.delete(runKey); }
  }
  async function rpc(action, input = {}) {
    if (closed) throw Error("Messaging gateways are closed.");
    const platform = String(input.platform || ""); if (!PLATFORMS.has(platform) && !["snapshot", "tick", "recover", "reconcile", "projectReceipt"].includes(action)) throw Error("Choose Slack or Discord.");
    if (action === "snapshot") {
      // Derive the configuration match from one snapshot. A re-enabled bot
      // may share a channel with a prior grant but has a different revision.
      const { configs = {}, ledger = {} } = readState(getState);
      const gateways = Object.fromEntries(Object.entries(configs).map(([platform, c]) => [platform, {
        enabled:Boolean(c.enabled), paused:Boolean(c.paused), channelId:c.channelId, ownerId:c.ownerId,
        agentId:c.agentId, replyModel:c.replyModel, lastCheckedAt:c.lastCheckedAt, nextPollAt:c.nextPollAt,
        lastReadAt:c.enabled ? c.lastReadAt : undefined, lastReadKind:c.enabled ? c.lastReadKind : undefined,
        lastError:c.lastError, pendingHistory:c.pendingHistory ? { count:c.pendingHistory.messages.length } : null,
      }]));
      const receipts = Object.values(ledger).map(item => {
        const { id, runId, state, at, platform, channelId, messageId, providerMessageId, completedAt, progress, failureStage } = item;
        const c = configs[platform];
        const currentConfiguration = Boolean(c?.enabled && c.revision && c.revision === item.revision &&
          channelId === c.channelId && item.ownerId === c.ownerId);
        return { id, runId, state, at, platform, channelId, currentConfiguration, messageId,
          ...(providerMessageId ? { providerMessageId } : {}), ...(completedAt != null ? { completedAt } : {}),
          ...(progress ? { progress } : {}), ...(failureStage ? { failureStage } : {}),
          receiptProjected:item.receiptProjected === true };
      });
      return { gateways, receipts };
    }
    if (action === "enable") {
      const channelId = safeId(input.channelId), ownerId = safeId(input.ownerId), agentId = safeId(input.agentId), token = String(input.token || "");
      if (!channelId || !ownerId || !agentId) throw Error("Choose a valid channel, owner and agent before enabling replies.");
      if (!token.trim()) throw Error(`Enter the ${platform === "slack" ? "Slack" : "Discord"} bot token before enabling replies.`);
      if (input.confirmOwnerChannel !== true) throw Error("Confirm the owner, channel and model destination before enabling replies.");
      const model = input.replyModel && typeof input.replyModel === "object" ? { provider: safeId(input.replyModel.provider), model:typeof input.replyModel.model === "string" && input.replyModel.model.length<=240 && !/[\r\n]/.test(input.replyModel.model) ? input.replyModel.model : null, label:String(input.replyModel.label||input.replyModel.model||"").slice(0,320), destination:String(input.replyModel.destination||"").slice(0,240) } : null;
      if (!model?.provider || !model.model) throw Error("Pin the reply model before enabling this gateway.");
      const intent = (enableIntent.get(platform) || 0) + 1; enableIntent.set(platform, intent); enabling.get(platform)?.controller.abort();
      const encrypted = await encrypt(token), revision = randomUUID();
      if (closed || enableIntent.get(platform) !== intent) throw Error("Gateway enable superseded.");
      write(s => { s.configs[platform] = { enabled: false, enabling: true, paused: false, channelId, ownerId, agentId, replyModel: model, token: encrypted, revision, baselineMessageId: null, checkpointMessageId: null, baselineInitialized: false }; });
      return establishBaseline(platform, revision, { channelId, token: encrypted }, intent);
    }
    if (action === "stop") { enableIntent.set(platform, (enableIntent.get(platform) || 0) + 1); for (const [key, c] of active) if (key.startsWith(platform + ":")) c.abort(); enabling.get(platform)?.controller.abort(); write(s => { if (s.configs[platform]) { s.configs[platform].enabled = false; s.configs[platform].enabling = false; s.configs[platform].revision = randomUUID(); } }); return { enabled: false }; }
    if (action === "recover") { write(s => { for (const item of Object.values(s.ledger || {})) if (item.state === "reserved") { item.state = "unknown"; item.receiptProjected=false; const c = s.configs[item.platform]; if (c && item.channelId===c.channelId && item.ownerId===c.ownerId && item.revision===c.revision) {c.paused = true;c.pauseReceiptId=item.id;} } }); return { status: "recovered" }; }
    if (action === "resume") { write(s => { const c = s.configs[platform]; if (c) { c.paused = false; c.revision = randomUUID(); } }); return { status: "resumed" }; }
    if (action === "projectReceipt") { const id = safeId(input.id); write(s => { const item = s.ledger[id]; if (!item || !["completed", "skipped", "unknown", "reserved"].includes(item.state)) throw Error("Unknown gateway receipt."); item.receiptProjected = true; }); return { status: "projected", id }; }
    if (action === "reconcile") {
      const id = safeId(input.id), decision = String(input.decision || "");
      if (!id || decision !== "accept-unknown") throw Error("Explicitly acknowledge the unresolved outcome before advancing.");
      write(s => { const item = s.ledger[id], c = item && s.configs[item.platform]; if (!item || item.state !== "unknown") throw Error("No unresolved gateway receipt matches this request."); item.state = "skipped"; item.receiptProjected = false; if(c && (c.pauseReceiptId===id || item.channelId===c.channelId && item.ownerId===c.ownerId && item.revision===c.revision)){if(c.checkpointMessageId===null || compareMessageId(item.messageId,c.checkpointMessageId||"")>0)c.checkpointMessageId=item.messageId;const remaining=Object.values(s.ledger).find(v=>v.state==="unknown"&&v.platform===item.platform&&v.revision===c.revision);c.paused=Boolean(remaining);c.pauseReceiptId=remaining?.id||null;if(!remaining)c.revision=randomUUID();} trimLedger(s); });
      return { status: "skipped", id };
    }
    if (action === "poll" || action === "start") return poll(platform);
    if (action === "tick") return Promise.all(Object.keys(readState(getState).configs || {}).filter(id => readState(getState).configs[id]?.enabled).map(id => poll(id)));
    throw Error("Unknown messaging gateway action.");
  }
  return { rpc, close: async () => { closed = true; for (const [platform] of enabling) enableIntent.set(platform, (enableIntent.get(platform) || 0) + 1); for (const c of active.values()) c.abort(); for (const pending of enabling.values()) pending.controller.abort(); enabling.clear(); } };
}
module.exports = { createMessagingGateways, PREFIX, PLATFORMS };
