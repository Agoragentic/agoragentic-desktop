"use strict";

const MAX_MESSAGES = 40;
const MAX_TOOLS = 12;
const LOOPBACK = /^(http:)\/\/(127\.0\.0\.1|localhost)(?::\d+)?\/(?:v1|inference\/v1)\/?$/i;

function endpoint(value) {
  let url;
  try { url = new URL(String(value || "")); } catch { return null; }
  if (!LOOPBACK.test(url.href) || url.username || url.password || url.search || url.hash) return null;
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.href;
}

function textFrom(message) {
  if (!message || !Array.isArray(message.content)) return "";
  return message.content.filter((x) => x?.type === "text").map((x) => x.text).join("\n");
}

function safeMessages(messages) {
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) throw Error("Pi conversation is too large.");
  return messages.map((m) => {
    if (!m || !["system", "user", "assistant", "toolResult"].includes(m.role)) throw Error("Unsupported Pi message.");
    if (m.role === "toolResult") return { ...m, content: Array.isArray(m.content) ? m.content.slice(0, 8) : [] };
    return { ...m, content: typeof m.content === "string" ? [{ type: "text", text: m.content.slice(0, 12000) }] : m.content };
  });
}

async function runPiTurn({ endpoint: target, token = "", model, messages = [], descriptors = [], execute, signal, fetchImpl, onToolActivity, activityRunId } = {}) {
  signal?.throwIfAborted();
  const baseUrl = endpoint(target);
  if (!baseUrl) throw Error("Pi requires a local OpenAI-compatible /v1 loopback endpoint.");
  if (typeof model !== "string" || !model.trim()) throw Error("Choose a local Pi model.");
  if (!Array.isArray(descriptors) || descriptors.length > MAX_TOOLS) throw Error("Too many Pi tools.");
  if (typeof execute !== "function" && descriptors.length) throw Error("Pi tools require a host executor.");
  const names = new Set();
  const receipts = [];
  const wireToHost = new Map();
  const tools = descriptors.map((d) => {
    const name = String(d?.name || "").trim();
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) || names.has(name)) throw Error("Invalid or duplicate Pi tool.");
    names.add(name);
    const wireName = name.replace(/\./g, "__dot__");
    wireToHost.set(wireName, name);
    return {
      name: wireName,
      label: String(d.label || name).slice(0, 120),
      description: String(d.description || "Read-only Agoragentic tool").slice(0, 500),
      parameters: d.parameters && typeof d.parameters === "object" ? d.parameters : { type: "object", properties: {} },
      executionMode: "sequential",
      execute: async (id, params, toolSignal) => {
        if (++toolCalls > 16) throw Error("Pi turn exceeded its tool-call limit.");
        const startedAt = new Date().toISOString(), start = Date.now();
        const emit = async (status) => onToolActivity?.({ id, runId: activityRunId, name, status, startedAt,
          ...(status !== "started" ? { completedAt: new Date().toISOString(), elapsedMs: Date.now() - start } : {}) });
        await emit("started");
        try {
          const result = await execute(name, params, toolSignal || signal);
          const status = result?.needsApproval ? "awaiting-approval" : result?.isError || result?.ok === false ? "failed" : "completed";
          await emit(status);
          receipts.push({ name, status, elapsedMs: Date.now() - start });
          const content = typeof result === "string" ? result : JSON.stringify(result ?? null);
          return { content: [{ type: "text", text: content.slice(0, 12000) }], details: result ?? null };
        } catch (error) { await emit("failed"); throw error; }
      },
    };
  });
  const [{ Agent }, api] = await Promise.all([
    import("@earendil-works/pi-agent-core"),
    import("@earendil-works/pi-ai/api/openai-completions"),
  ]);
  const modelDef = {
    id: model.trim(), name: model.trim(), api: "openai-completions", provider: "agoragentic-local",
    baseUrl, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32768, maxTokens: 2048,
  };
  const systemPrompt = messages.filter(m=>m.role==="system").map(m=>String(m.content).slice(0,2500)).join("\n");
  const initialMessages = safeMessages(messages.filter(m=>m.role!=="system"));
  const last = initialMessages.at(-1);
  const seed = last?.role === "user" ? initialMessages.slice(0, -1) : initialMessages;
  let modelCalls = 0, toolCalls = 0;
  const stream = (m, context, options) => {
    if (signal?.aborted) throw signal.reason || Error("Pi turn cancelled.");
    if (++modelCalls > 8) throw Error("Pi turn exceeded its model-call limit.");
    const localFetch = (url,opts) => {
      if(new URL(url).origin !== new URL(baseUrl).origin)throw Error("Unexpected model server.");
      return (fetchImpl || globalThis.fetch)(url,{...opts,redirect:"error"});
    };
    return api.stream(m, context, { ...options, apiKey: token || "local", fetch: localFetch, maxRetries: 0, timeoutMs: 120000, maxTokens:512 });
  };
  const agent = new Agent({
    streamFn: stream,
    initialState: { model: modelDef, messages: seed, tools, systemPrompt: systemPrompt + "\nYou are Agoragentic Pi. Use only the provided read-only business tools; never request shell, filesystem, network, code execution, or extensions." },
    getApiKey: () => token || undefined,
  });
  const stop = () => agent.abort();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    signal?.throwIfAborted();
    const prompt = last?.role === "user" ? textFrom(last) || "Continue the conversation." : "Continue the conversation.";
    if (last?.role === "user" || !last) await agent.prompt(prompt);
    else await agent.continue();
    signal?.throwIfAborted();
    const final = agent.state.messages.at(-1);
    if (final?.stopReason === "aborted" || final?.stopReason === "error") throw Error("Pi stopped before completing the model response.");
    const text = textFrom(final);
    const called = agent.state.messages.flatMap((m) => Array.isArray(m.content) ? m.content.filter((x) => x?.type === "toolCall").map((x) => x.name) : []);
    return { text, receipts, tools: [...new Set(called.map((name) => wireToHost.get(name) || name))] };
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}

module.exports = { endpoint, runPiTurn };
