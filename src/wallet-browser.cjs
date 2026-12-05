"use strict";

const http = require("node:http");
const { randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");

const CHAINS = Object.freeze({
  "eip155:8453": "Base",
  "eip155:84532": "Base Sepolia (test)",
});
const MAX_BODY = 64 * 1024;
const SESSION_MS = 10 * 60 * 1000;
const HEARTBEAT_MS = 30 * 1000;
const REQUEST_MS = 5 * 60 * 1000;
const addressOK = (value) => /^0x[0-9a-f]{40}$/i.test(String(value || "")) && !/^0x0{40}$/i.test(String(value || ""));
const json = (value) => JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v);

function createBrowserWallet({ getState = () => ({}), updateState = () => {}, openExternal = async () => {}, onChange = () => {}, now = Date.now, assets = {} } = {}) {
  let server = null;
  let starting = null;
  let assetMap = null;
  let origin = null;
  let secret = null;
  let session = null;
  let pendingConnect = false;
  let pendingChain = null;
  let pendingConnectExpiresAt = 0;
  let pendingSign = null;
  let epoch = 0;
  let lastError = null;
  let disposed = false;
  let sweep = null;

  const asset = (name) => {
    const key = assetMap && Object.prototype.hasOwnProperty.call(assetMap, name) ? name : assetMap && Object.prototype.hasOwnProperty.call(assetMap, "/" + name) ? "/" + name : null;
    const value = key ? assetMap[key] : null;
    if (value == null) return null;
    if (Buffer.isBuffer(value) || typeof value === "string") return { body: value, type: name.endsWith(".js") ? "text/javascript; charset=utf-8" : name.endsWith(".css") ? "text/css; charset=utf-8" : "text/html; charset=utf-8" };
    if (typeof value === "object" && (typeof value.body === "string" || Buffer.isBuffer(value.body))) return { body: value.body, type: String(value.contentType || value.type || "application/octet-stream") };
    return null;
  };
  const indexName = () => asset("index.html") ? "index.html" : asset("index") ? "index" : asset("html") ? "html" : null;
  const publicSession = () => session && ({ kind: "browser", topic: session.id, address: session.address, chain: session.chain, expiry: Math.floor(session.expiresAt / 1000), walletName: "Browser wallet", at: session.connectedAt });
  try { if (getState()?.wallet?.session?.kind === "browser") updateState((state) => { if (state.wallet?.session?.kind === "browser") delete state.wallet.session; }); } catch {}
  function persistPublicSession() { const value = publicSession(); if (!value) return; updateState((state) => { state.wallet ??= {}; state.wallet.session = value; }); }
  function clearPersistedSession(id) { if (!id) return; updateState((state) => { if (state.wallet?.session?.kind === "browser" && state.wallet.session.topic === id) delete state.wallet.session; }); }
  const status = () => {
    expireIfStale(false);
    const s = publicSession();
    return { hasProjectId: true, usingDefaultProjectId: true, connected: Boolean(s), address: s?.address || null, chain: s?.chain || null, chainName: s ? CHAINS[s.chain] : null, walletName: s?.walletName || null, pairing: pendingConnect, connectedAt: s?.at || null, kind: "browser", error: lastError, pending: pendingSign ? { id: pendingSign.id, chain: pendingSign.chain, expiresAt: pendingSign.expiresAt } : null };
  };
  const notify = () => { try { onChange(status()); } catch {} };
  function expireIfStale(announce = true) {
    if (pendingConnect && now() >= pendingConnectExpiresAt) { pendingConnect = false; pendingChain = null; pendingConnectExpiresAt = 0; secret = null; lastError = "Browser wallet connection expired. Try again."; if (announce) notify(); }
    if (!session) return;
    if (now() >= session.expiresAt || now() - session.lastSeen > HEARTBEAT_MS) void disconnect("Browser wallet heartbeat expired.");
  }
  function tokenOK(value) {
    if (!secret || typeof value !== "string") return false;
    const a = Buffer.from(value), b = Buffer.from(secret);
    return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
  }
  function requestToken(req) {
    const header = String(req.headers.authorization || "");
    return header.startsWith("Bearer ") ? header.slice(7) : "";
  }
  function exactRequest(req, address) {
    if (!tokenOK(requestToken(req))) throw httpError(401, "Unauthorized.");
    if (String(req.headers.host || "") !== address.host || String(req.headers.origin || "") !== address.origin) throw httpError(403, "Origin rejected.");
  }
  function sessionRequest(req, address) {
    if (!tokenOK(requestToken(req))) throw httpError(401, "Unauthorized.");
    if (String(req.headers.host || "") !== address.host) throw httpError(403, "Host rejected.");
    if (req.headers.origin !== undefined && String(req.headers.origin) !== address.origin) throw httpError(403, "Origin rejected.");
  }
  function httpError(statusCode, message) { const e = Error(message); e.statusCode = statusCode; return e; }
  function send(res, code, value, headers = {}) { const binary = Buffer.isBuffer(value) || value instanceof Uint8Array; const body = binary ? Buffer.from(value) : typeof value === "string" ? value : json(value); res.writeHead(code, { "Content-Type": binary ? "application/octet-stream" : typeof value === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://rpc.wallet.coinbase.com https://mainnet.base.org https://sepolia.base.org; frame-ancestors 'none'; base-uri 'none'; object-src 'none'", "Cross-Origin-Opener-Policy": "same-origin-allow-popups", ...headers }); res.end(body); }
  async function body(req) {
    let size = 0; const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > MAX_BODY) throw httpError(413, "Request is too large."); chunks.push(chunk); }
    if (!size) return {};
    try { const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error(); return parsed; } catch { throw httpError(400, "Invalid JSON request."); }
  }
  function routeAsset(pathname) {
    if (pathname === "/browser-wallet" || pathname === "/browser-wallet/") return indexName() || (asset("/") ? "/" : null);
    if (!pathname.startsWith("/browser-wallet/")) return null;
    const name = decodeURIComponent(pathname.slice("/browser-wallet/".length));
    return /^[A-Za-z0-9_.-]+$/.test(name) && asset(name) ? name : null;
  }
  async function ensureServer() {
    if (server) return;
    if (starting) return starting;
    starting = (async () => {
      assetMap = typeof assets === "function" ? await assets() : assets;
      if (!assetMap || typeof assetMap !== "object" || (!indexName() && !asset("/"))) throw Error("Browser wallet UI assets are unavailable.");
      const candidate = http.createServer(async (req, res) => {
      const address = candidate.address();
      const host = address && "127.0.0.1:" + address.port;
      const current = { host, origin: "http://" + host };
      try {
        const url = new URL(req.url || "/", current.origin);
        const name = routeAsset(url.pathname);
        // Coinbase probes the page with HEAD before opening its sign-in popup.
        if ((req.method === "GET" || req.method === "HEAD") && name) { if (String(req.headers.host || "") !== current.host) throw httpError(403, "Host rejected."); const a = asset(name); return send(res, 200, a.body, { "Content-Type": a.type }); }
        expireIfStale();
        if (url.pathname === "/browser-wallet/session" && (req.method === "GET" || req.method === "POST")) {
          const sessionEpoch = epoch, sessionSecret = secret;
          sessionRequest(req, current); if (req.method === "POST") { await body(req); if (sessionEpoch !== epoch || sessionSecret !== secret) throw httpError(409, "Browser wallet session changed. Reconnect."); }
          expireIfStale();
          return send(res, 200, { session: publicSession(), pending: pendingSign ? { id: pendingSign.id, epoch: pendingSign.epoch, chain: pendingSign.chain, address: pendingSign.address, request: pendingSign.request, expiresAt: pendingSign.expiresAt } : null, pairing: pendingConnect, now: now() });
        }
        if (!url.pathname.startsWith("/browser-wallet/") || req.method !== "POST") throw httpError(404, "Not found.");
        const requestEpoch = epoch, requestSecret = secret;
        exactRequest(req, current);
        const input = await body(req);
        expireIfStale();
        exactRequest(req, current);
        if (requestEpoch !== epoch || requestSecret !== secret) throw httpError(409, "Browser wallet session changed. Reconnect.");
        if (url.pathname === "/browser-wallet/connect") {
          if (!pendingConnect) throw httpError(409, "No browser pairing is pending.");
          if (input.chain !== pendingChain || !CHAINS[input.chain] || !addressOK(input.address)) throw httpError(400, "A supported network and public address are required.");
          pendingConnect = false; pendingChain = null; session = { id: randomUUID(), address: String(input.address), chain: input.chain, connectedAt: new Date(now()).toISOString(), expiresAt: now() + SESSION_MS, lastSeen: now() }; try { persistPublicSession(); } catch { session = null; lastError = "Browser wallet session could not be saved."; throw httpError(500, lastError); } lastError = null; notify();
          return send(res, 200, { session: publicSession() });
        }
        if (url.pathname === "/browser-wallet/heartbeat") {
          if (!session || input.id !== session.id || input.address?.toLowerCase() !== session.address.toLowerCase() || input.chain !== session.chain) throw httpError(409, "Browser wallet session changed. Reconnect.");
          session.lastSeen = now(); return send(res, 200, { session: publicSession(), pending: pendingSign ? { id: pendingSign.id, epoch: pendingSign.epoch, chain: pendingSign.chain, address: pendingSign.address, request: pendingSign.request, expiresAt: pendingSign.expiresAt } : null });
        }
        if (url.pathname === "/browser-wallet/sign-result") {
          if (!pendingSign || !session || session.id !== pendingSign.topic || now() >= pendingSign.expiresAt || input.id !== pendingSign.id || input.epoch !== pendingSign.epoch || input.epoch !== epoch || input.address?.toLowerCase() !== pendingSign.address.toLowerCase() || input.chain !== pendingSign.chain) throw httpError(409, "Signing request is no longer current.");
          const p = pendingSign; pendingSign = null; clearTimeout(p.timer); if (p.abort) p.signal?.removeEventListener("abort", p.abort);
          if (input.error) { const error = Error(["user_rejected", "disconnected", "unsupported", "expired"].includes(input.error) ? input.error : "Browser wallet signing failed."); if (input.error === "user_rejected") error.code = 4001; p.reject(error); }
          else if (typeof input.signature !== "string" || !/^0x[0-9a-f]+$/i.test(input.signature) || input.signature.length < 132 || input.signature.length > 16386 || input.signature.length % 2 !== 0) p.reject(Error("Browser wallet returned an invalid signature."));
          else p.resolve(input.signature);
          session.lastSeen = now(); notify(); return send(res, 200, { accepted: true });
        }
        if (url.pathname === "/browser-wallet/cancel") { await disconnect("Browser wallet canceled."); return send(res, 200, { disconnected: true }); }
        throw httpError(404, "Not found.");
      } catch (e) { send(res, e.statusCode || 400, { error: e.message || "Browser wallet request failed." }); }
      });
      candidate.requestTimeout = 10000; candidate.headersTimeout = 10000;
      try { await new Promise((resolve, reject) => { candidate.once("error", reject); candidate.listen(0, "127.0.0.1", resolve); }); }
      catch (error) { try { candidate.close(); } catch {} throw error; }
      if (disposed) { await new Promise((resolve) => candidate.close(() => resolve())); throw Error("Browser wallet adapter is closed."); }
      server = candidate;
      origin = "http://127.0.0.1:" + candidate.address().port;
      sweep = setInterval(() => expireIfStale(), 5000); sweep.unref();
    })();
    try { return await starting; } finally { starting = null; }
  }
  async function connect({ chain = "eip155:84532" } = {}) {
    if (disposed) throw Error("Browser wallet adapter is closed.");
    if (!CHAINS[chain]) throw Error("Browser wallet network is not supported.");
    if (session) return { session: publicSession(), status: status() };
    if (pendingConnect) throw Error("A browser wallet connection is already waiting.");
    const generation = epoch;
    await ensureServer();
    if (generation !== epoch || disposed) throw Error("Browser wallet connection was canceled.");
    pendingConnect = true; pendingChain = chain; pendingConnectExpiresAt = now() + REQUEST_MS; lastError = null; epoch++;
    const connectionEpoch = epoch;
    secret = randomBytes(32).toString("base64url");
    const url = origin + "/browser-wallet/" + (indexName() || "") + "#token=" + encodeURIComponent(secret) + "&chain=" + encodeURIComponent(chain);
    try { await openExternal(url); } catch { if (connectionEpoch === epoch) { pendingConnect = false; pendingChain = null; secret = null; lastError = "Could not open the browser wallet. Try again."; notify(); } throw Error("Could not open the browser wallet. Try again."); }
    if (connectionEpoch !== epoch || disposed) throw Error("Browser wallet connection was canceled.");
    notify(); return { status: status() };
  }
  function rejectPending(error) { if (pendingSign) { const p = pendingSign; pendingSign = null; clearTimeout(p.timer); if (p.abort) p.signal?.removeEventListener("abort", p.abort); p.reject(error); } }
  async function disconnect(message = null) { epoch++; pendingConnect = false; pendingChain = null; pendingConnectExpiresAt = 0; secret = null; const old = session; session = null; rejectPending(Error("Browser wallet disconnected.")); try { clearPersistedSession(old?.id); } catch {} lastError = message; notify(); return status(); }
  async function verify() { expireIfStale(); const s = publicSession(); if (!s) throw Error(lastError || "Connect a browser wallet first."); return s; }
  async function signTypedData(input, chain, options = {}) {
    const expected = options?.expected || null, signal = options?.signal;
    let request; try { request = JSON.parse(json({ domain: input?.domain || {}, types: input?.types || {}, primaryType: input?.primaryType, message: input?.message || {} })); } catch { throw Error("Signing request is invalid."); }
    if (Buffer.byteLength(json(request), "utf8") > MAX_BODY) throw Error("Signing request is too large.");
    const startEpoch = epoch, entry = publicSession(), s = await verify(); if (startEpoch !== epoch || !entry || !session || entry.topic !== s.topic || entry.address.toLowerCase() !== s.address.toLowerCase() || entry.chain !== s.chain || session.id !== s.topic || session.address.toLowerCase() !== s.address.toLowerCase() || session.chain !== s.chain) throw Error("Browser wallet connection changed."); if (expected && (s.topic !== expected.topic || s.address.toLowerCase() !== expected.address.toLowerCase() || s.chain !== expected.chain)) throw Error("Browser wallet connection changed."); if (chain && chain !== s.chain) throw Error("Payment network does not match your connected wallet.");
    if (Number(request.domain.chainId) !== Number(s.chain.split(":")[1])) throw Error("Payment network does not match your connected wallet.");
    if (pendingSign) throw Error("A browser wallet signature is already waiting.");
    const id = randomUUID(), e = epoch, expiresAt = now() + REQUEST_MS;
    return await new Promise((resolve, reject) => { const p = { id, epoch: e, topic: s.topic, address: s.address, chain: s.chain, request, expiresAt, resolve, reject, timer: null, abort: null, signal }; pendingSign = p; const finish = (error) => { if (pendingSign?.id !== id) return; pendingSign = null; clearTimeout(p.timer); if (p.abort) signal?.removeEventListener("abort", p.abort); reject(error); notify(); }; if (signal?.aborted) return finish(Error("Browser wallet signing canceled.")); p.abort = () => finish(Error("Browser wallet signing canceled.")); signal?.addEventListener("abort", p.abort, { once: true }); notify(); p.timer = setTimeout(() => finish(Error("Browser wallet signing request expired.")), REQUEST_MS); p.timer.unref(); });
  }
  function signer(chain, options = {}) {
    expireIfStale();
    const s = publicSession();
    if (!s || (chain && chain !== s.chain)) return null;
    return { address: s.address, sessionKey: s.topic,
      signTypedData: (input, callOptions = {}) => signTypedData(input, chain, { expected: s, signal: callOptions.signal || options.signal }) };
  }
  async function rpc(action, input = {}) { if (action === "status") return status(); if (action === "connect") return connect(input); if (action === "disconnect") return disconnect(); throw Error("Unknown browser wallet action."); }
  async function dispose() { disposed = true; const pendingStart = starting; await disconnect(); if (pendingStart) { try { await pendingStart; } catch {} } if (sweep) clearInterval(sweep); sweep = null; if (server) await new Promise((resolve) => server.close(() => resolve())); server = null; origin = null; }
  return { rpc, status, verify, signer, signTypedData, dispose, CHAINS };
}

module.exports = { createBrowserWallet, CHAINS, addressOK };
