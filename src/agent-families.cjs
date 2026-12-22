"use strict";

const DEFAULT_ORIGIN = "http://127.0.0.1:47831";
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIONS = new Set(["pause", "resume", "approve", "release", "revoke", "retire"]);
const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10000;
const WORKER_POOL_RE = /^[0-9a-f]{32}$/;

function deploymentReference(requestId) {
  return typeof requestId === "string" && /^[A-Za-z0-9_-]{1,96}$/.test(requestId)
    ? "sha256:" + require("node:crypto").createHash("sha256").update(JSON.stringify(requestId)).digest("hex")
    : "unavailable";
}

function isIsoDate(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function checkWriter(value) {
  if (value !== undefined && (typeof value !== "string" || !UUID_RE.test(value) || value.toLowerCase() !== value))
    throw Error("Invalid family writer identity.");
}

function validatePgSupervisor(supervisor) {
  if (!supervisor || typeof supervisor !== "object" || Array.isArray(supervisor)) throw Error("Family control supervisor metadata is required.");
  if (supervisor.authority !== "postgresql" || supervisor.transport !== "mtls" || supervisor.workerPlacement !== "attached") throw Error("Family control backend changed or is not PostgreSQL attached-worker mode.");
  if (typeof supervisor.workerPool !== "string" || !WORKER_POOL_RE.test(supervisor.workerPool)) throw Error("Family control supervisor worker pool is invalid.");
  for (const key of ["activeWorkers", "maxWorkers", "unavailable", "families"])
    if (!Number.isSafeInteger(supervisor[key]) || supervisor[key] < 0) throw Error("Family control supervisor worker counts are invalid.");
  if (supervisor.maxWorkers < 1 || supervisor.maxWorkers > 2 || supervisor.activeWorkers > supervisor.maxWorkers || typeof supervisor.accepting !== "boolean" || !isIsoDate(supervisor.observedAt)) throw Error("Family control supervisor status is invalid.");
  checkWriter(supervisor.writerEpoch);
  return supervisor;
}

function validatePgDetail(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw Error("Invalid family control response.");
  if (body.authority !== "postgresql" || body.transport !== "mtls" || body.workerPlacement !== "attached" || typeof body.workerPool !== "string" || !WORKER_POOL_RE.test(body.workerPool) || !isIsoDate(body.observedAt) || !Number.isSafeInteger(body.revision) || body.revision < 1)
    throw Error("Family detail is missing valid PostgreSQL identity or revision metadata.");
  checkWriter(body.writerEpoch);
  return body;
}

function validatePgPreview(preview, supervisor) {
  if (!preview || typeof preview !== "object" || Array.isArray(preview) || !WORKER_POOL_RE.test(String(preview.workerPool || "")) || preview.workerPool !== supervisor?.workerPool || preview.expiresInSeconds !== 120 || typeof preview.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(preview.digest))
    throw Error("The PostgreSQL deployment preview is missing or changed its worker pool, expiry or digest.");
  checkWriter(preview.writerEpoch);
  if (preview.writerEpoch !== supervisor?.writerEpoch) throw Error("The deployment preview changed writer identity.");
  return preview;
}

function createAgentFamilies({
  token = process.env.AGORAGENTIC_FAMILY_TOKEN || "",
  origin = DEFAULT_ORIGIN,
  fetchImpl = globalThis.fetch,
  requirePostgres = false,
} = {}) {
  if (typeof fetchImpl !== "function") throw Error("Desktop cannot access the family control transport.");
  let parsed;
  try { parsed = new URL(String(origin)); } catch { throw Error("Family control origin must be a loopback HTTP URL."); }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" ||
      parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/") throw Error("Family control origin must use HTTP loopback 127.0.0.1.");
  const base = parsed.toString().replace(/\/+$/, "");
  let backendIdentity = null;

  function rememberIdentity(authority, transport, workerPool, writerEpoch) {
    const next = { authority, transport, workerPool, writerEpoch };
    if (backendIdentity && JSON.stringify(backendIdentity) !== JSON.stringify(next)) throw Error("Family control backend identity changed.");
    backendIdentity = next;
  }

  function checkLocal(value) {
    if (backendIdentity?.authority === "postgresql" || (value?.authority != null && value.authority !== "sqlite") ||
        value?.workerPool != null || value?.writerEpoch !== undefined || value?.transport === "mtls")
      throw Error("Family control backend identity changed.");
    rememberIdentity("sqlite", null, null);
  }

  function checkDetail(body, rootId) {
    if (requirePostgres || body.authority === "postgresql") {
      const detail = validatePgDetail(body);
      if (detail.rootId !== rootId) throw Error("Family control response has a different root.");
      rememberIdentity(detail.authority, detail.transport, detail.workerPool, detail.writerEpoch);
    } else checkLocal(body);
    return body;
  }

  function auth() {
    if (!TOKEN_RE.test(String(token)))
      throw Error("Set AGORAGENTIC_FAMILY_TOKEN to the owner bearer token before opening Agent families.");
    return { Authorization: "Bearer " + token, Accept: "application/json" };
  }
  async function request(pathname, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const method = String(options.method || "GET").toUpperCase();
    let requestStarted = false;
    try {
      requestStarted = true;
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
      if (!response.ok) {
        const error = Error(body?.error || body?.message || `Family control request failed (${response.status}).`);
        error.httpStatus = response.status;
        throw error;
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw Error("Invalid family control response.");
      return body;
    } catch (error) {
      if (error?.name === "AbortError") {
        const timeout = Error("Family control request timed out after 10 seconds.");
        timeout.code = "FAMILY_REQUEST_TIMEOUT";
        if (method === "POST") timeout.effectStatus = "unknown";
        throw timeout;
      }
      if (method === "POST" && requestStarted && !error?.httpStatus) {
        error.effectStatus = "unknown";
        error.code ||= "FAMILY_ACTION_UNRESOLVED";
      }
      throw error;
    } finally { clearTimeout(timer); }
  }
  async function rpc(action, input = {}) {
    if (action === "list") {
      const body = await request("/v1/families");
      if (!Array.isArray(body.families)) throw Error("Family control response is missing a family list.");
      if (requirePostgres || body.supervisor?.authority === "postgresql") {
        const supervisor = validatePgSupervisor(body.supervisor);
        rememberIdentity(supervisor.authority, supervisor.transport, supervisor.workerPool, supervisor.writerEpoch);
        if (body.families.length !== supervisor.families) throw Error("Family count changed.");
      } else checkLocal(body.supervisor);
      return body;
    }
    if (action === "capabilities") return request("/v1/capabilities");
    if (action === "preview" || action === "deploy") {
      const postgres = backendIdentity?.authority === "postgresql";
      if (postgres !== (input.mandate?.workerPlacement === "attached") || (requirePostgres && !postgres))
        throw Error("Deployment placement does not match the selected supervisor.");
    }
    if (action === "preview") {
      if (!input.mandate || typeof input.mandate !== "object" || Array.isArray(input.mandate)) throw Error("A family mandate is required.");
      const preview = await request("/v1/families/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mandate: input.mandate }) });
      if (backendIdentity?.authority === "postgresql") validatePgPreview(preview, backendIdentity);
      return preview;
    }
    if (action === "deploy") {
      if (!input.mandate || typeof input.mandate !== "object" || Array.isArray(input.mandate) || typeof input.digest !== "string") throw Error("A family mandate and preview digest are required.");
      // A lost acknowledgement can hide a committed deployment. Never replay this POST.
      const requestId = input.mandate.requestId;
      try {
        const result = await request("/v1/families", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mandate: input.mandate, digest: input.digest }) });
        if (result.writerEpoch !== backendIdentity?.writerEpoch || typeof result.rootId !== "string" || !UUID_RE.test(result.rootId))
          throw Error("Invalid deployment acknowledgement.");
        return result;
      } catch (error) {
        if (error.httpStatus >= 400 && error.httpStatus < 500 && error.httpStatus !== 408) throw error;
        // Match the owner service's hashRef(string). Only the message crosses the preload bridge.
        const ref = deploymentReference(requestId);
        throw Object.assign(Error("Unconfirmed family deployment. Request " + ref), {
          effectStatus: "unknown", code: "FAMILY_DEPLOY_UNRESOLVED",
        });
      }
    }
    if (action === "snapshot") {
      if (!UUID_RE.test(String(input.rootId || ""))) throw Error("A valid family root ID is required.");
      const body = await request("/v1/families/" + encodeURIComponent(input.rootId));
      return checkDetail(body, input.rootId);
    }
    if (action === "control") {
      const rootId = String(input.rootId || ""), target = String(input.target || ""), command = String(input.action || "");
      if (!UUID_RE.test(rootId) || !UUID_RE.test(target)) throw Error("A valid family root and target ID are required.");
      if (!ACTIONS.has(command)) throw Error("Unsupported family control action.");
      if ((requirePostgres || backendIdentity?.authority === "postgresql") && command !== "revoke" && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1)) throw Error("A fresh family revision is required for this control.");
      const body = { action: command, target };
      if (command !== "revoke") {
        if (input.expectedWriter !== backendIdentity?.writerEpoch) throw Error("Family writer changed. Review the new supervisor before continuing.");
        if (backendIdentity?.writerEpoch) body.expectedWriter = backendIdentity.writerEpoch;
      }
      if ((requirePostgres || backendIdentity?.authority === "postgresql") && command !== "revoke") body.expectedRevision = input.expectedRevision;
      try {
        const response = await request("/v1/families/" + encodeURIComponent(rootId) + "/actions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return checkDetail(response, rootId);
      } catch (error) {
        if (command === "revoke" && (!error?.httpStatus || error.httpStatus >= 500)) {
          error.effectStatus = "unknown";
          error.code ||= "FAMILY_ACTION_UNRESOLVED";
          if (!/unresolved/i.test(error.message || "")) error.message = "Family revoke outcome is unresolved. Do not retry. Inspect the owner service and manually reconcile the exact branch.";
        }
        throw error;
      }
    }
    throw Error("Unknown agent family action.");
  }
  return { rpc, identity: () => backendIdentity && { ...backendIdentity } };
}

module.exports = { ACTIONS, DEFAULT_ORIGIN, WORKER_POOL_RE, createAgentFamilies, deploymentReference, validatePgDetail, validatePgPreview, validatePgSupervisor };
