"use strict";
const { isCompletionStream, readCompletionStream } = require("./inference-stream.cjs");

const PROVIDERS = Object.freeze({
  openai: {
    label: "OpenAI",
    base: "https://api.openai.com/v1",
    models: "/models",
    complete: "/chat/completions",
  },
  anthropic: {
    label: "Anthropic",
    base: "https://api.anthropic.com/v1",
    models: "/models",
    complete: "/messages",
  },
  gemini: {
    label: "Google Gemini",
    base: "https://generativelanguage.googleapis.com/v1beta",
    models: "/models",
    complete: "/models/{model}:generateContent",
  },
  openrouter: {
    label: "OpenRouter",
    base: "https://openrouter.ai/api/v1",
    models: "/models",
    complete: "/chat/completions",
  },
});

function providerOf(id) {
  const provider = Object.hasOwn(PROVIDERS, id) && PROVIDERS[id];
  if (!provider) throw new Error(`Unknown provider: ${String(id)}`);
  return provider;
}

function cloneMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0)
    throw new TypeError("messages must be a non-empty array");
  return messages.map((message) => {
    if (
      !message ||
      typeof message !== "object" ||
      !["user", "assistant", "system"].includes(message.role) ||
      typeof message.content !== "string"
    ) {
      throw new TypeError("messages must contain role and string content");
    }
    return { role: message.role, content: message.content };
  });
}

function errorFrom(provider, response, data) {
  const detail =
    data?.error?.message ||
    data?.error?.status ||
    data?.message ||
    `HTTP ${response.status}`;
  const error = new Error(`${providerOf(provider).label}: ${detail}`);
  error.status = response.status;
  error.provider = provider;
  error.data = data;
  return error;
}

function extractModels(provider, data) {
  const values = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : [];
  return values
    .filter((entry) => {
      if (
        provider === "gemini" &&
        Array.isArray(entry?.supportedGenerationMethods)
      )
        return entry.supportedGenerationMethods.includes("generateContent");
      if (
        provider === "openrouter" &&
        typeof entry?.architecture?.modality === "string"
      ) {
        const output =
          entry.architecture.modality.split("->").at(-1)?.toLowerCase() || "";
        return output.includes("text");
      }
      return true;
    })
    .map((entry) =>
      typeof entry === "string" ? entry : entry?.id || entry?.name,
    )
    .filter((id) => typeof id === "string" && id.trim())
    .map((id) => (id.startsWith("models/") ? id.slice(7) : id))
    .sort();
}

async function readJson(response) {
  const raw = await response.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { message: raw.slice(0, 500) };
  }
}

function anthropicBody(messages, model) {
  const system = messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
  const turns = messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: message.content,
    }));
  return {
    model,
    max_tokens: 1024,
    ...(system ? { system } : {}),
    messages: turns,
  };
}

function geminiBody(messages) {
  const system = messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
  const contents = messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: message.content }],
    }));
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
    generationConfig: { maxOutputTokens: 1024 },
  };
}

function extractReply(provider, data) {
  if (provider === "anthropic")
    return (
      data?.content
        ?.filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("") || ""
    );
  if (provider === "gemini")
    return (
      data?.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || "")
        .join("") || ""
    );
  return data?.choices?.[0]?.message?.content || "";
}

// Token counts (and OpenRouter's own cost) from a completion response.
function usageOf(provider, data) {
  const u = data?.usage || {};
  if (provider === "anthropic") return { inTokens: u.input_tokens || 0, outTokens: u.output_tokens || 0 };
  if (provider === "gemini") { const g = data?.usageMetadata || {}; return { inTokens: g.promptTokenCount || 0, outTokens: g.candidatesTokenCount || 0 }; }
  return { inTokens: u.prompt_tokens || 0, outTokens: u.completion_tokens || 0, ...(provider === "openrouter" && Number.isFinite(u.cost) ? { cost: u.cost } : {}) };
}

