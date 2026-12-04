"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createGoogleWorkspaceMcp } = require("../src/google-workspace-mcp.cjs");

const scope = name => "https://www.googleapis.com/auth/" + name;
const complete = value => ({ resultType: "complete", structuredContent: value });
const challenge = {
  resultType: "input_required", requestState: "opaque-google-state",
  inputRequests: { approval_choice: {
    method: "elicitation/create",
    params: { mode: "form", message: "Review this action.", requestedSchema: {
      properties: { approval_choice: { title: "Allow this request?",
        enum: ["ALLOW_ONCE", "ALLOW_TOOL_ALWAYS", "DENY_ONCE"], enumNames: ["Allow once", "Always", "Don't allow"] } },
    } },
  } },
};

function fixture(replies, options = {}) {
  const controller = new AbortController();
  const calls = [];
  let grant = { accountKey: "a", generation: 1, accessToken: "fixture-token", signal: controller.signal,
    scopes: ["gmail.readonly", "gmail.send", "drive.metadata.readonly", "calendar.events.readonly"].map(scope) };
  const mcp = createGoogleWorkspaceMcp({
    clientVersion: "0.19.14", acquireGrant: async () => grant,
    isGrantCurrent: proof => grant.accountKey === proof.accountKey && grant.generation === proof.generation,
    fetchImpl: async (url, request) => {
      const body = JSON.parse(request.body);
      assert.equal(request.headers["Mcp-Method"], body.method, "Google routes stateless requests using the method header");
      assert.equal(request.headers["Mcp-Name"], body.params.name, "The routing name must match the selected tool on every request");
      calls.push({ url, request, body });
      assert.ok(replies.length, "unexpected request");
      const reply = replies.shift();
      if (typeof reply === "function") return reply({ body, request });
      return Response.json({ jsonrpc: "2.0", id: body.id, result: reply });
    },
    ...options,
  });
  return { mcp, calls, revoke: () => controller.abort(), change: changes => { grant = { ...grant, ...changes }; } };
}

test("fixed tool protocol accepts JSON and chunked SSE and projects only scoped results", async t => {
  const encoder = new TextEncoder();
  const f = fixture([complete({
    threads: [{ id: "t1", messageCount: 1, viewUrl: "https://mail.google.com/mail/#inbox/t1",
      messages: [{ id: "m1", subject: "Hello", htmlBody: "<script>", plaintextBody: "not a search field" }] }],
    nextPageToken: "google-opaque-page",
  }), ({ body }) => {
    const envelope = { jsonrpc: "2.0", id: body.id, result: {
      content: [{ type: "text", text: JSON.stringify({ threads: [] }) }],
    } };
    const sse = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(": keepalive\r\ndata: "));
        controller.enqueue(encoder.encode(JSON.stringify(envelope) + "\r\n\r\n"));
        // Leave the stream open. A terminal response must cancel it.
      },
    });
    return new Response(sse, { headers: { "Content-Type": "text/event-stream; charset=UTF-8" } });
  }, complete({ id: "t1", messages: [{ id: "m1", sender: "user@example.test", plaintextBody: "Selected body", htmlBody: "<script>" }] }),
  complete({ files: [{ id: "file", title: "Report", contentSnippet: "not revealed", viewUrl: "https://bad.invalid" }] }),
  complete({ events: [{ id: "event", summary: "Meeting", description: "<p>not revealed</p>", start: { dateTime: "2026-12-10T12:00:00Z" } }] })]);
  const task = f.mcp.createTask({ id: "viewer", locale: "en-US" });
  t.after(task.close);
  const first = await task.call("gmail.search", { query: "in:inbox" });
  assert.equal(first.data.threads[0].messages[0].subject, "Hello");
  assert.doesNotMatch(JSON.stringify(first), /plaintextBody|not a search field|google-opaque-page|<script>/);
  assert.ok(first.data.nextPage);
  const sent = f.calls[0];
  assert.equal(sent.url, "https://gmailmcp.googleapis.com/mcp/v1");
  assert.equal(sent.request.redirect, "error");
  assert.equal(sent.request.headers.Authorization, "Bearer fixture-token");
  assert.equal(sent.request.headers["MCP-Protocol-Version"], "2026-07-28");
  assert.equal(sent.request.headers["Accept-Language"], "en-US");
  assert.deepEqual(sent.body.params._meta["io.modelcontextprotocol/clientCapabilities"], { elicitation: { form: {} } });
  assert.deepEqual(sent.body.params.arguments, { query: "in:inbox", pageSize: 10, view: "THREAD_VIEW_SUMMARY" });
  await assert.rejects(task.call("gmail.search", { query: "changed", page: first.data.nextPage }), /Invalid/);
  assert.deepEqual(await task.call("gmail.search", { query: "in:inbox", page: first.data.nextPage }), { kind: "complete", data: { threads: [] } });
  assert.equal(f.calls[1].body.params.arguments.pageToken, "google-opaque-page");
  await assert.rejects(task.call("gmail.search", { query: "in:inbox", page: first.data.nextPage }), /Invalid/);
  const thread = await task.call("gmail.thread", { threadId: "t1" });
  assert.equal(thread.data.messages[0].body, "Selected body");
  assert.doesNotMatch(JSON.stringify(thread), /<script>/);
  const drive = await task.call("drive.search", { query: "title contains 'Report'" });
  assert.equal(drive.data.files[0].url, null);
  assert.equal(f.calls[3].body.params.arguments.excludeContentSnippets, true);
  assert.doesNotMatch(JSON.stringify(drive), /not revealed/);
  const calendar = await task.call("calendar.list", { startTime: "2026-12-10T00:00:00Z", endTime: "2026-12-11T00:00:00Z" });
  assert.equal(calendar.data.events[0].title, "Meeting");
  assert.doesNotMatch(JSON.stringify(calendar), /not revealed/);
});

