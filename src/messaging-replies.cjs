"use strict";
const { randomUUID } = require("node:crypto");
const { PROVIDERS } = require("./providers.cjs");
const { normalizeReply, MAX_COMMAND_CHARS } = require("./messaging-adapters.cjs");

// A gateway grants one text-only inference destination. Agent/default model
// changes do not silently transfer an existing channel's history elsewhere.
function resolveMessagingModel(state, agentId) {
  const agent = state.personalAgents?.agents?.find(a => a.id === agentId);
  if (!agent) throw Error("Choose an existing personal agent.");
  const choice = agent.model || state.settings || {};
  if (choice.provider === "starter") return { provider:"starter", model:"agoragentic-starter", label:"Included Qwen starter", destination:"This computer" };
  if (choice.provider === "library") {
    const id = choice.model || state.modelLibrary?.selected, item = state.modelLibrary?.models?.[id];
    if (!item) throw Error("Choose a downloaded local model first.");
    return { provider:"library", model:id, label:item.label || item.name || id, destination:"This computer" };
  }
  if (Object.hasOwn(PROVIDERS, choice.provider) && typeof choice.model === "string" && choice.model.trim())
    return { provider:choice.provider, model:choice.model, label:PROVIDERS[choice.provider].label + " · " + choice.model, destination:PROVIDERS[choice.provider].base };
  throw Error("Messaging replies require the included starter, a downloaded model or a supported provider API. CLI and custom server routes are not available here.");
}
function validateReplyModel(model) {
  if (!model || typeof model.model !== "string" || !model.model || !["starter","library",...Object.keys(PROVIDERS)].includes(model.provider)) throw Error("Enable the gateway with a supported reply model first.");
  return { provider:model.provider, model:model.model, resourceFallback:false };
}
// External channels get an isolated reply context. This bridge does not obtain
// personal agent memory, private chat history, connector tools or approval APIs.
function createMessagingReplies({ getState, readState = pick => pick(getState()), updateState, runnerFor, notify = () => {} }) {
  function current(request) {
    request.signal?.throwIfAborted();
    const state = readState(s => ({ personalAgents:s.personalAgents, messagingGateways:s.messagingGateways })), source = request.source || {};
    const grant = state.messagingGateways?.configs?.[source.platform];
    if (!grant?.enabled || grant.paused || grant.revision !== source.revision ||
        grant.ownerId !== source.ownerId || grant.channelId !== source.channelId || grant.agentId !== request.agentId)
      throw Error("The messaging reply grant changed.");
    const agent = state.personalAgents?.agents?.find(a => a.id === request.agentId);
    if (!agent) throw Error("Choose an existing personal agent for this gateway.");
    return { state, agent, grant };
  }
  return async function reply(request) {
    const { state, agent, grant } = current(request);
    if (typeof request.text !== "string" || !request.text.trim() || request.text.length > MAX_COMMAND_CHARS || !/^[a-f0-9-]{36}$/.test(request.runId)) throw Error("Invalid gateway message.");
    const contextId = [request.source.platform, grant.channelId, grant.ownerId, agent.id, grant.revision].join(":");
    const conversation = readState(s => s.conversations?.find(c => c.messagingContext === contextId));
    if (conversation?.messages?.some(m => m.gatewayRunId === request.runId)) throw Error("This gateway reply is already recorded. Reconcile it before retrying.");
    const confirmed = new Set((conversation?.messages || []).filter(m => m.role === "assistant" && m.kind === "gateway-reply" && m.gatewayDelivery === "confirmed").map(m => m.gatewayRunId));
    const history = (conversation?.messages || []).filter(m => confirmed.has(m.gatewayRunId) && (m.role === "user" || m.role === "assistant" && m.kind === "gateway-reply" && m.gatewayDelivery === "confirmed")).slice(-8).map(m => ({ role:m.role, content:String(m.content).slice(0,4000) }));
    const model = validateReplyModel(grant.replyModel);
    const runner = await runnerFor(request.signal, model, "background", {
      onResourceWait: details => request.onProgress?.({ type: "resource-wait", details }),
      onResourceReady: details => request.onProgress?.({ type: "model-request", details }),
    });
    current(request);
    const result = await runner.complete([
      { role:"system", content:"You are " + String(agent.name || "Agent").slice(0,80) + ", replying through an explicitly enabled messaging gateway. You have no tools, private memory, personal chat history or background automation in this reply context. Answer only from the supplied conversation. Never claim to have browsed, run a tool, sent another message, approved an action or scheduled work. If asked to do those things, explain that the user must open Desktop. Do not invent sources or completion evidence." },
      ...history, { role:"user", content:request.text },
    ], request.signal);
    current(request);
    if (typeof result !== "string" || !result.trim()) throw Error("The selected model returned no reply.");
    const text = normalizeReply(request.source.platform, result), at = new Date().toISOString();
    let conversationId;
    updateState(next => {
      const now = next.messagingGateways?.configs?.[request.source.platform];
      if (request.signal?.aborted || !now?.enabled || now.paused || now.revision !== grant.revision) throw Error("The messaging reply stopped before delivery.");
      next.conversations ??= [];
      let chat = next.conversations.find(c => c.messagingContext === contextId);
      if (!chat) { chat = { id:randomUUID(), title:agent.name + " · " + request.source.platform + " replies", messagingContext:contextId, messages:[], created:at }; next.conversations.push(chat); }
      if (chat.messages.some(m => m.gatewayRunId === request.runId)) throw Error("This gateway reply is already recorded.");
      const provenance = { platform:request.source.platform, channelId:grant.channelId, messageId:request.source.messageId };
      // External text must retain its provenance in every local consumer, not
      // just the outbound prompt. Personal memory learns only Desktop turns.
      chat.messages.push({role:"user",kind:"gateway-input",content:request.text,created:at,privateWork:true,privateMemory:true,gatewayRunId:request.runId,gatewaySource:provenance},
        {role:"assistant",content:text,created:at,privateWork:true,privateMemory:true,gatewayRunId:request.runId,gatewaySource:provenance,model:runner.model||null,kind:"gateway-reply",gatewayDelivery:"prepared"});
      chat.updated=at;conversationId=chat.id;
    });
    // Prepared is not sent: the gateway ledger separately records confirmed or
    // uncertain provider delivery. No successful-post claim is made here.
    try { notify(conversationId); } catch {}
    return { text, conversationId, runId:request.runId };
  };
}
function syncMessagingReceipts({ getState, readState = pick => pick(getState()), updateState, notify = () => {} }) {
  const ledger = readState(s => s.messagingGateways?.ledger || {});
  const terminal = new Set(["completed", "unknown", "skipped"]);
  if (!Object.values(ledger).some(row => terminal.has(row.state) && !row.receiptProjected)) return;
  const byRun = new Map(Object.values(ledger).map(row => [row.runId, row]));
  const pending = readState(s => (s.conversations || []).filter(chat => chat.messagingContext && chat.messages?.some(m => m.kind === "gateway-reply" && terminal.has(byRun.get(m.gatewayRunId)?.state) && m.gatewayReceiptState !== byRun.get(m.gatewayRunId).state)).map(chat => chat.id));
  updateState(state => {
    for (const chat of state.conversations || []) {
      if (!chat.messagingContext) continue;
      for (const message of [...chat.messages]) {
        const row = byRun.get(message.gatewayRunId);
        if (message.kind !== "gateway-reply" || !terminal.has(row?.state) || message.gatewayReceiptState === row.state) continue;
        const confirmed = row.state === "completed" && Boolean(row.providerMessageId);
        const text = confirmed ? "Reply delivery confirmed by " + row.platform + ". Provider message: " + row.providerMessageId + ". Answer accuracy was not verified." : row.state === "skipped" ? "This uncertain gateway run was reconciled without resending." : "Reply delivery is unconfirmed. Check the channel before deciding what to do. Desktop will not resend it automatically.";
        message.gatewayDelivery = confirmed ? "confirmed" : row.state === "skipped" ? "skipped" : "unknown";
        message.gatewayReceiptState = row.state;
        chat.messages.push({ role:"assistant", kind:"gateway-receipt", content:text, privateWork:true, privateMemory:true, created:new Date(row.completedAt || row.at || Date.now()).toISOString(), gatewayRunId:row.runId });
      }
    }
    // This commit atomically projects chat receipts and acknowledges the ledger
    // rows. Rows with no prepared answer remain visible in the gateway ledger.
    for (const row of Object.values(state.messagingGateways?.ledger || {})) {
      if (terminal.has(row.state)) row.receiptProjected = true;
    }
  });
  for (const id of pending) try { notify(id); } catch {}
}
module.exports = { createMessagingReplies, syncMessagingReceipts, resolveMessagingModel, validateReplyModel };