function createProviders({
  getKey,
  setKey,
  hasKey = (id) => Boolean(getKey(id)),
  fetchImpl = fetch,
  beforeCall = null,
  onUsage = null,
} = {}) {
  if (typeof getKey !== "function" || typeof setKey !== "function")
    throw new TypeError("getKey and setKey are required");
  if (typeof fetchImpl !== "function")
    throw new TypeError("fetchImpl must be a function");

  async function request(providerId, path, options = {}, onText) {
    const provider = providerOf(providerId);
    const key = getKey(providerId);
    if (!key) throw new Error(`${provider.label} API key is required.`);
    const headers = {
      Accept: "application/json",
      ...(options.body === undefined
        ? {}
        : { "Content-Type": "application/json" }),
    };
    if (providerId === "anthropic") {
      headers["x-api-key"] = key;
      headers["anthropic-version"] = "2023-06-01";
    } else if (providerId === "gemini") headers["x-goog-api-key"] = key;
    else headers.Authorization = `Bearer ${key}`;
    const timeout = AbortSignal.timeout(options.method === "POST" ? 180000 : 15000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const response = await fetchImpl(`${provider.base}${path}`, {
      ...options,
      headers,
      redirect: "error",
      signal,
    });
    const data = response.ok && onText && isCompletionStream(response)
      ? await readCompletionStream(response, { signal, onText })
      : await readJson(response);
    if (!response.ok) {
      const error = errorFrom(providerId, response, data);
      error.message = error.message.replaceAll(key, "[redacted]");
      throw error;
    }
    return data;
  }

  async function models(providerId) {
    const provider = providerOf(providerId);
    const values = new Set();
    let next;
    for (let page = 0; page < 5; page += 1) {
      const path =
        providerId === "gemini"
          ? provider.models +
            (next
              ? `?pageToken=${encodeURIComponent(next)}&pageSize=100`
              : "?pageSize=100")
          : providerId === "anthropic"
            ? provider.models +
              (next
                ? `?after_id=${encodeURIComponent(next)}&limit=100`
                : "?limit=100")
            : provider.models;
      const data = await request(providerId, path);
      for (const model of extractModels(providerId, data)) values.add(model);
      if (providerId === "gemini")
        next = typeof data.nextPageToken === "string" ? data.nextPageToken : "";
      else if (providerId === "anthropic")
        next =
          data.has_more && typeof data.last_id === "string" ? data.last_id : "";
      else next = "";
      if (!next) break;
    }
    return [...values].sort();
  }

  async function complete({ provider: providerId, model, messages, signal, onText }) {
    signal?.throwIfAborted();
    const provider = providerOf(providerId);
    const selectedModel = String(model || "").trim();
    if (!selectedModel) throw new TypeError("model is required");
    const history = cloneMessages(messages);
    const streaming = typeof onText === "function" && (providerId === "openai" || providerId === "openrouter");
    let path = provider.complete.replace(
      "{model}",
      encodeURIComponent(selectedModel),
    );
    let body;
    if (providerId === "anthropic")
      body = anthropicBody(history, selectedModel);
    else if (providerId === "gemini")
      ((path = `/models/${encodeURIComponent(selectedModel)}:generateContent`),
        (body = geminiBody(history)));
    else
      body = {
        model: selectedModel,
        messages: history,
        ...(streaming ? { stream: true, stream_options: { include_usage: true } } : {}),
        ...(providerId === "openai"
          ? { max_completion_tokens: 2048 }
          : { max_tokens: 1024 }),
      };
    const outputTokens = providerId === "openai" ? 2048 : 1024;
    // Admission is intentionally conservative: UTF-8 bytes cover CJK and code
    // more safely than character counts, while bounded per-message/request
    // overhead covers role, JSON and provider envelope tokens. This is an
    // estimate for admission only; the provider response remains authoritative.
    const inputBytes = Buffer.byteLength(JSON.stringify(history), "utf8");
    const inputTokens = inputBytes + history.length * 64 + 512;
    const admission = beforeCall?.(providerId, { model: selectedModel, messages: history, inputBytes, inTokens: inputTokens, outTokens: outputTokens, estimateBasis: "utf8-bytes-plus-bounded-overhead" });
    const started = Date.now();
    let data;
    try {
      data = await request(providerId, path, {
        method: "POST",
        body: JSON.stringify(body),
        signal,
      }, streaming ? onText : undefined);
    } catch (error) {
      admission?.release?.();
      throw error;
    }
    try {
      onUsage?.({ provider: providerId, model: selectedModel, ms: Date.now() - started, ...usageOf(providerId, data) },admission);
      signal?.throwIfAborted();
    } catch (error) {
      admission?.release?.();
      throw error;
    }
    const reply = extractReply(providerId, data);
    if (!reply.trim()) throw new Error(`${provider.label} returned no text.`);
    return reply.trim();
  }

  async function rpc(action, input = {}) {
    if (action === "list")
      return Object.entries(PROVIDERS).map(([id, provider]) => ({
        id,
        label: provider.label,
        hasKey: hasKey(id),
      }));
    if (action === "setKey") {
      const provider = providerOf(input.provider);
      if (
        typeof input.key !== "string" ||
        input.key.length > 16384 ||
        /[\r\n]/.test(input.key)
      )
        throw new TypeError(`Invalid ${provider.label} API key.`);
      setKey(input.provider, input.key);
      return { provider: input.provider, hasKey: Boolean(input.key) };
    }
    if (action === "models") return models(input.provider);
    throw new TypeError(`Unknown provider action: ${String(action)}`);
  }
  return { rpc, complete };
}

module.exports = { createProviders, PROVIDERS, usageOf };