test("reply requires exact local authority and retains original arguments and opaque state through one Google confirmation", async t => {
  const approvals = [];
  const f = fixture([challenge, complete({ id: "sent", threadId: "t1" })], {
    authorizeReply: async authority => { approvals.push(authority); return true; },
  });
  const task = f.mcp.createTask({ id: "reply-task" }), other = f.mcp.createTask({ id: "other" });
  t.after(task.close); t.after(other.close);
  const input = { messageId: "resource-message-id", to: "person@example.test", body: "  Exact body.\n" };
  const card = await task.call("gmail.reply", input);
  assert.equal(card.kind, "approval");
  assert.doesNotMatch(JSON.stringify(card), /opaque-google-state|Always|fixture-token/);
  assert.deepEqual(approvals, [{ taskId: "reply-task", accountKey: "a", generation: 1,
    arguments: { messageId: "resource-message-id", to: ["person@example.test"], body: "  Exact body.\n",
      cc: [], bcc: [], replyAll: false, includeSignature: false } }]);
  await assert.rejects(other.decide(card.id, "allow"), /no longer available/);
  await assert.rejects(task.decide(card.id, "ALLOW_TOOL_ALWAYS"), /no longer available/);
  input.body = "changed";
  const result = await task.decide(card.id, "allow");
  assert.equal(result.data.id, "sent");
  assert.deepEqual(f.calls[0].body.params.arguments, f.calls[1].body.params.arguments);
  assert.equal(f.calls[1].body.params.requestState, "opaque-google-state");
  assert.deepEqual(f.calls[1].body.params.inputResponses, { approval_choice: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } } });
  await assert.rejects(task.decide(card.id, "allow"), /no longer available/);
  assert.equal(f.calls.length, 2);
});

test("rejects arbitrary tools, argument changes, missing scope or absent reply authority before network", async t => {
  const f = fixture([]);
  const task = f.mcp.createTask({ id: "one" });
  t.after(task.close);
  await assert.rejects(task.call("gmail.send", {}), /Invalid/);
  await assert.rejects(task.call("gmail.search", { query: "in:inbox", url: "https://untrusted.test" }), /Invalid/);
  await assert.rejects(task.call("gmail.reply", { messageId: "abc", body: "x", to: "target@example.test" }), /Approve/);
  await assert.rejects(task.call("gmail.reply", { messageId: "abc", body: "x", to: "target@example.test\nbcc: bad" }), /Invalid/);
  f.change({ scopes: [scope("gmail.send")] });
  await assert.rejects(task.call("gmail.thread", { threadId: "a" }), /permission/);
  assert.equal(f.calls.length, 0);
});

