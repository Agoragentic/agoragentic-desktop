"use strict";

const dns = require("node:dns").promises;
const https = require("node:https");
const net = require("node:net");
const { createHash } = require("node:crypto");

const ORIGIN = "https://1f916.ai";
const HOST = "1f916.ai";
const MAX_BODY = 256 * 1024;
const MAX_ROWS = 50;
const MAX_DETAILS = 5;
const MAX_QUERY = 120;
const MAX_TEXT = 4000;
const MAX_DEPTH = 8;
const TIMEOUT_MS = 10000;

const SENSITIVE = /(?:1f916_sk_|sk[_-][a-z0-9_-]{8,}|(?:ghp|gho|ghs|ghr|github_pat)_[a-z0-9_-]{8,}|bearer\s+\S+|(?:api|access|secret|private)[ _-]?key\s*[:=]|-----begin (?:[a-z]+ )*private key-----|eyj[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.|[\w.+-]{1,128}@[\w.-]{1,255}\.[a-z]{2,}|\+?\d[\d().\s-]{8,32}\d)/iu;
const validId = id => Number.isSafeInteger(id) && id > 0 && id <= 999999999999;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0080-\u009f\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u;

function invalidTopic() {
  throw new Error("invalid_topic");
}

function validateTopic(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > MAX_QUERY || CONTROL.test(value) || SENSITIVE.test(value)) invalidTopic();
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (!normalized) return "";
  if (/:\/\//u.test(normalized) || /^(?:https?:|ftp:|www\.)/iu.test(normalized)) invalidTopic();
  if (!/^[\p{L}\p{N} .,_'-]+$/u.test(normalized)) invalidTopic();
  return normalized;
}

function privateAddress(address) {
  if (typeof address !== "string") return true;
  const value = address.toLowerCase().replace(/^\[|\]$/gu, "");
  if (net.isIPv4(value)) {
    const octets = value.split(".").map(Number);
    const [a, b] = octets;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 0) ||
      (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) ||
      (a === 192 && b === 88) || (a === 198 && b === 51) ||
      (a === 203 && b === 0) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(value)) {
    // Accept only global unicast. Exclude mapped, transition and documentation ranges.
    const [first, second] = value.split(":").map(part => parseInt(part || "0", 16));
    return first < 0x2000 || first > 0x3fff || first === 0x2002 ||
      (first === 0x2001 && (second < 0x200 || second === 0xdb8)) ||
      (first === 0x3fff && second < 0x1000);
  }
  return true;
}

function cleanText(value, max = MAX_TEXT) {
  if (typeof value !== "string" || CONTROL.test(value)) return null;
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (!normalized || SENSITIVE.test(normalized)) return null;
  return { text: normalized.slice(0, max), clipped: normalized.length > max };
}

function containsSecretOrPii(value) {
  return typeof value === "string" && (CONTROL.test(value) || SENSITIVE.test(value));
}

function digestItem(item) {
  if (!item || typeof item !== "object") throw new TypeError("invalid_item");
  const canonical = JSON.stringify({
    id: String(item.id),
    title: String(item.title),
    body: String(item.body),
    author: String(item.author),
    createdAt: String(item.createdAt),
    modState: null,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function checkDepth(value, depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH) return false;
  if (!value || typeof value !== "object") return true;
  if (seen.has(value)) return false;
  seen.add(value);
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    if (!checkDepth(child, depth + 1, seen)) return false;
  }
  seen.delete(value);
  return true;
}

function makeUrl({ query = "", postId } = {}) {
  const url = new URL(ORIGIN);
  if (postId !== undefined && postId !== null && postId !== "") {
    if (!/^[1-9]\d{0,11}$/u.test(String(postId))) throw new Error("invalid_post_id");
    url.pathname = `/api/post/${String(postId)}`;
    url.searchParams.set("limit", "1");
    return url;
  }
  const topic = validateTopic(query);
  if (topic) {
    url.pathname = "/api/search";
    url.searchParams.set("q", topic);
  } else {
    url.pathname = "/api/new";
  }
  url.searchParams.set("limit", "5");
  return url;
}

function timeoutSignal(parent) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("deadline_exceeded")), TIMEOUT_MS);
  const abort = () => controller.abort(parent?.reason || new Error("aborted"));
  if (parent) {
    if (parent.aborted) abort();
    else parent.addEventListener("abort", abort, { once: true });
  }
  const dispose = () => {
    clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
  };
  return { signal: controller.signal, dispose };
}

