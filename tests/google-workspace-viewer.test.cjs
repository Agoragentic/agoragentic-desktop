"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createGoogleWorkspaceMcp } = require("../src/google-workspace-mcp.cjs");
const { createGoogleWorkspaceViewer } = require("../src/google-workspace-viewer.cjs");

function harness({ read = async () => ({ kind: "complete", data: { files: [] } }), acquire } = {}) {
  const grant = new AbortController(), closed = [], calls = [], tasks = [];
  const viewer = createGoogleWorkspaceViewer({
    acquireGrant: acquire || (async () => ({ signal: grant.signal, scopes: [scope("gmail.readonly"), scope("drive.metadata.readonly")] })), onClosed: x => closed.push(x),
    transport: { createTask({ signal }) {
      const ctl = new AbortController();
      const task = { signal: AbortSignal.any([ctl.signal, signal]), close: () => ctl.abort(),
        call: async (...args) => { calls.push(args); return read(); }, decide: async () => ({ kind: "denied" }) };
      tasks.push(task); return task;
    } },
  });
  return { viewer, grant, closed, calls, tasks };
}

test("viewer allows only interactive reads and closes the previous view", async () => {
  const h = harness();
  const first = await h.viewer.rpc("start");
  await assert.rejects(h.viewer.rpc("call", { id: first.id, operation: "gmail.reply", input: {} }), /read-only/);
  assert.equal(h.calls.length, 0);
  const next = await h.viewer.rpc("start");
  assert.ok(h.tasks[0].signal.aborted);
  await assert.rejects(h.viewer.rpc("call", { id: first.id, operation: "drive.search" }), /closed/);
  assert.deepEqual(await h.viewer.rpc("call", { id: next.id, operation: "drive.search", input: { query: "report" } }), { kind: "complete", data: { files: [] } });
  h.viewer.close();
  assert.deepEqual(h.closed.map(x => x.id), [first.id, next.id]);
});

test("disconnect and expiry clear the view and reject a late provider reply", async () => {
  let resolve;
  const h = harness({ read: () => new Promise(done => { resolve = done; }) });
  const view = await h.viewer.rpc("start");
  const reading = h.viewer.rpc("call", { id: view.id, operation: "gmail.search", input: { query: "in:inbox" } });
  h.grant.abort();
  resolve({ kind: "complete", data: { private: "must not publish" } });
  await assert.rejects(reading, /closed/);
  assert.deepEqual(h.closed, [{ id: view.id }]);
  const expiring = harness();
  const second = await expiring.viewer.rpc("start");
  expiring.tasks[0].close();
  assert.deepEqual(expiring.closed, [{ id: second.id }]);
  await assert.rejects(expiring.viewer.rpc("decide", { id: second.id, choice: "allow" }), /closed/);
});

test("closing while token acquisition is pending cannot recreate a view", async () => {
  let resolve;
  const h = harness({ acquire: () => new Promise(done => { resolve = done; }) });
  const pending = h.viewer.rpc("start");
  h.viewer.close();
  resolve({ signal: new AbortController().signal });
  await assert.rejects(pending, /connection changed/);
  assert.equal(h.tasks.length, 0);
});

const scope = name => "https://www.googleapis.com/auth/" + name;