test("deny and cancel transmit only the negative decision and never replay", async t => {
  for (const choice of ["deny", "cancel"]) {
    const f = fixture([challenge, { resultType: "complete", isError: true, content: [{ type: "text", text: "provider data" }] }]);
    const task = f.mcp.createTask({ id: "viewer" });
    t.after(task.close);
    const approval = await task.call("gmail.search", { query: "in:inbox" });
    assert.deepEqual(await task.decide(approval.id, choice), { kind: "denied" });
    const response = f.calls[1].body.params.inputResponses.approval_choice;
    assert.deepEqual(response, choice === "deny" ? { action: "accept", content: { approval_choice: "DENY_ONCE" } } : { action: "cancel" });
    await assert.rejects(task.decide(approval.id, "allow"), /no longer available/);
    assert.equal(f.calls.length, 2);
  }
});

test("expiry, revoke and changed accounts block elicitation before replay", async t => {
  for (const condition of ["expiry", "revoke", "account"]) {
    let now = 1;
    const f = fixture([challenge], { now: () => now });
    const task = f.mcp.createTask({ id: "viewer" });
    t.after(task.close);
    const approval = await task.call("gmail.search", { query: "in:inbox" });
    if (condition === "expiry") now += 121_000;
    if (condition === "revoke") f.revoke();
    if (condition === "account") f.change({ accountKey: "b", generation: 2 });
    await assert.rejects(task.decide(approval.id, "allow"));
    assert.equal(f.calls.length, 1);
  }
});

test("caller cancellation discards a response from an uncooperative transport", async t => {
  const controller = new AbortController();
  let release;
  const started = new Promise(resolve => { release = resolve; });
  const f = fixture([async ({ body }) => {
    await started;
    return Response.json({ jsonrpc: "2.0", id: body.id, result: complete({ threads: [{ id: "bad" }] }) });
  }]);
  const task = f.mcp.createTask({ id: "cancel-one", signal: controller.signal });
  t.after(task.close);
  const result = task.call("gmail.search", { query: "in:inbox" });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  release();
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(f.calls[0].request.signal.aborted, true);
});

test("revoked token clears the task and notifies the host without exposing provider data", async t => {
  const revoked = [];
  const f = fixture([() => new Response("private provider error", { status: 401 })], {
    onUnauthorized: proof => revoked.push(proof),
  });
  const task = f.mcp.createTask({ id: "expired-grant" });
  t.after(task.close);
  await assert.rejects(task.call("drive.search", { query: "title contains 'draft'" }), { code: "GOOGLE_WORKSPACE_GRANT" });
  assert.deepEqual(revoked, [{ accountKey: "a", generation: 1 }]);
  await assert.rejects(task.call("drive.search", { query: "title contains 'draft'" }), { name: "AbortError" });
  assert.equal(f.calls.length, 1);
});

test("bounded Google HTTP diagnostics preserve only allowlisted reasons", async t => {
  for (const [reason, expected] of [
    ["serviceDisabled", /service is unavailable/],
    ["ACCESS_TOKEN_SCOPE_INSUFFICIENT", /grant lacks the required read-only scope/],
    ["insufficientScope", /grant lacks the required read-only scope/],
    ["AdminPolicyBlock", /administrator blocks/],
    ["AccessDenied", /denied this request/],
    ["private-provider-detail", /denied access/],
  ]) {
    const f = fixture([({ body }) => Response.json({ jsonrpc: "2.0", id: body.id,
      error: { code: 403, message: "private provider message", data: { _meta: { "google.com/error": { details: [{ reason, domain: "mcp.googleapis.com" }] } } } },
    }, { status: 403 })]);
    const task = f.mcp.createTask({ id: "diagnostic-" + reason }); t.after(task.close);
    await assert.rejects(task.call("drive.search", { query: "name contains 'briefing'" }), error => {
      assert.equal(error.code, "GOOGLE_WORKSPACE_BLOCKED");
      assert.match(error.message, expected);
      assert.match(error.message, /\(HTTP 403\)$/);
      assert.doesNotMatch(error.message, /MCP tool error/);
      assert.doesNotMatch(error.message, /private provider|private-provider-detail/);
      return true;
    });
  }
  const badRequest = fixture([({ body }) => Response.json({ jsonrpc: "2.0", id: body.id,
    error: { code: 400, message: "private protocol detail" },
  }, { status: 400 })]);
  const task = badRequest.mcp.createTask({ id: "protocol" }); t.after(task.close);
  await assert.rejects(task.call("drive.search", { query: "name contains 'briefing'" }), error => {
    assert.equal(error.code, "GOOGLE_WORKSPACE_PROTOCOL");
    assert.match(error.message, /request format \(HTTP 400\)/);
    assert.doesNotMatch(error.message, /private protocol detail|MCP tool error/);
    return true;
  });
  const rest = fixture([() => new Response(JSON.stringify({ error: {
    code: 403, status: "PERMISSION_DENIED", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT", domain: "googleapis.com" }],
  } }), { status: 403, headers: { "Content-Type": "application/json" } })]);
  const restTask = rest.mcp.createTask({ id: "rest-error" }); t.after(restTask.close);
  await assert.rejects(restTask.call("drive.search", { query: "name contains 'briefing'" }), error => {
    assert.equal(error.code, "GOOGLE_WORKSPACE_BLOCKED");
    assert.match(error.message, /grant lacks the required read-only scope/);
    assert.match(error.message, /\(HTTP 403\)$/);
    return true;
  });
});