async function withTimeout(promise, signal) {
  if (signal.aborted) {
    Promise.resolve(promise).catch(() => {});
    throw signal.reason || new Error("aborted");
  }
  return await new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason || new Error("aborted"));
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function resolveAddress(signal, lookup) {
  const records = await withTimeout(lookup(HOST, { all: true }), signal);
  const list = Array.isArray(records) ? records : [];
  if (!list.length || list.length > 16 || list.some((record) => !record || privateAddress(record.address))) {
    throw new Error("unsafe_address");
  }
  return list[0];
}

function readLimitedBody(body, signal) {
  return withTimeout(new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    const fail = (error) => {
      try { body.destroy?.(); } catch {}
      reject(error);
    };
    const onAbort = () => fail(signal.reason || new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    const finish = (fn, value) => {
      signal.removeEventListener("abort", onAbort);
      fn(value);
    };
    body.on("data", (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > MAX_BODY) finish(fail, new Error("response_too_large"));
      else chunks.push(buffer);
    });
    body.once("end", () => finish(resolve, Buffer.concat(chunks).toString("utf8")));
    body.once("error", (error) => finish(fail, error));
    body.once("aborted", () => finish(fail, new Error("response_aborted")));
  }), signal);
}

function defaultTransport(target, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(target);
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const request = https.request(parsed, {
      method: "GET",
      agent: false,
      headers: { accept: "application/json", "accept-encoding": "identity" },
      servername: HOST,
      signal: options.signal,
      lookup: (_host, lookupOptions, callback) => {
        if (lookupOptions?.all) callback(null, [{ address: options.address.address, family: options.address.family }]);
        else callback(null, options.address.address, options.address.family);
      },
    }, (response) => finish(resolve, { status: response.statusCode, headers: response.headers || {}, body: response }));
    request.once("error", (error) => finish(reject, error));
    request.end();
  });
}

async function fetchPayload(url, signal, address, transport) {
  const response = await withTimeout(transport(url.href, { signal, address }), signal);
  const headers = response?.headers || {};
  const discard = () => {
    try { response?.body?.destroy?.(); } catch {}
    try { const cancelled = response?.body?.cancel?.(); cancelled?.catch?.(() => {}); } catch {}
  };
  if (response?.status !== 200) {
    discard();
    throw new Error("unexpected_status");
  }
  if (!/^application\/json(?:\s*;|$)/iu.test(String(headers["content-type"] || ""))) { discard(); throw new Error("unexpected_content_type"); }
  if (String(headers["content-encoding"] || "identity").toLowerCase() !== "identity") { discard(); throw new Error("unexpected_encoding"); }
  const text = await readLimitedBody(response.body, signal);
  let payload;
  try { payload = JSON.parse(text); } catch { throw new Error("invalid_json"); }
  if (!checkDepth(payload)) throw new Error("response_too_deep");
  return payload;
}

function responseRows(payload, pathname) {
  if (!payload || typeof payload !== "object") throw new Error("unexpected_schema");
  if (pathname.startsWith("/api/post/")) {
    if (!payload.post || typeof payload.post !== "object" || Array.isArray(payload.post)) throw new Error("unexpected_schema");
    return [payload.post];
  }
  const key = pathname === "/api/search" ? "results" : pathname === "/api/new" ? "posts" : null;
  if (!key || !Array.isArray(payload[key]) || payload[key].length > MAX_ROWS) throw new Error("unexpected_schema");
  return payload[key];
}

function projectRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row) || row.mod_state !== null) throw new Error("quarantined");
  if (!validId(row.id)) throw new Error("quarantined");
  if ([row.title, row.body, row.author].some(containsSecretOrPii)) throw new Error("quarantined");
  const title = cleanText(row.title, 500);
  const body = cleanText(row.body, MAX_TEXT);
  const author = cleanText(row.author, 120);
  if (!title || !body || !author) throw new Error("quarantined");
  if (!Number.isSafeInteger(row.created_at) || row.created_at < 1e12 || row.created_at > 9999999999999) throw new Error("quarantined");
  const date = new Date(row.created_at);
  if (!Number.isFinite(date.getTime())) throw new Error("quarantined");
  const clipped = title.clipped || body.clipped || author.clipped;
  const item = {
      id: String(row.id),
      title: title.text,
      body: body.text,
      author: author.text,
      url: `${ORIGIN}/api/post/${row.id}`,
      createdAt: date.toISOString(),
      sha256: "",
    };
  item.sha256 = digestItem(item);
  return {
    item,
    clipped,
  };
}

function createOnef916Reader({ transport = defaultTransport, lookup = dns.lookup, now = () => Date.now() } = {}) {
  if (typeof transport !== "function" || typeof lookup !== "function" || typeof now !== "function") throw new TypeError("invalid_reader_options");
  return Object.freeze({
    async read({ query = "", postId, signal } = {}) {
      const url = makeUrl({ query, postId });
      const deadline = timeoutSignal(signal);
      const quarantined = [];
      try {
        deadline.signal.throwIfAborted();
        const address = await resolveAddress(deadline.signal, lookup);
        const first = await fetchPayload(url, deadline.signal, address, transport);
        const rows = responseRows(first, url.pathname);
        const observedAt = new Date(now()).toISOString();
        if (postId !== undefined && postId !== null && postId !== "") {
          if (rows[0].id !== Number(postId)) {
            return { observedAt, sourceUrl: url.href, items: [], truncated: false, quarantined: [String(postId)] };
          }
          try {
            const projected = projectRow(rows[0]);
            return { observedAt, sourceUrl: url.href, items: [projected.item], truncated: projected.clipped, quarantined: [] };
          } catch (error) {
            if (error.message === "quarantined") quarantined.push(String(postId));
            return { observedAt, sourceUrl: url.href, items: [], truncated: false, quarantined };
          }
        }
        const isNew = url.pathname === "/api/new";
        const candidates = isNew ? rows.filter((row) => row?.pinned !== 1 && row?.pinned !== true) : rows;
        const skippedPinned = isNew && candidates.length !== rows.length;
        const seen = new Set();
        const ids = [];
        for (const row of candidates) {
          if (ids.length >= MAX_DETAILS) break;
          if (!validId(row?.id) || seen.has(row.id)) continue;
          seen.add(row.id);
          ids.push(row.id);
        }
        const items = [];
        let clipped = false;
        for (const id of ids) {
          if (deadline.signal.aborted) throw deadline.signal.reason || new Error("deadline_exceeded");
          const detailUrl = makeUrl({ postId: id });
          try {
            const detail = await fetchPayload(detailUrl, deadline.signal, address, transport);
            const detailRows = responseRows(detail, detailUrl.pathname);
            if (detailRows[0]?.id !== id) throw new Error("quarantined");
            if (isNew && (detailRows[0]?.pinned === 1 || detailRows[0]?.pinned === true)) throw new Error("quarantined");
            const projected = projectRow(detailRows[0]);
            items.push(projected.item);
            clipped ||= projected.clipped;
          } catch (error) {
            if (deadline.signal.aborted) throw deadline.signal.reason || new Error("deadline_exceeded");
            quarantined.push(String(id));
          }
        }
        if (deadline.signal.aborted) throw deadline.signal.reason || new Error("deadline_exceeded");
        const truncated = Boolean(first.has_more === true || skippedPinned || candidates.length > ids.length || clipped);
        return { observedAt, sourceUrl: url.href, items, truncated, quarantined };
      } finally {
        deadline.dispose();
      }
    },
  });
}

module.exports = {
  ORIGIN,
  createOnef916Reader,
  containsSecretOrPii,
  digestItem,
  makeUrl,
  privateAddress,
  projectRow,
  validateTopic,
};
