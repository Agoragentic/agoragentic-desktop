"use strict";

const BASE_URL = "http://127.0.0.1:43127/api/agent-os/programmatic-tool-calling/v2";
const TOKEN_ENV = "AGORAGENTIC_PTC_V2_TOKEN";
const MAX_QUERY = 160;
const MAX_LIMIT = 10;
const REQUEST_ID = /^[A-Za-z0-9_-]{12,96}$/;
const RUN_ID = /^ptc2_[a-f0-9-]{36}$/;

function tokenFrom(env = process.env) {
  const token = typeof env[TOKEN_ENV] === "string" ? env[TOKEN_ENV].trim() : "";
  return token && token.length >= 32 && token.length <= 128 && /^[A-Za-z0-9_-]+$/.test(token) ? token : "";
}

// Capture the dedicated token before Electron can spawn a renderer/child, then
// remove it from the inherited environment. Tests can still inject an env map.
const PRIVATE_PTC_TOKEN = tokenFrom(process.env);
if (Object.prototype.hasOwnProperty.call(process.env, TOKEN_ENV)) delete process.env[TOKEN_ENV];

function requestId(value) {
  const id = String(value || "").trim();
  if (!REQUEST_ID.test(id)) throw Error("Use a 12-96 character request_id.");
  return id;
}

function queryText(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_QUERY);
}

function boundedLimit(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_LIMIT ? n : 3;
}

function safeReceipt(value) {
  if (!value || typeof value !== "object") return null;
  const out = {};
  for (const key of ["run_id", "status", "code_hash", "output_hash", "started_at", "finished_at",
    "executor", "custody", "reason", "policy_hash"]) {
    if (typeof value[key] === "string") out[key] = value[key].slice(0, 512);
  }
  if (typeof value.payments_enabled === "boolean") out.payments_enabled = value.payments_enabled;
  if (Number.isFinite(value.spent_usdc)) out.spent_usdc = value.spent_usdc;
  if (Array.isArray(value.calls)) {
    out.calls = value.calls.slice(0, 20).map(event => {
      const fields = {};
      for (const key of ["at", "phase", "tool", "decision", "reason", "arguments_hash", "response_hash"]) {
        if (typeof event?.[key] === "string") fields[key] = event[key].slice(0, 256);
      }
      if (Number.isSafeInteger(event?.index)) fields.index = event.index;
      return fields;
    });
  }
  return Object.keys(out).length ? out : null;
}

async function readReply(response, token) {
  const max = 65536;
  let text;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw Error("Oversized reply");
      }
      chunks.push(value);
    }
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } else text = await response.text();
  if (text.length > max) throw Error("Oversized reply");
  // Never forward a reflected credential through discovery, error or run IPC.
  return JSON.parse(text, (key, value) => {
    if (key.includes(token) || (typeof value === "string" && value.includes(token))) {
      throw Error("Invalid reply");
    }
    return value;
  });
}

function buildProgram(query, limit = 3) {
  const text = queryText(query);
  if (!text) {
    return {
      steps: [{ id: "sources", tool: "list_external_supply_sources", args: {} }],
      result: { sources: { $ref: "sources.sources" } },
    };
  }
  return {
    steps: [
      { id: "search", tool: "search_external_marketplaces", args: { query: text, limit: boundedLimit(limit) } },
      { id: "detail", tool: "inspect_external_supply_candidate", args: { external_supply_candidate_id: { $ref: "search.results.0.candidate_id" } } },
    ],
    result: {
      id: { $ref: "detail.candidate.candidate_id" },
      summary: { $ref: "detail.candidate.public_safe_summary" },
    },
  };
}

function createPtcV2({ env, fetchImpl = globalThis.fetch, baseUrl = BASE_URL } = {}) {
  if (typeof fetchImpl !== "function") throw Error("Desktop PTC v2 requires fetch.");
  if (baseUrl !== BASE_URL) throw Error("Desktop PTC v2 uses its fixed local companion URL.");

  const readToken = () => env === undefined ? PRIVATE_PTC_TOKEN : tokenFrom(env);
  const configured = () => Boolean(readToken());
  const disabled = () => ({ enabled: false, tools: [], reason: "Set AGORAGENTIC_PTC_V2_TOKEN to opt in to the local PTC pilot." });
  const call = async (path, options = {}) => {
    const token = readToken();
    if (!token) return null;
    let response;
    try {
      response = await fetchImpl(baseUrl + path, {
        ...options,
        redirect: "error",
        signal: options.signal || AbortSignal.timeout(15000),
        headers: { ...(options.headers || {}), Authorization: "Bearer " + token, Accept: "application/json" },
      });
    } catch { throw Error("The local PTC companion is unavailable or took too long to respond."); }
    let body;
    try { body = await readReply(response, token); } catch { throw Error("The local PTC companion returned an invalid response."); }
    if (!response.ok) {
      const error = Error("The local PTC companion rejected this read-only request (HTTP " + response.status + ").");
      error.status = response.status;
      error.code = typeof body?.error === "string" ? body.error : body?.code || body?.error?.code;
      error.receipt = safeReceipt(body?.receipt);
      throw error;
    }
    return body;
  };

  return {
    configuration: () => ({ enabled: configured(), baseUrl: BASE_URL }),
    async tools({ q = "" } = {}) {
      if (!configured()) return disabled();
      const query = queryText(q);
      const path = query ? "/tools?q=" + encodeURIComponent(query) : "/tools";
      const body = await call(path);
      return { enabled: true, tools: Array.isArray(body?.tools) ? body.tools : [] };
    },
    async search({ request_id, query = "", limit = 3 } = {}) {
      if (!configured()) return { ...disabled(), result: null, receipt: null };
      let body;
      try {
        body = await call("/runs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ request_id: requestId(request_id), program: buildProgram(query, limit) }),
        });
      } catch (error) {
        if (error.status === 422 && error.code === "missing_reference") {
          return { enabled: true, result: null, receipt: error.receipt, message: "No matching candidate was available." };
        }
        throw error;
      }
      return { enabled: true, result: body?.result ?? null, receipt: safeReceipt(body?.receipt) };
    },
    async runStatus({ run_id } = {}) {
      if (!configured()) return { ...disabled(), receipt: null };
      const id = String(run_id || "");
      if (!RUN_ID.test(id)) throw Error("A valid run_id is required.");
      const body = await call("/runs/" + encodeURIComponent(id));
      return { enabled: true, receipt: safeReceipt(body?.receipt) };
    },
  };
}

module.exports = { BASE_URL, TOKEN_ENV, buildProgram, createPtcV2, tokenFrom };