test("in-band tool errors identify the MCP response without leaking provider details", async t => {
  for (const [reason, expected] of [["AdminPolicyBlock", /administrator blocks/], ["private-provider-detail", /denied access/]]) {
    const f = fixture([({ body }) => Response.json({ jsonrpc: "2.0", id: body.id, result: {
      resultType: "complete", isError: true,
      content: [{ type: "text", text: "private provider content" }],
      _meta: { "google.com/error": { details: [{ reason, domain: "mcp.googleapis.com" }] } },
    } })]);
    const task = f.mcp.createTask({ id: "in-band-" + reason }); t.after(task.close);
    await assert.rejects(task.call("drive.search", { query: "title contains 'briefing'" }), error => {
      assert.equal(error.code, "GOOGLE_WORKSPACE_BLOCKED");
      assert.match(error.message, expected);
      assert.match(error.message, /\(MCP tool error\)$/);
      assert.doesNotMatch(error.message, /HTTP 40[03]|private provider|private-provider-detail/);
      return true;
    });
  }
});

test("Drive HTTP text-only scope denial is actionable without exposing arbitrary provider text", async t => {
  for (const [message, expected] of [["Request had insufficient authentication scopes.", /grant lacks the required read-only scope/],
    ["Request had insufficient authentication scopes. PRIVATE_CANARY", /denied access/]]) {
    const f = fixture([({ body }) => Response.json({ jsonrpc: "2.0", id: body.id,
      result: { resultType: "complete", isError: true, content: [{ type: "text", text: message }] } }, { status: 403 })]);
    const task = f.mcp.createTask({ id: "drive-scope" }); t.after(task.close);
    await assert.rejects(task.call("drive.search", { query: "title contains 'Report'" }), error => {
      assert.equal(error.code, "GOOGLE_WORKSPACE_BLOCKED");
      assert.match(error.message, expected); assert.match(error.message, /HTTP 403/);
      assert.doesNotMatch(error.message, /PRIVATE_CANARY/); return true;
    });
    assert.equal(f.calls.length, 1, "No retry or alternate transport after a denial");
  }
});

test("explicit Drive read grant permits metadata projection only", async t => {
  const f = fixture([complete({ files: [{ id: "f", title: "Report", contentSnippet: "PRIVATE_CONTENT" }] })]);
  f.change({ scopes: [scope("drive.readonly")] });
  const task = f.mcp.createTask({ id: "full-drive-grant" }); t.after(task.close);
  const result = await task.call("drive.search", { query: "title contains 'Report'" });
  assert.equal(result.data.files[0].name, "Report");
  assert.equal(f.calls[0].body.params.arguments.excludeContentSnippets, true);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_CONTENT/);
  f.change({ scopes: [scope("drive.file")] });
  await assert.rejects(task.call("drive.search", { query: "title contains 'Report'" }), { code: "GOOGLE_WORKSPACE_SCOPE" });
  assert.equal(f.calls.length, 1);
});

