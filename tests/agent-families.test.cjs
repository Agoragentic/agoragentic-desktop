"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createAgentFamilies, validatePgPreview } = require("../src/agent-families.cjs");

const root = "11111111-1111-4111-8111-111111111111";
const child = "22222222-2222-4222-8222-222222222222";
function harness(reply = { families: [] }) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, text: async () => JSON.stringify(reply) };
  };
  return { api: createAgentFamilies({ token: "a".repeat(32), fetchImpl }), calls };
}

test("family list and snapshot use the loopback bearer transport", async () => {
  const h = harness({ families: [{ rootId: root, goal: "ship" }] });
  assert.deepEqual(await h.api.rpc("list"), { families: [{ rootId: root, goal: "ship" }] });
  await h.api.rpc("snapshot", { rootId: root });
  assert.equal(h.calls[0].url, "http://127.0.0.1:47831/v1/families");
  assert.equal(h.calls[0].init.headers.Authorization, "Bearer " + "a".repeat(32));
  assert.equal(h.calls[0].init.redirect, "error");
  assert.match(h.calls[1].url, /\/v1\/families\/11111111-1111-4111-8111-111111111111$/);
});

test("control posts a bounded action and target", async () => {
  const h = harness({ rootId: root, agents: [] });
  await h.api.rpc("control", { rootId: root, target: child, action: "pause" });
  assert.equal(h.calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(h.calls[0].init.body), { action: "pause", target: child });
});

test("preview and deploy bind the mandate digest to the loopback service", async () => {
  const mandate = { approved: true, requestId: "desktop-test-1", model: "extract" };
  const h = harness({ digest: "sha256:test", rootId: root });
  assert.deepEqual(await h.api.rpc("preview", { mandate }), { digest: "sha256:test", rootId: root });
  assert.equal(h.calls[0].url, "http://127.0.0.1:47831/v1/families/preview");
  assert.equal(h.calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(h.calls[0].init.body), { mandate });
  assert.deepEqual(await h.api.rpc("deploy", { mandate, digest: "sha256:test" }), { digest: "sha256:test", rootId: root });
  assert.equal(h.calls[1].init.method, "POST");
  assert.deepEqual(JSON.parse(h.calls[1].init.body), { mandate, digest: "sha256:test" });
});

test("deployment failures retain only a request reference for read-only inspection and never replay", async () => {
  const requestId = "desktop-" + "d".repeat(32);
  const ref = "sha256:" + require("node:crypto").createHash("sha256").update(JSON.stringify(requestId)).digest("hex");
  const replies = [
    Object.assign(Error("timeout"), { name: "AbortError" }), Error("connection lost"),
    new Response("{}", { status: 503 }), new Response("broken"), Response.json({ rootId: "bad" }),
    new Response(JSON.stringify({ error: "preview_required" }), { status: 400 }),
  ];
  let posts = 0;
  const api = createAgentFamilies({ token: "k".repeat(32), fetchImpl: async (_, options) => {
    assert.equal(options.method, "POST");
    posts++;
    const value = replies.shift();
    if (value instanceof Error) throw value;
    return value;
  } });
  const send = () => api.rpc("deploy", { mandate: { requestId, goal: "private" }, digest: "digest" });
  for (let i = 1; i <= 5; i++) {
    await assert.rejects(send(), error => error.effectStatus === "unknown" &&
      error.code === "FAMILY_DEPLOY_UNRESOLVED" && error.message === "Unconfirmed family deployment. Request " + ref);
    assert.equal(posts, i);
  }
  await assert.rejects(send(), /preview_required/);
  assert.equal(posts, 6);
});

test("invalid token, IDs and actions fail before network", async () => {
  const h = harness();
  const bad = createAgentFamilies({ token: "short", fetchImpl: async () => { throw Error("network"); } });
  await assert.rejects(() => bad.rpc("list"), /AGORAGENTIC_FAMILY_TOKEN/);
  await assert.rejects(() => h.api.rpc("snapshot", { rootId: "bad" }), /valid family root ID/);
  await assert.rejects(() => h.api.rpc("control", { rootId: root, target: child, action: "delete" }), /Unsupported/);
  assert.equal(h.calls.length, 0);
});