function driveHarness(t, replies) {
  let now = Date.now();
  const calls = [], controller = new AbortController(), unauthorized = [];
  let grant = { accountKey: "fixture-account", generation: 1, accessToken: "synthetic-token",
    signal: controller.signal, scopes: [scope("drive.metadata.readonly"), scope("gmail.readonly")] };
  const acquireGrant = async () => grant;
  const transport = createGoogleWorkspaceMcp({
    clientVersion: "0.19.16", acquireGrant, now: () => now,
    isGrantCurrent: proof => proof.accountKey === grant.accountKey && proof.generation === grant.generation,
    onUnauthorized: proof => unauthorized.push(proof),
    fetchImpl: async (url, request) => {
      calls.push({ url: new URL(url), request });
      assert.ok(replies.length, "unexpected dispatch");
      const reply = replies.shift();
      return typeof reply === "function" ? reply(request) : Response.json(reply);
    },
  });
  const viewer = createGoogleWorkspaceViewer({ transport, acquireGrant, now: () => now });
  t.after(() => viewer.close());
  return { viewer, calls, unauthorized, revoke: () => controller.abort(),
    expire: () => { now += 5 * 60_000; },
    changeGrant: values => { grant = { ...grant, ...values }; },
    query: (view, query, page) => viewer.rpc("call", { id: view.id, operation: "drive.search",
      input: { query, ...(page === undefined ? {} : { page }) } }),
  };
}

test("metadata-only Drive viewer uses one fixed GET, literal title prefix and opaque partial pagination", async t => {
  const f = driveHarness(t, [
    { files: [], incompleteSearch: true, nextPageToken: "private-provider-page/&" },
    { files: [
      { id: "doc", name: "Team's Roadmap", mimeType: "application/vnd.google-apps.document",
        modifiedTime: "2026-12-10T12:00:00Z", webViewLink: "https://docs.google.com/document/d/doc/edit",
        webContentLink: "PRIVATE_DOWNLOAD", contentSnippet: "PRIVATE_SNIPPET" },
      { id: "shared", name: "Shared", webViewLink: "https://drive.google.com/open?id=shared" },
      { id: "untrusted", name: "Untrusted link", webViewLink: "https://drive.google.com.untrusted.test/open" },
      { id: "missing", name: "Missing link" },
    ] },
  ]);
  const view = await f.viewer.rpc("start");
  assert.deepEqual(Object.keys(view).sort(), ["expiresAt", "googleServices", "id"]);
  const query = "  Team's \\ roadmap' or fullText contains 'secret  ";
  for (const invalid of ["", "  ", "a".repeat(501), "line\nline", null])
    await assert.rejects(f.query(view, invalid), /Drive file title/);
  await assert.rejects(f.viewer.rpc("call", { id: view.id, operation: "drive.search",
    input: { query, fields: "files(*)", alt: "media" } }), /Invalid/);
  assert.equal(f.calls.length, 0);
  const first = await f.query(view, query);
  assert.equal(first.kind, "complete");
  assert.deepEqual(first.data.files, []);
  assert.equal(first.data.incompleteSearch, true);
  assert.match(first.data.nextPage, /^[a-f0-9-]{36}$/);
  assert.doesNotMatch(JSON.stringify(first), /private-provider-page|synthetic-token/);
  const { url, request } = f.calls[0];
  assert.equal(url.origin + url.pathname, "https://www.googleapis.com/drive/v3/files");
  assert.equal(request.method, "GET");
  assert.equal(request.redirect, "error");
  assert.equal(request.body, undefined);
  assert.deepEqual(request.headers, { Authorization: "Bearer synthetic-token", Accept: "application/json" });
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    q: "trashed = false and name contains 'Team\\'s \\\\ roadmap\\' or fullText contains \\'secret'",
    corpora: "user", spaces: "drive", includeItemsFromAllDrives: "false", pageSize: "10",
    fields: "nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime,webViewLink)",
  });
  await assert.rejects(f.query(view, "other title", first.data.nextPage), /Invalid/);
  await assert.rejects(f.query(view, query, "private-provider-page/&"), /Invalid/);
  assert.equal(f.calls.length, 1);
  const next = await f.query(view, query.trim(), first.data.nextPage);
  assert.equal(f.calls[1].url.searchParams.get("pageToken"), "private-provider-page/&");
  assert.equal(f.calls[1].url.searchParams.get("q"), url.searchParams.get("q"));
  assert.deepEqual(next.data, { files: [
    { id: "doc", name: "Team's Roadmap", mimeType: "application/vnd.google-apps.document",
      modifiedAt: "2026-12-10T12:00:00Z", url: "https://docs.google.com/document/d/doc/edit" },
    { id: "shared", name: "Shared", mimeType: "", modifiedAt: "", url: "https://drive.google.com/open?id=shared" },
    { id: "untrusted", name: "Untrusted link", mimeType: "", modifiedAt: "", url: null },
    { id: "missing", name: "Missing link", mimeType: "", modifiedAt: "", url: null },
  ] });
  await assert.rejects(f.query(view, query, first.data.nextPage), /Invalid/);
  await assert.rejects(f.query(await f.viewer.rpc("start"), query, first.data.nextPage), /Invalid/);
  assert.equal(f.calls.length, 2);
});