test("untrusted diagnostic domains cannot classify an in-band write as a known denial", async t => {
  const f = fixture([({ body }) => Response.json({ jsonrpc: "2.0", id: body.id, result: {
    resultType: "complete", isError: true,
    _meta: { "google.com/error": { details: [{ reason: "AdminPolicyBlock", domain: "untrusted.example" }] } },
  } })], { authorizeReply: () => true });
  const task = f.mcp.createTask({ id: "wrong-domain" }); t.after(task.close);
  await assert.rejects(task.call("gmail.reply", { messageId: "m", to: "target@example.test", body: "exact" }), error => {
    assert.equal(error.effectStatus, "unknown");
    assert.match(error.message, /outcome is uncertain/);
    return true;
  });
  assert.equal(task.signal.aborted, true);
});

test("cancellation during a bounded HTTP diagnostic is not converted into a provider result", async t => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const f = fixture([async () => {
    const body = new ReadableStream({
      async start(controller) {
        await waiting;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ error: { code: 403, details: [] } })));
        controller.close();
      },
    });
    return new Response(body, { status: 403, headers: { "Content-Type": "application/json" } });
  }]);
  const task = f.mcp.createTask({ id: "diagnostic-cancel" }); t.after(task.close);
  const pending = task.call("drive.search", { query: "name contains 'briefing'" });
  await new Promise(resolve => setImmediate(resolve));
  task.close();
  release();
  await assert.rejects(pending, { name: "AbortError" });
});

test("malformed read responses cannot leave a cursor or expose raw data and ambiguous write failures are not retried", async t => {
  const f = fixture([({ body }) => Response.json({ jsonrpc: "2.0", id: body.id + 1, result: complete({ threads: [] }) }),
    () => { throw Error("untrusted text token fixture-token"); }], { authorizeReply: () => true });
  const task = f.mcp.createTask({ id: "mixed" });
  t.after(task.close);
  await assert.rejects(task.call("gmail.search", { query: "in:inbox" }), { code: "GOOGLE_WORKSPACE_RESPONSE" });
  await assert.rejects(task.call("gmail.reply", { messageId: "m", to: "target@example.test", body: "exact" }),
    error => error.effectStatus === "unknown" && !error.message.includes("fixture-token"));
  assert.equal(f.calls.length, 2);
});


test("oversized bodies are bounded and private transport exceptions are normalized", async t => {
  const f = fixture([() => new Response("x".repeat(512 * 1024 + 1), { headers: { "Content-Type": "application/json" } })]);
  const task = f.mcp.createTask({ id: "size" });
  t.after(task.close);
  await assert.rejects(task.call("gmail.search", { query: "in:inbox" }), { code: "GOOGLE_WORKSPACE_RESPONSE" });
  const denied = fixture([], { acquireGrant: () => { throw Error("secret from upstream"); } });
  const authTask = denied.mcp.createTask({ id: "private-error" });
  t.after(authTask.close);
  await assert.rejects(authTask.call("gmail.search", { query: "in:inbox" }),
    error => error.code === "GOOGLE_WORKSPACE_GRANT" && !error.message.includes("secret"));
});

test("an uncertain Gmail reply clears the active task and refuses a second dispatch", async t => {
  const f = fixture([() => { throw Error("connection lost after dispatch"); }], { authorizeReply: () => true });
  const task = f.mcp.createTask({ id: "uncertain" });
  t.after(task.close);
  const input = { messageId: "one", to: "target@example.test", body: "exact" };
  await assert.rejects(task.call("gmail.reply", input), { effectStatus: "unknown" });
  assert.equal(task.signal.aborted, true);
  await assert.rejects(task.call("gmail.reply", input), { name: "AbortError" });
  assert.equal(f.calls.length, 1);
});


test("an account change during an in-flight read invalidates the response even before an abort notification", async t => {
  let finish;
  const reply = new Promise(resolve => { finish = resolve; });
  const f = fixture([async ({ body }) => {
    await reply;
    return Response.json({ jsonrpc: "2.0", id: body.id, result: complete({ threads: [{ id: "old-account-record" }] }) });
  }]);
  const task = f.mcp.createTask({ id: "account-switch" });
  t.after(task.close);
  const read = task.call("gmail.search", { query: "in:inbox" });
  await new Promise(resolve => setImmediate(resolve));
  f.change({ accountKey: "new-account", generation: 2 });
  finish();
  await assert.rejects(read, { code: "GOOGLE_WORKSPACE_GRANT" });
  assert.equal(task.signal.aborted, true);
});
