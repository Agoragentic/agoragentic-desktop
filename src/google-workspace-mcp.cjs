"use strict";

const { randomUUID } = require("node:crypto");

const PROTOCOL = "2026-07-28";
const TASK_TTL = 5 * 60_000;
const APPROVAL_TTL = 2 * 60_000;
const MAX_BYTES = 512 * 1024;
const PAGE_SIZE = 10;
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/";
const ENDPOINT = Object.freeze({
  gmail: "https://gmailmcp.googleapis.com/mcp/v1",
  calendar: "https://calendarmcp.googleapis.com/mcp/v1",
});
const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const DRIVE_FIELDS = "nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime,webViewLink)";
const OPTIONS = new Set(["ALLOW_ONCE", "DENY_ONCE"]);

function workspaceError(code, message) {
  return Object.assign(new Error(message), { code });
}

function invalidResponse() {
  return workspaceError("GOOGLE_WORKSPACE_RESPONSE", "Google Workspace returned an unsupported response.");
}

function inputError() {
  return workspaceError("GOOGLE_WORKSPACE_INPUT", "Invalid Google Workspace task input.");
}

const GOOGLE_ERROR_MESSAGES = Object.freeze({
  serviceDisabled: "Google Workspace service is unavailable for this project. Enable the required Google API in the publisher project and try again.",
  insufficientScope: "Google Workspace denied this request because the grant lacks the required read-only scope. Check the configured Google OAuth grant.",
  AdminPolicyBlock: "Your Google Workspace administrator blocks this operation.",
  AccessDenied: "Google Workspace denied this request. Check account access or administrator policy.",
  unknown: "Google Workspace denied access to this operation.",
});

function googleReason(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/[-\s]/g, "_");
  if (normalized === "service_disabled" || normalized === "servicedisabled") return "serviceDisabled";
  if (["insufficient_scope", "insufficientscope", "access_token_scope_insufficient"].includes(normalized)) return "insufficientScope";
  if (["admin_policy_block", "adminpolicyblock"].includes(normalized)) return "AdminPolicyBlock";
  if (["access_denied", "accessdenied", "user_denied_action", "userdeniedaction"].includes(normalized)) return "AccessDenied";
  return null;
}

function googleDiagnosticMessage(envelope) {
  const candidates = [];
  const collectDetails = (value, domain) => {
    if (!object(value)) return;
    const details = Array.isArray(value.details) ? value.details.slice(0, 16) : [];
    for (const item of details) {
      if (!object(item) || item.domain !== domain) continue;
      candidates.push(item.reason);
    }
  };
  // MCP in-band errors are trusted only when the detail is explicitly from the
  // MCP service. Do not let an unrelated nested provider reason alter effect
  // classification or write retry policy.
  collectDetails(envelope?.result?._meta?.["google.com/error"], "mcp.googleapis.com");
  collectDetails(envelope?.error?.data?._meta?.["google.com/error"], "mcp.googleapis.com");
  // REST error bodies use Google's public ErrorInfo domain.
  collectDetails(envelope?.error, "googleapis.com");
  // An MCP HTTP 403 can contain a text error without ErrorInfo.
  // Classify only this exact public message; never reflect arbitrary provider text.
  const result = envelope?.result;
  if (result?.isError === true && Array.isArray(result.content) && result.content.length === 1 &&
      result.content[0]?.type === "text" && result.content[0].text === "Request had insufficient authentication scopes.")
    candidates.push("ACCESS_TOKEN_SCOPE_INSUFFICIENT");
  return GOOGLE_ERROR_MESSAGES[candidates.map(googleReason).find(Boolean) || "unknown"];
}

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function text(value, max = 1000) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function required(value, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0"))
    throw inputError();
  return value;
}

function rows(value, max = PAGE_SIZE) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(item => !object(item))) throw invalidResponse();
  return value.slice(0, max);
}

function safeLink(value, host) {
  try {
    const url = new URL(value);
    return url.origin === "https://" + host && !url.username && !url.password && url.href.length <= 2000 ? url.href : null;
  } catch { return null; }
}

function messageProjection(message, includeBody = false) {
  return {
    id: text(message.id, 256),
    subject: text(message.subject),
    sender: text(message.sender, 320),
    date: text(message.date, 64),
    snippet: text(message.snippet, 500),
    ...(includeBody ? { body: text(message.plaintextBody, 12_000) } : {}),
  };
}