test("end-to-end loopback server serves list, snapshot and control", async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ path: req.url, auth: req.headers.authorization, method: req.method });
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/families") return res.end(JSON.stringify({ families: [{ rootId: root, goal: "loopback" }] }));
      if (req.url === `/v1/families/${root}`) return res.end(JSON.stringify({ rootId: root, agents: [{ id: child, parent: root, depth: 1, permissions: { tools: ["read"] } }], receipts: [] }));
      if (req.url === `/v1/families/${root}/actions`) return res.end(JSON.stringify({ ok: true, action: JSON.parse(body).action }));
      res.statusCode = 404; res.end(JSON.stringify({ error: "missing" }));
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const api = createAgentFamilies({ origin: `http://127.0.0.1:${port}`, token: "b".repeat(32) });
  assert.equal((await api.rpc("list")).families[0].rootId, root);
  assert.equal((await api.rpc("snapshot", { rootId: root })).agents[0].parent, root);
  assert.equal((await api.rpc("control", { rootId: root, target: child, action: "pause" })).action, "pause");
  assert.deepEqual(seen.map(x => x.method), ["GET", "GET", "POST"]);
  assert.ok(seen.every(x => x.auth === "Bearer " + "b".repeat(32)));
});

test("rejects non-loopback origins, oversized responses and hung requests", async () => {
  assert.throws(() => createAgentFamilies({ origin: "https://example.test", token: "a".repeat(32) }), /loopback/);
  const oversized = createAgentFamilies({ token: "a".repeat(32), fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => String(1024 * 1024 + 1) }, text: async () => "{}" }) });
  await assert.rejects(() => oversized.rpc("list"), /too large/);
  const hung = createAgentFamilies({ token: "a".repeat(32), fetchImpl: async (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(Object.assign(Error("aborted"), { name: "AbortError" }))) ) });
  await assert.rejects(() => hung.rpc("list"), /timed out/);
});

test("does not retry an interrupted emergency revoke and marks its outcome unknown", async () => {
  let calls = 0;
  const api = createAgentFamilies({ token: "r".repeat(32), fetchImpl: async (_url, options) => {
    calls++;
    if (options.method === "POST") throw Error("loopback connection lost");
    return { ok: true, status: 200, text: async () => JSON.stringify({ families: [] }) };
  } });
  await assert.rejects(
    () => api.rpc("control", { rootId: root, target: root, action: "revoke" }),
    error => error.code === "FAMILY_ACTION_UNRESOLVED" && error.effectStatus === "unknown" && /outcome is unresolved/.test(error.message),
  );
  assert.equal(calls, 1, "the transport made exactly one revoke POST");
});

test("treats 5xx, malformed revoke replies and post-response identity failures as unknown", async () => {
  const replies = [
    { ok: false, status: 503, text: async () => JSON.stringify({ error: "busy" }) },
    { ok: true, status: 200, text: async () => "not-json" },
    { ok: true, status: 200, text: async () => JSON.stringify({ rootId: child, authority: "postgresql", transport: "mtls", workerPlacement: "attached", workerPool: "a".repeat(32), observedAt: "2026-12-21T18:00:00.000Z", revision: 2, agents: [] }) },
  ];
  const api = createAgentFamilies({ token: "u".repeat(32), fetchImpl: async () => replies.shift() });
  for (let i = 0; i < 3; i++) {
    await assert.rejects(() => api.rpc("control", { rootId: root, target: root, action: "revoke" }), error => error.effectStatus === "unknown" && /unresolved/.test(error.message));
  }
});

test("PostgreSQL owner mode validates identity, revision and emergency revoke", async () => {
  const pool = "0123456789abcdef0123456789abcdef";
  const observedAt = "2026-12-21T18:00:00.000Z";
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/v1/families")) return { ok: true, status: 200, text: async () => JSON.stringify({
      families: [{ rootId: root, goal: "pg" }],
      supervisor: { authority: "postgresql", transport: "mtls", workerPool: pool, workerPlacement: "attached", activeWorkers: 1, maxWorkers: 2, unavailable: 0, families: 1, accepting: true, observedAt },
    }) };
    if (url.includes("/" + root)) return { ok: true, status: 200, text: async () => JSON.stringify({ rootId: root, workerPlacement: "attached", authority: "postgresql", transport: "mtls", workerPool: pool, observedAt, revision: 7, agents: [], receipts: [] }) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
  };
  const api = createAgentFamilies({ token: "p".repeat(32), fetchImpl, requirePostgres: true });
  await assert.rejects(() => api.rpc("control", { rootId: root, target: child, action: "pause" }), /fresh family revision/);
  await api.rpc("list");
  await api.rpc("snapshot", { rootId: root });
  await api.rpc("control", { rootId: root, target: child, action: "pause", expectedRevision: 7 });
  await api.rpc("control", { rootId: root, target: child, action: "revoke", expectedRevision: 7 });
  assert.deepEqual(JSON.parse(calls[2].init.body), { action: "pause", target: child, expectedRevision: 7 });
  assert.deepEqual(JSON.parse(calls[3].init.body), { action: "revoke", target: child });
});