test("Drive accepts an existing broader grant for the same metadata request and rejects unrelated scopes", async t => {
  const f = driveHarness(t, [{ files: [] }]);
  const view = await f.viewer.rpc("start");
  f.changeGrant({ scopes: [scope("drive.file")] });
  await assert.rejects(f.query(view, "Report"), { code: "GOOGLE_WORKSPACE_SCOPE" });
  assert.equal(f.calls.length, 0);
  f.changeGrant({ scopes: [scope("drive.readonly")] });
  await f.query(view, "Report");
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url.searchParams.get("fields"), "nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime,webViewLink)");
});

test("Drive REST denials distinguish classified reasons without disclosing provider text or retrying", async t => {
  const errors = [
    [403, "SERVICE_DISABLED", "googleapis.com", "GOOGLE_WORKSPACE_BLOCKED", /service is unavailable/],
    [403, "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "googleapis.com", "GOOGLE_WORKSPACE_BLOCKED", /grant lacks the required read-only scope/],
    [403, "SERVICE_DISABLED", "untrusted.test", "GOOGLE_WORKSPACE_BLOCKED", /denied access/],
    [400, null, null, "GOOGLE_WORKSPACE_PROTOCOL", /request format/],
    [429, null, null, "GOOGLE_WORKSPACE_QUOTA", /rate limiting/],
    [401, null, null, "GOOGLE_WORKSPACE_GRANT", /expired or was revoked/],
  ];
  for (const [status, reason, domain, code, message] of errors) {
    const f = driveHarness(t, [() => Response.json({ error: { code: status, message: "PRIVATE_ERROR",
      details: [{ reason, domain }] } }, { status })]);
    const view = await f.viewer.rpc("start");
    await assert.rejects(f.query(view, "Report"), error => {
      assert.equal(error.code, code);
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /PRIVATE_ERROR|synthetic-token/);
      return true;
    });
    assert.equal(f.calls.length, 1, "there is no retry or alternate transport");
    if (status === 401) {
      assert.deepEqual(f.unauthorized, [{ accountKey: "fixture-account", generation: 1 }]);
      await assert.rejects(f.query(view, "Report"), /closed/);
    } else assert.deepEqual(f.unauthorized, []);
  }
});

test("Drive rejects oversized, malformed and non-JSON responses before exposing data or cursors", async t => {
  const f = driveHarness(t, [
    () => new Response(" ".repeat(512 * 1024 + 1), { headers: { "Content-Type": "application/json" } }),
    { files: [{ id: "doc", name: "Report" }], incompleteSearch: "true" },
    { files: [], nextPageToken: "x".repeat(4097) },
    { files: [], nextPageToken: {} },
    { error: { code: 403, message: "PRIVATE_ERROR" } },
    () => new Response("private non-JSON text"),
  ]);
  const view = await f.viewer.rpc("start");
  for (let i = 0; i < 6; i++)
    await assert.rejects(f.query(view, "Report"), { code: "GOOGLE_WORKSPACE_RESPONSE" });
  assert.equal(f.calls.length, 6);
});