function threadProjection(thread, includeBody = false) {
  return {
    id: text(thread.id, 256),
    messageCount: Number.isSafeInteger(thread.messageCount) ? thread.messageCount : null,
    url: safeLink(thread.viewUrl, "mail.google.com"),
    messages: rows(thread.messages, includeBody ? 20 : 1).map(message => messageProjection(message, includeBody)),
  };
}

function eventTime(time) {
  return text(time?.dateTime || time?.date, 100);
}

function driveArguments(input) {
  if (typeof input.query !== "string" || !input.query.trim() || input.query.length > 500 || /[\x00-\x1f\x7f]/.test(input.query))
    throw workspaceError("GOOGLE_WORKSPACE_INPUT", "Enter the start of a Drive file title of up to 500 characters.");
  const title = input.query.trim().replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  return { q: "trashed = false and name contains '" + title + "'", corpora: "user", spaces: "drive",
    includeItemsFromAllDrives: "false", pageSize: String(PAGE_SIZE), fields: DRIVE_FIELDS };
}

function driveProjection(data) {
  if (!object(data) || Object.hasOwn(data, "error") ||
      (data.nextPageToken !== undefined && typeof data.nextPageToken !== "string") ||
      (data.incompleteSearch !== undefined && typeof data.incompleteSearch !== "boolean")) throw invalidResponse();
  return {
    files: rows(data.files).map(row => ({
      id: text(row.id, 256), name: text(row.name), mimeType: text(row.mimeType, 128),
      modifiedAt: text(row.modifiedTime, 64), url: safeLink(row.webViewLink, "drive.google.com") || safeLink(row.webViewLink, "docs.google.com"),
    })),
    ...(data.incompleteSearch ? { incompleteSearch: true } : {}),
  };
}

function calendarArguments(input) {
  const startTime = required(input.startTime, 40), endTime = required(input.endTime, 40);
  const instant = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/;
  const start = Date.parse(startTime), end = Date.parse(endTime);
  if (!instant.test(startTime) || !instant.test(endTime) || !(end > start && end - start <= 31 * 86_400_000))
    throw inputError();
  return { calendarId: "primary", startTime, endTime, pageSize: PAGE_SIZE };
}

function replyArguments(input) {
  const messageId = required(input.messageId, 256), to = required(input.to, 320);
  if (!/^[^\s<>(),;:@]+@[^\s<>(),;:@]+\.[^\s<>(),;:@]+$/.test(to)) throw inputError();
  return {
    messageId, body: required(input.body, 12_000), to: [to],
    cc: [], bcc: [], replyAll: false, includeSignature: false,
  };
}

const OPERATIONS = Object.freeze({
  "gmail.search": {
    product: "gmail", name: "search_threads", scopes: ["gmail.readonly"], keys: ["query"], paged: true,
    args: input => ({ query: required(input.query, 500), pageSize: PAGE_SIZE, view: "THREAD_VIEW_SUMMARY" }),
    output: data => ({ threads: rows(data.threads).map(row => threadProjection(row)) }),
  },
  "gmail.thread": {
    product: "gmail", name: "get_thread", scopes: ["gmail.readonly"], keys: ["threadId"],
    args: input => ({ threadId: required(input.threadId, 256), messageFormat: "PLAIN_TEXT" }),
    output: (data, args) => {
      if (data.id !== args.threadId) throw invalidResponse();
      return threadProjection(data, true);
    },
  },
  "drive.search": {
    product: "drive", scopes: ["drive.metadata.readonly", "drive.readonly"], keys: ["query"], paged: true,
    args: driveArguments, output: driveProjection,
  },
  "calendar.list": {
    product: "calendar", name: "list_events", scopes: ["calendar.events.readonly", "calendar.readonly"],
    keys: ["startTime", "endTime"], paged: true, args: calendarArguments,
    output: data => ({ events: rows(data.events).map(row => ({
      id: text(row.id, 256), title: text(row.summary), start: eventTime(row.start), end: eventTime(row.end),
      url: safeLink(row.htmlLink, "calendar.google.com"),
    })) }),
  },
  "gmail.reply": {
    product: "gmail", name: "reply", scopes: ["gmail.send"], keys: ["messageId", "to", "body"],
    args: replyArguments, write: true,
    output: data => {
      if (!text(data.id, 256) || !text(data.threadId, 256)) throw invalidResponse();
      return { id: text(data.id, 256), threadId: text(data.threadId, 256), url: safeLink(data.viewUrl, "mail.google.com") };
    },
  },
});