test("PostgreSQL owner mode fails closed on missing or changed backend metadata", async () => {
  const missing = createAgentFamilies({ token: "p".repeat(32), requirePostgres: true, fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ families: [] }) }) });
  await assert.rejects(() => missing.rpc("list"), /supervisor metadata/);
  const firstPool = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  let snapshot = false;
  const changed = createAgentFamilies({ token: "p".repeat(32), requirePostgres: true, fetchImpl: async url => ({ ok: true, status: 200, text: async () => JSON.stringify(url.endsWith("/v1/families") ? {
    families: [], supervisor: { authority: "postgresql", transport: "mtls", workerPool: firstPool, workerPlacement: "attached", activeWorkers: 0, maxWorkers: 1, unavailable: 0, families: 0, accepting: true, observedAt: "2026-12-21T18:00:00.000Z" },
  } : (snapshot = true, { rootId: root, workerPlacement: "attached", authority: "postgresql", transport: "mtls", workerPool: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", observedAt: "2026-12-21T18:00:00.000Z", revision: 1, agents: [], receipts: [] })) }) });
  await changed.rpc("list");
  assert.equal(snapshot, false);
  await assert.rejects(() => changed.rpc("snapshot", { rootId: root }), /identity changed/);
});

test("managed legacy SQLite responses remain compatible", async () => {
  const api = createAgentFamilies({ token: "s".repeat(32), fetchImpl: async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ families: [], supervisor: { authority: "sqlite", accepting: true } }),
  }) });
  assert.deepEqual(await api.rpc("list"), { families: [], supervisor: { authority: "sqlite", accepting: true } });
});

test("PostgreSQL preview validation binds expiry, digest and worker pool", () => {
  const supervisor = { workerPool: "0123456789abcdef0123456789abcdef" };
  const digest = "sha256:" + "a".repeat(64);
  const valid = { workerPool: supervisor.workerPool, expiresInSeconds: 120, digest };
  assert.deepEqual(validatePgPreview(valid, supervisor), valid);
  assert.throws(() => validatePgPreview({ ...valid, digest: "malformed" }, supervisor), /preview/);
  assert.throws(() => validatePgPreview({ workerPool: supervisor.workerPool, expiresInSeconds: 60, digest }, supervisor), /preview/);
  assert.throws(() => validatePgPreview({ workerPool: "ffffffffffffffffffffffffffffffff", expiresInSeconds: 120, digest }, supervisor), /preview/);
});

test("external supervision pins both backend modes and verifies control acknowledgements", async () => {
  const identity = { authority: "postgresql", transport: "mtls", workerPlacement: "attached",
    workerPool: "b".repeat(32), observedAt: "2026-12-21T18:00:00.000Z" };
  const local = { families: [], supervisor: { accepting: true } };
  const shared = { families: [], supervisor: { ...identity, accepting: false, unavailable: 1,
    families: 0, activeWorkers: 0, maxWorkers: 2 } };
  let reply = local;
  const create = () => createAgentFamilies({ token: "p".repeat(32), fetchImpl: async () => ({
    ok: true, text: async () => JSON.stringify(reply),
  }) });
  const legacy = create();
  await legacy.rpc("list");
  await legacy.rpc("list");
  await assert.rejects(legacy.rpc("preview", { mandate: { workerPlacement: "attached" } }), /placement/);
  reply = shared;
  await assert.rejects(legacy.rpc("list"), /identity changed/);
  const pg = create();
  await pg.rpc("list");
  await assert.rejects(pg.rpc("preview", { mandate: {} }), /placement/);
  reply = local;
  await assert.rejects(pg.rpc("list"), /identity changed/);
  await assert.rejects(pg.rpc("snapshot", { rootId: root }), /identity changed/);
  const revoke = () => pg.rpc("control", { rootId: root, target: root, action: "revoke" });
  await assert.rejects(revoke(), /unresolved/);
  reply = { ...identity, rootId: child, revision: 8 };
  await assert.rejects(revoke(), /unresolved/);
  reply = { ...identity, rootId: root, revision: 8 };
  assert.equal((await revoke()).revision, 8);
  for (const altered of [{ maxWorkers: 3 }, { activeWorkers: 3 }, { observedAt: "today" },
    { workerPool: ["b".repeat(32)] }, { transport: "http" }, { families: 2 }]) {
    reply = { ...shared, supervisor: { ...shared.supervisor, ...altered } };
    await assert.rejects(pg.rpc("list"));
  }
});

test("external PostgreSQL session pins the writer through deployment and controls", async () => {
  const writerEpoch = "33333333-3333-4333-8333-333333333333";
  const identity = { authority: "postgresql", workerPlacement: "attached", transport: "mtls",
    observedAt: "2026-12-21T09:30:01.000Z", workerPool: "c".repeat(32), writerEpoch };
  const list = { families: [], supervisor: { ...identity, activeWorkers: 0, maxWorkers: 1,
    accepting: true, unavailable: 0, families: 0 } };
  const detail = { ...identity, rootId: root, revision: 12 };
  let reply = list;
  const calls = [];
  const api = createAgentFamilies({ token: "a".repeat(32), fetchImpl: async (url, init) => {
    calls.push(init.body && JSON.parse(init.body));
    return { ok: true, text: async () => JSON.stringify(reply) };
  } });
  await api.rpc("list");
  reply = detail;
  const reviewed = await api.rpc("snapshot", { rootId: root });
  const pause = { rootId: root, target: child, action: "pause", expectedRevision: reviewed.revision };
  const control = arg => api.rpc("control", arg);
  await assert.rejects(control(pause), /writer/);
  await assert.rejects(control({ ...pause, expectedWriter: child }), /writer/);
  assert.equal(calls.length, 2);
  await control({ ...pause, expectedWriter: reviewed.writerEpoch });
  assert.deepEqual(calls.at(-1), { action: "pause", target: child, expectedRevision: 12, expectedWriter: writerEpoch });
  await control({ ...pause, action: "revoke", expectedWriter: child });
  assert.deepEqual(calls.at(-1), { action: "revoke", target: child });
  const mandate = { workerPlacement: "attached" }, digest = "sha256:" + "a".repeat(64);
  const preview = { digest, workerPool: identity.workerPool, writerEpoch, expiresInSeconds: 120 };
  reply = preview;
  assert.deepEqual(await api.rpc("preview", { mandate }), preview);
  reply = { rootId: root, writerEpoch };
  assert.equal((await api.rpc("deploy", { mandate, digest })).rootId, root);
  for (const changed of [undefined, null, "bogus", root]) {
    reply = { ...list, supervisor: { ...list.supervisor, writerEpoch: changed } };
    await assert.rejects(api.rpc("list"), /identity/);
    reply = { ...detail, writerEpoch: changed };
    await assert.rejects(api.rpc("snapshot", { rootId: root }), /identity/);
    await assert.rejects(control({ ...pause, expectedWriter: writerEpoch }), /identity/);
    reply = { ...preview, writerEpoch: changed };
    await assert.rejects(api.rpc("preview", { mandate }), /identity/);
    reply = { rootId: root, writerEpoch: changed };
    await assert.rejects(api.rpc("deploy", { mandate, digest }), /Unconfirmed/);
  }
  reply = list;
  assert.equal((await api.rpc("list")).supervisor.writerEpoch, writerEpoch);
});

test("writer metadata cannot be accepted as a local supervisor or silently appear mid-session", async () => {
  let supervisor = { writerEpoch: root };
  const api = createAgentFamilies({ token: "a".repeat(32), fetchImpl: async () => ({
    ok: true, text: async () => JSON.stringify({ families: [], supervisor }),
  }) });
  await assert.rejects(api.rpc("list"), /identity/);
  supervisor = { authority: "postgresql", workerPlacement: "attached", transport: "mtls",
    observedAt: "2026-12-21T09:30:01.000Z", workerPool: "c".repeat(32), activeWorkers: 0,
    maxWorkers: 1, accepting: true, unavailable: 0, families: 0 };
  await api.rpc("list");
  supervisor.writerEpoch = root;
  await assert.rejects(api.rpc("list"), /identity/);
});