test("Drive rejects late results after closing, expiry, revocation or a changed grant", async t => {
  for (const action of ["close", "expire", "revoke", "reconfigure"]) {
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    const f = driveHarness(t, [async () => {
      await waiting;
      return Response.json({ files: [{ id: "doc", name: "PRIVATE_LATE_RESULT" }] });
    }]);
    const view = await f.viewer.rpc("start");
    const pending = f.query(view, "Report");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 1);
    await assert.rejects(f.viewer.rpc("call", { id: view.id, operation: "gmail.search", input: { query: "in:inbox" } }),
      { code: "GOOGLE_WORKSPACE_BUSY" });
    if (action === "close") await f.viewer.rpc("close", { id: view.id });
    if (action === "expire") f.expire();
    if (action === "revoke") f.revoke();
    if (action === "reconfigure") f.changeGrant({ accountKey: "replacement", generation: 2 });
    release();
    await assert.rejects(pending, error => error.name === "AbortError" || error.code === "GOOGLE_WORKSPACE_GRANT");
    assert.equal(f.calls[0].request.signal.aborted, true);
    await assert.rejects(f.query(view, "Report"), /closed/);
  }
});

test("a pending Gmail approval blocks Drive on the same viewer task", async t => {
  const f = driveHarness(t, [request => {
    const { id } = JSON.parse(request.body);
    return Response.json({ jsonrpc: "2.0", id, result: {
      resultType: "input_required", requestState: "opaque-state",
      inputRequests: { approval_choice: { method: "elicitation/create", params: {
        mode: "form", message: "Review", requestedSchema: {
          properties: { approval_choice: { title: "Allow?", enum: ["ALLOW_ONCE", "DENY_ONCE"], enumNames: ["Allow once", "Deny once"] } },
        },
      } } },
    } });
  }]);
  const view = await f.viewer.rpc("start");
  const gmail = await f.viewer.rpc("call", { id: view.id, operation: "gmail.search", input: { query: "in:inbox" } });
  assert.equal(gmail.kind, "approval");
  assert.equal(f.calls[0].url.origin, "https://gmailmcp.googleapis.com");
  await assert.rejects(f.query(view, "Report"), { code: "GOOGLE_WORKSPACE_APPROVAL" });
  assert.equal(f.calls.length, 1);
});

test("Drive rejects stale grant metadata that arrives after headers but before the body completes", async t => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const f = driveHarness(t, [() => new Response(new ReadableStream({
    async start(controller) {
      await waiting;
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ files: [{ name: "PRIVATE_LATE_RESULT" }] })));
      controller.close();
    },
  }), { headers: { "Content-Type": "application/json" } })]);
  const view = await f.viewer.rpc("start");
  const pending = f.query(view, "Report");
  await new Promise(resolve => setImmediate(resolve));
  f.changeGrant({ accountKey: "replacement", generation: 2 });
  release();
  await assert.rejects(pending, error => error.name === "AbortError" || error.code === "GOOGLE_WORKSPACE_GRANT");
  assert.equal(f.calls[0].request.signal.aborted, true);
});

test("Google read-only viewer enforces the actual service grant before transport", async () => {
  const signal = new AbortController().signal;
  const h = harness({ acquire: async () => ({ signal, scopes: [scope("calendar.events.readonly")] }) });
  const { id, googleServices } = await h.viewer.rpc("start");
  assert.deepEqual(googleServices, ["googlecalendar"]);
  for (const operation of ["gmail.search", "gmail.thread", "drive.search"])
    await assert.rejects(h.viewer.rpc("call", { id, operation }), /Connect this Google service/);
  assert.equal(h.calls.length, 0);
  await h.viewer.rpc("call", { id, operation: "calendar.list" });
  assert.equal(h.calls.length, 1);
  h.viewer.close();
  const missing = harness({ acquire: async () => ({ signal, scopes: ["email"] }) });
  await assert.rejects(missing.viewer.rpc("start"), /Connect a Google service/);
  assert.equal(missing.tasks.length, 0);
});