function parseJson(value) {
  try { return JSON.parse(value); } catch { throw invalidResponse(); }
}

function responseId(data, id) {
  if (!object(data) || data.jsonrpc !== "2.0" || data.id !== id ||
      Object.hasOwn(data, "result") === Object.hasOwn(data, "error")) throw invalidResponse();
  return data;
}

async function readRpc(response, id, signal) {
  const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const sse = mime === "text/event-stream";
  if (!response.body || (!sse && mime !== "application/json")) throw invalidResponse();
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, buffer = "";
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  function readEvent(event) {
    const body = event.split(/\r?\n/).filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).replace(/^ /, "")).join("\n");
    if (!body) return null;
    const data = parseJson(body);
    if (object(data) && data.id === undefined && typeof data.method === "string" && data.method.startsWith("notifications/"))
      return null;
    return responseId(data, id);
  }
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        buffer += decoder.decode();
        if (!sse) return responseId(parseJson(buffer), id);
        break;
      }
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw invalidResponse();
      buffer += decoder.decode(value, { stream: true });
      if (!sse) continue;
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const event = readEvent(buffer.slice(0, boundary.index));
        if (event) return event;
        buffer = buffer.slice(boundary.index + boundary[0].length);
      }
    }
    throw invalidResponse();
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

async function readBoundedJson(response, signal) {
  const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (mime !== "application/json" || !response.body) return null;
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, body = "";
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) return null;
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    signal.throwIfAborted();
    try { return JSON.parse(body); } catch { return null; }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

function resultData(result) {
  if (object(result.structuredContent)) return result.structuredContent;
  const block = Array.isArray(result.content) && result.content.length === 1 && result.content[0];
  if (block?.type === "text" && typeof block.text === "string") {
    const decoded = parseJson(block.text);
    if (object(decoded)) return decoded;
  }
  throw invalidResponse();
}

function readPrompt(result) {
  const requests = result.inputRequests;
  const request = requests?.approval_choice;
  const form = request?.params;
  const choice = form?.requestedSchema?.properties?.approval_choice;
  if (!object(requests) || Object.keys(requests).length !== 1 ||
      request?.method !== "elicitation/create" || form?.mode !== "form" ||
      !Array.isArray(choice?.enum) || !Array.isArray(choice.enumNames) ||
      choice.enum.length !== choice.enumNames.length ||
      !choice.enum.includes("ALLOW_ONCE") || !choice.enum.includes("DENY_ONCE") ||
      typeof result.requestState !== "string" || !result.requestState || result.requestState.length > 16_384)
    throw invalidResponse();
  return {
    message: text(form.message, 5000), title: text(choice.title, 300),
    choices: choice.enum.flatMap((value, index) => OPTIONS.has(value) ? [{ value, label: text(choice.enumNames[index], 200) }] : []),
  };
}

