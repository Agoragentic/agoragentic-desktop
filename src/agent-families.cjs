"use strict";

const DEFAULT_ORIGIN = "http://127.0.0.1:47831";
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIONS = new Set(["pause", "resume", "approve", "release", "revoke", "retire"]);
const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10000;

function createAgentFamilies({
  token = process.env.AGORAGENTIC_FAMILY_TOKEN || "",
  origin = DEFAULT_ORIGIN,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== "function") throw Error("Desktop cannot access the family control transport.");
  let parsed;
  try { parsed = new URL(String(origin)); } catch { throw Error("Family control origin must be a loopback HTTP URL."); }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" ||
      parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/") throw Error("Family control origin must use HTTP loopback 127.0.0.1.");
  const base = parsed.toString().replace(/\/+$/, "");

  function auth() {
    if (!TOKEN_RE.test(String(token)))
      throw Error("Set AGORAGENTIC_FAMILY_TOKEN to the owner bearer token before opening Agent families.");
    return { Authorization: "Bearer " + token, Accept: "application/json" };
  }
  async function request(pathname, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(base + pathname, {
        ...options, redirect: "error", signal: controller.signal,
        headers: { ...auth(), ...(options.headers || {}) },
      });
      const declared = Number(response.headers?.get?.("content-length") || response.headers?.["content-length"] || 0);
      if (declared > MAX_RESPONSE_BYTES) throw Error("Family control response is too large.");
      let text;
      if (response.body) {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > MAX_RESPONSE_BYTES) throw Error("Family control response is too large.");
          chunks.push(chunk);
        }
        text = Buffer.concat(chunks).toString("utf8");
      } else text = await response.text();
      if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) throw Error("Family control response is too large.");
      let body = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = null; }
      if (!response.ok) throw Error(body?.error || body?.message || `Family control request failed (${response.status}).`);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw Error("Invalid family control response.");
      return body;
    } catch (error) {
      if (error?.name === "AbortError") throw Error("Family control request timed out after 10 seconds.");
      throw error;
    } finally { clearTimeout(timer); }
  }
  async function rpc(action, input = {}) {
    if (action === "list") return request("/v1/families");
    if (action === "capabilities") return request("/v1/capabilities");
    if (action === "preview") {
      if (!input.mandate || typeof input.mandate !== "object" || Array.isArray(input.mandate)) throw Error("A family mandate is required.");
      return request("/v1/families/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mandate: input.mandate }) });
    }
    if (action === "deploy") {
      if (!input.mandate || typeof input.mandate !== "object" || Array.isArray(input.mandate) || typeof input.digest !== "string") throw Error("A family mandate and preview digest are required.");
      return request("/v1/families", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mandate: input.mandate, digest: input.digest }) });
    }
    if (action === "snapshot") {
      if (!UUID_RE.test(String(input.rootId || ""))) throw Error("A valid family root ID is required.");
      return request("/v1/families/" + encodeURIComponent(input.rootId));
    }
    if (action === "control") {
      const rootId = String(input.rootId || ""), target = String(input.target || ""), command = String(input.action || "");
      if (!UUID_RE.test(rootId) || !UUID_RE.test(target)) throw Error("A valid family root and target ID are required.");
      if (!ACTIONS.has(command)) throw Error("Unsupported family control action.");
      return request("/v1/families/" + encodeURIComponent(rootId) + "/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: command, target }),
      });
    }
    throw Error("Unknown agent family action.");
  }
  return { rpc };
}

module.exports = { ACTIONS, DEFAULT_ORIGIN, createAgentFamilies };