function createGoogleWorkspaceMcp({
  acquireGrant, isGrantCurrent, onUnauthorized, authorizeReply, fetchImpl = fetch,
  now = Date.now, clientVersion,
}) {
  if (typeof acquireGrant !== "function" || typeof isGrantCurrent !== "function" ||
      typeof clientVersion !== "string" || !/^[\w.-]{1,64}$/.test(clientVersion))
    throw new TypeError("Google Workspace requires host grant hooks and a client version.");

  function createTask({ id, signal, locale } = {}) {
    required(id, 128);
    if (locale !== undefined && (typeof locale !== "string" || !/^[a-zA-Z0-9-]{1,35}$/.test(locale))) throw inputError();
    const ctl = new AbortController();
    const taskSignal = signal ? AbortSignal.any([ctl.signal, signal]) : ctl.signal;
    const deadline = now() + TASK_TTL;
    const expiry = setTimeout(() => ctl.abort(), TASK_TTL);
    expiry.unref();
    let bound = null, pending = null, cursor = null, busy = false, sequence = 0;
    const close = () => ctl.abort();
    const reset = () => {
      clearTimeout(expiry);
      pending = null;
      cursor = null;
      bound?.signal?.removeEventListener("abort", close);
      bound = null;
    };
    taskSignal.addEventListener("abort", reset, { once: true });
    if (taskSignal.aborted) reset();

    function guard() {
      if (now() >= deadline) close();
      taskSignal.throwIfAborted();
      if (bound && !isGrantCurrent(bound)) {
        close();
        throw workspaceError("GOOGLE_WORKSPACE_GRANT", "The Google Workspace connection changed. Start a new task.");
      }
    }

    async function grantFor(tool) {
      guard();
      let grant;
      try { grant = await acquireGrant(taskSignal); }
      catch {
        guard();
        throw workspaceError("GOOGLE_WORKSPACE_GRANT", "Could not acquire Google Workspace access. Reconnect to continue.");
      }
      if (!object(grant) || typeof grant.accessToken !== "string" || !grant.accessToken || /[\r\n]/.test(grant.accessToken) ||
          typeof grant.accountKey !== "string" || !grant.accountKey || grant.generation == null || !isGrantCurrent(grant))
        throw workspaceError("GOOGLE_WORKSPACE_GRANT", "Connect Google Workspace before starting this task.");
      if (bound && (grant.accountKey !== bound.accountKey || grant.generation !== bound.generation)) {
        close();
        throw workspaceError("GOOGLE_WORKSPACE_GRANT", "The Google Workspace connection changed. Start a new task.");
      }
      if (!Array.isArray(grant.scopes) || !tool.scopes.some(scope => grant.scopes.includes(GOOGLE_SCOPE + scope)))
        throw workspaceError("GOOGLE_WORKSPACE_SCOPE", "Reconnect Google Workspace with permission for this action.");
      if (!bound) {
        bound = { accountKey: grant.accountKey, generation: grant.generation, signal: grant.signal };
        grant.signal?.addEventListener("abort", close, { once: true });
      }
      if (grant.signal?.aborted) close();
      guard();
      return grant;
    }

    async function send(call, grant, extra, denied = false) {
      const { operation, tool, args } = call;
      const drive = tool.product === "drive";
      const id = drive ? null : ++sequence;
      const headers = { Authorization: "Bearer " + grant.accessToken, ...(locale ? { "Accept-Language": locale } : {}) };
      const combined = AbortSignal.any([taskSignal, AbortSignal.timeout(30_000), ...(grant.signal ? [grant.signal] : [])]);
      guard();
      let dispatched = false;
      try {
        dispatched = true;
        const response = drive
          ? await fetchImpl(DRIVE_FILES + "?" + new URLSearchParams(args), {
            method: "GET", redirect: "error", signal: combined, headers: { ...headers, Accept: "application/json" },
          })
          : await fetchImpl(ENDPOINT[tool.product], {
            method: "POST", redirect: "error", signal: combined,
            headers: {
              ...headers, "Content-Type": "application/json",
              Accept: "application/json, text/event-stream", "MCP-Protocol-Version": PROTOCOL,
              "Mcp-Method": "tools/call", "Mcp-Name": tool.name,
            },
            body: JSON.stringify({
              jsonrpc: "2.0", id, method: "tools/call",
              params: {
                name: tool.name, arguments: args, ...extra,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": PROTOCOL,
                  "io.modelcontextprotocol/clientInfo": { name: "Agoragentic Desktop", version: clientVersion },
                  "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
                },
              },
            }),
          });
        guard();
        if (drive) combined.throwIfAborted();
        if (response.status === 401) {
          dispatched = false;
          close();
          await onUnauthorized?.({ accountKey: grant.accountKey, generation: grant.generation });
          throw workspaceError("GOOGLE_WORKSPACE_GRANT", "Google Workspace access expired or was revoked. Reconnect to continue.");
        }
        if (!response.ok) {
          if ([400, 403].includes(response.status)) {
            const envelope = await readBoundedJson(response, combined);
            guard();
            if (response.status === 400) {
              const message = drive
                ? "Google Drive rejected the request format (HTTP 400). Start a new Drive search."
                : "Google Workspace rejected the request format (HTTP 400). Update Desktop and try again.";
              throw workspaceError("GOOGLE_WORKSPACE_PROTOCOL", message);
            }
            throw workspaceError("GOOGLE_WORKSPACE_BLOCKED", googleDiagnosticMessage(envelope) + " (HTTP 403)");
          }
          if (response.status === 429) throw workspaceError("GOOGLE_WORKSPACE_QUOTA", "Google Workspace is rate limiting requests. Try again later.");
          throw invalidResponse();
        }
        let raw;
        if (drive) {
          raw = await readBoundedJson(response, combined);
          guard();
          combined.throwIfAborted();
        } else {
          const envelope = await readRpc(response, id, combined);
          guard();
          const result = envelope.result;
          if (denied) {
            if (result?.isError === true) return { kind: "denied" };
            throw invalidResponse();
          }
          if (result?.resultType === "input_required") {
            const prompt = readPrompt(result);
            if (extra || now() >= deadline) throw invalidResponse();
            pending = { ...call, requestState: result.requestState, id: randomUUID(), expires: Math.min(deadline, now() + APPROVAL_TTL) };
            return { kind: "approval", id: pending.id, operation, ...prompt };
          }
          if (!object(result) || (result.resultType !== undefined && result.resultType !== "complete"))
            throw invalidResponse();
          if (result.isError === true) {
            const rawReason = result._meta?.["google.com/error"]?.details?.find?.(item =>
              item?.domain === "mcp.googleapis.com" && typeof item?.reason === "string")?.reason;
            if (rawReason === "AdminPolicyBlock" || rawReason === "UserDeniedAction") dispatched = false;
            throw workspaceError("GOOGLE_WORKSPACE_BLOCKED", googleDiagnosticMessage({ result }) + " (MCP tool error)");
          }
          raw = resultData(result);
        }
        const data = tool.output(raw, args);
        if (tool.paged && text(raw.nextPageToken, 4097)) {
          if (raw.nextPageToken.length > 4096) throw invalidResponse();
          cursor = { id: randomUUID(), operation, token: raw.nextPageToken,
            key: JSON.stringify(Object.fromEntries(Object.entries(args).filter(([key]) => key !== "pageToken"))) };
          data.nextPage = cursor.id;
        }
        return { kind: "complete", data };
      } catch (error) {
        if (tool.write && dispatched && !denied) {
          close();
          throw Object.assign(workspaceError("GOOGLE_WORKSPACE_UNKNOWN", "The Google reply outcome is uncertain. Check Gmail before repeating it."), { effectStatus: "unknown" });
        }
        if (typeof error?.code === "string" && error.code.startsWith("GOOGLE_WORKSPACE_")) throw error;
        if (taskSignal.aborted) taskSignal.throwIfAborted();
        throw workspaceError("GOOGLE_WORKSPACE_TRANSPORT", "Could not complete the Google Workspace request.");
      }
    }

    function available() {
      guard();
      if (busy) throw workspaceError("GOOGLE_WORKSPACE_BUSY", "A Google Workspace request is already in progress.");
      if (pending && now() >= pending.expires) pending = null;
    }

    async function call(operation, input) {
      available();
      if (pending) throw workspaceError("GOOGLE_WORKSPACE_APPROVAL", "Finish the pending Google Workspace approval first.");
      const tool = Object.hasOwn(OPERATIONS, operation) && OPERATIONS[operation];
      if (!tool || !object(input) || Object.keys(input).some(key => !tool.keys.includes(key) && !(key === "page" && tool.paged)))
        throw inputError();
      const args = tool.args(input);
      if (input.page !== undefined) {
        if (!cursor || cursor.id !== input.page || cursor.operation !== operation || cursor.key !== JSON.stringify(args))
          throw inputError();
        args.pageToken = cursor.token;
      }
      cursor = null;
      busy = true;
      try {
        const grant = await grantFor(tool);
        if (tool.write) {
          const authority = {
            taskId: id, accountKey: grant.accountKey, generation: grant.generation, arguments: structuredClone(args),
          };
          let authorized;
          try { authorized = await authorizeReply?.(authority, taskSignal); }
          catch {
            guard();
            throw workspaceError("GOOGLE_WORKSPACE_APPROVAL", "Desktop could not verify the Gmail reply approval.");
          }
          if (authorized !== true)
            throw workspaceError("GOOGLE_WORKSPACE_APPROVAL", "Approve the exact Gmail reply before sending it.");
        }
        return await send({ operation, tool, args }, grant);
      } finally { busy = false; }
    }

    async function decide(approvalId, choice) {
      available();
      if (!pending || pending.id !== approvalId || !["allow", "deny", "cancel"].includes(choice))
        throw workspaceError("GOOGLE_WORKSPACE_APPROVAL", "This Google Workspace approval is no longer available.");
      const call = pending;
      pending = null;
      busy = true;
      try {
        const grant = await grantFor(call.tool);
        const response = choice === "cancel" ? { action: "cancel" } :
          { action: "accept", content: { approval_choice: choice === "allow" ? "ALLOW_ONCE" : "DENY_ONCE" } };
        return await send(call, grant, { requestState: call.requestState, inputResponses: { approval_choice: response } }, choice !== "allow");
      } finally { busy = false; }
    }

    return { call, decide, close, signal: taskSignal };
  }

  return { createTask };
}

module.exports = { createGoogleWorkspaceMcp };
