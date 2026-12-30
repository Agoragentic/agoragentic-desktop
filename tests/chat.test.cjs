"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { createChat, normalizeEndpoint } = require("../src/chat.cjs");

test("local endpoints preserve loopback and reject forwarding hosts", () => {
  assert.equal(
    normalizeEndpoint("http://localhost:1234"),
    "http://localhost:1234/v1",
  );
  for (const url of [
    "https://example.com",
    "http://localhost@external.example",
    "file:///C:/",
    "http://localhost:1234/other",
  ])
    assert.throws(() => normalizeEndpoint(url));
});

test("local endpoints preserve Magnitude's inference base path", () => {
  assert.equal(
    normalizeEndpoint("http://127.0.0.1:10100/inference/v1"),
    "http://127.0.0.1:10100/inference/v1",
  );
  assert.equal(
    normalizeEndpoint("http://127.0.0.1:10100/inference/v1/"),
    "http://127.0.0.1:10100/inference/v1",
  );
});

test("direct local chat calls Magnitude without rewriting its inference base path", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-magnitude-endpoint-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let requested;
  const store = openStore(dir);
  const chat = createChat({
    ...store,
    engine: { connect: async () => ({ endpoint: "http://127.0.0.1:10100/inference/v1", model: "magnitude-model" }) },
    fetchImpl: async (url) => {
      requested = String(url);
      return Response.json({ choices: [{ message: { content: "Magnitude reply" } }] });
    },
  });
  const { id } = await chat("new");
  await chat("send", { id, text: "Use Magnitude." });
  assert.equal(requested, "http://127.0.0.1:10100/inference/v1/chat/completions");
});

test("Prime progress is persisted on the real chat inFlight/assistant surfaces", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-prime-progress-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  const engine = { connect: async () => ({ endpoint: "http://127.0.0.1:12800/v1", model: "fixture" }) };
  let observed;
  const progress = { status: "active", lastProgressAt: 10, receipts: [{ id: "r1", name: "knowledge.search", identity: "digest", state: "requested", startedAt: 10 }] };
  const chat = createChat({ ...store, engine, primeTurn: async ({ onProgress }) => { onProgress(progress); observed = openStore(dir).getState().conversations[0].inFlight.progress; return { text: "Prime reply", tools: [], receipts: [], progress: { ...progress, receipts: [{ ...progress.receipts[0], state: "completed", finishedAt: 11 }] } }; } });
  const { id } = await chat("new");
  await chat("send", { id, text: "Read the workspace." });
  assert.deepEqual(observed, progress);
  const reply = openStore(dir).getState().conversations[0].messages.at(-1);
  assert.equal(reply.primeProgress.receipts[0].state, "completed");
});

test("host-observed Prime activity is durably appended and notified without raw arguments", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-activity-trail-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  const engine = { connect: async () => ({ endpoint: "http://127.0.0.1:12800/v1", model: "fixture" }) };
  const notified = [];
  const chat = createChat({ ...store, engine, onActivity: (_id, event) => notified.push(event), primeTurn: async ({ onToolActivity, activityRunId }) => {
    await onToolActivity({ id: "tool-1", runId: activityRunId, name: "web.search", status: "started", startedAt: "2026-12-02T00:00:00.000Z", source: { query: "public news" }, args: { secret: "must not persist" } });
    await onToolActivity({ id: "tool-1", runId: activityRunId, name: "web.search", status: "completed", startedAt: "2026-12-02T00:00:00.000Z", completedAt: "2026-12-02T00:00:01.000Z", elapsedMs: 1000, source: { query: "public news" }, output: "must not persist" });
    return { text: "I searched.", tools: ["web.search"], receipts: [{ name: "web.search", status: "completed" }], progress: { status: "completed", receipts: [] } };
  } });
  const { id } = await chat("new");
  await chat("send", { id, text: "Search the news." });
  const trail = openStore(dir).getState().conversations[0].activityTrail;
  assert.equal(trail.length, 1);
  assert.equal(trail[0].status, "completed");
  assert.equal(trail[0].source.query, "public news");
  assert.equal("args" in trail[0], false);
  assert.equal("output" in trail[0], false);
  assert.deepEqual(notified.map(event => event.status), ["started", "completed"]);
});

test("startup marks a pending activity trail entry interrupted", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-activity-restart-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  store.updateState(state => state.conversations.push({ id: "old", title: "Old", messages: [], activityTrail: [{ id: "tool-1", runId: "run-1", name: "web.open", status: "started", startedAt: "2026-12-02T00:00:00.000Z", source: { url: "https://example.test" } }] }));
  createChat({ ...openStore(dir) });
  const row = openStore(dir).getState().conversations[0];
  assert.equal(row.activityTrail[0].status, "interrupted");
  assert.ok(row.activityTrail[0].completedAt);
});

test("startup marks persisted inFlight effects unknown without replay", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-prime-restart-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  store.updateState((s) => s.conversations.push({ id: "old", title: "Old", messages: [], inFlight: { text: "write", at: "2026-12-02T00:00:00.000Z", progress: { status: "active", receipts: [{ id: "w", name: "write", identity: "digest", state: "requested" }] } } }));
  createChat({ ...openStore(dir) });
  const row = openStore(dir).getState().conversations[0];
  assert.equal(row.inFlight, undefined);
  assert.equal(row.lastFailure.primeProgress.receipts[0].state, "unknown");
  assert.match(row.lastFailure.error, /restarted/);
});

test("Prime failure persists terminal progress and does not invoke backup", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-prime-failure-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir); let backupCalls = 0;
  const engine = { connect: async () => ({ endpoint: "http://127.0.0.1:12800/v1", model: "fixture" }) };
  const chat = createChat({ ...store, engine, primeTurn: async ({ onProgress }) => { onProgress({ status: "aborted", receipts: [{ id: "w", name: "write", identity: "digest", state: "unknown" }] }); throw Error("effect is unknown"); }, backupRunner: async () => { backupCalls++; return { complete: async () => ({ text: "backup" }) }; } });
  const { id } = await chat("new");
  await assert.rejects(chat("send", { id, text: "Write safely." }), /effect is unknown/);
  const row = openStore(dir).getState().conversations[0];
  assert.equal(backupCalls, 0);
  assert.equal(row.lastFailure.primeProgress.receipts[0].state, "unknown");
  assert.equal(row.inFlight, undefined);
});

test("successful Prime reply clears inFlight in its atomic commit without a redundant write", async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"agora-prime-commit-crash-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const store=openStore(dir);let committed=false;
  const chat=createChat({...store,updateState:fn=>{
    if(committed)throw Error("synthetic process exit before finally cleanup");
    const result=store.updateState(fn);
    if(store.getState().conversations[0]?.messages.at(-1)?.content==="Done")committed=true;
    return result;
  },engine:{connect:async()=>({endpoint:"http://127.0.0.1:1234/v1",model:"fixture"})},
  primeTurn:async()=>({text:"Done",tools:["read"],receipts:[{name:"read",status:"completed"}],progress:{status:"completed",receipts:[]}})});
  const {id}=await chat("new");
  const result=await chat("send",{id,text:"Read"});
  assert.equal(result.messages.at(-1).content,"Done");
  assert.equal(openStore(dir).getState().conversations[0].inFlight,undefined);
  createChat({...openStore(dir)});
  const row=openStore(dir).getState().conversations[0];
  assert.equal(row.messages.length,2);assert.equal(row.lastFailure,undefined);
});

test("conversation history survives restart and is sent on the next turn", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let body;
  const fetchImpl = async (_url, opts) => {
    body = JSON.parse(opts.body);
    assert.equal(opts.redirect, "error");
    return Response.json({
      choices: [{ message: { content: "A local reply" } }],
    });
  };
  const engine = {
    connect: async () => ({
      endpoint: "http://127.0.0.1:12800/v1",
      model: "fixture",
    }),
  };
  let chat = createChat({ ...openStore(dir), engine, fetchImpl });
  const { id } = await chat("new");
  await chat("send", { id, text: "Remember the project name." });
  chat = createChat({ ...openStore(dir), engine, fetchImpl });
  await chat("send", { id, text: "Which project?" });
  assert.deepEqual(
    body.messages.slice(1).map((m) => m.content),
    ["Remember the project name.", "A local reply", "Which project?"],
  );
  assert.equal((await chat("list"))[0].id, id);
  assert.equal((await chat("get", { id })).messages.length, 4);
});

test("local chat holds its foreground lease across preparation and releases it after the turn", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-lease-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let held = 0, profileObserved = false, admissionKind;
  const store = openStore(dir);
  const engine = { connect: async () => ({ endpoint: "http://127.0.0.1:12800/v1", model: "fixture" }) };
  const chat = createChat({ ...store, engine,
    acquireResourceLease: (_kind, kind) => { admissionKind = kind; held++; return () => { held--; }; },
    getProfile: async () => { profileObserved = held === 1; return ""; },
    fetchImpl: async () => { assert.equal(held, 1); return Response.json({ choices: [{ message: { content: "reply" } }] }); },
  });
  const { id } = await chat("new");
  await chat("send", { id, text: "A scheduled local turn", scheduled: "schedule-1" });
  assert.equal(profileObserved, true);
  assert.equal(held, 0);
  assert.equal(admissionKind, "background");
});

test("hosted chat excludes locally injected GitHub Memory Agent briefings", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-memory-boundary-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  store.updateState((s) => { s.settings.provider = "openai"; s.settings.model = "fixture"; });
  store.updateState((s) => s.conversations.push({ id: "agent-chat", title: "GitHub Memory Agent", agentId: "memory-agent", messages: [
    { role: "assistant", kind: "memory-agent-briefing", privateMemory: true, content: "Private issue · https://github.com/private/repo/issues/7", created: "2026-12-01T12:00:00Z" },
  ] }));
  let sent;
  const chat = createChat({ ...store, providers: { complete: async ({ messages }) => { sent = messages; return "Hosted reply"; } }, confirmTransfer: async () => true, agentContext: (_conversation, { hosted }) => hosted ? null : ({ agent: { id: "memory-agent" }, system: "Scoped private memory", builtin: [], extra: [] }) });
  await chat("send", { id: "agent-chat", text: "Summarize the current work." });
  assert.equal(sent.some((message) => /private\/repo|Scoped private memory/.test(message.content)), false);
});

test("local replies using scoped GitHub memory are marked private", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-private-reply-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  store.updateState((s) => s.conversations.push({ id: "agent-chat", title: "GitHub Memory Agent", agentId: "memory-agent", messages: [] }));
  const engine = { connect: async () => ({ endpoint: "http://127.0.0.1:12800/v1", model: "fixture" }) };
  const bodies = [];
  const chat = createChat({ ...store, engine, fetchImpl: async (_url, options) => { bodies.push(JSON.parse(options.body)); return Response.json({ choices: [{ message: { content: "Private sourced answer" } }] }); }, agentContext: () => ({ agent: { id: "memory-agent", name: "GitHub Memory Agent" }, system: "Scoped private memory", privateMemory: true, builtin: [], extra: [] }) });
  await chat("send", { id: "agent-chat", text: "What changed?" });
  await chat("send", { id: "agent-chat", text: "Tell me again." });
  const reply = openStore(dir).getState().conversations[0].messages.at(-1);
  assert.equal(reply.role, "assistant");
  assert.equal(reply.privateMemory, true);
  assert.equal(openStore(dir).getState().conversations[0].messages.at(-2).privateMemory, true);
  assert.equal(bodies[1].messages.some((message) => message.content === "Private sourced answer"), true);
});

test("quick replies carry the private-memory boundary through persisted history", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-private-quick-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  store.updateState((s) => s.conversations.push({ id: "agent-chat", title: "GitHub Memory Agent", agentId: "memory-agent", messages: [] }));
  const seen = [];
  const chat = createChat({
    ...store,
    lanes: {
      enabled: () => true,
      route: async () => ({ lane: "quick", reason: "fixture", by: "test", ms: 0 }),
      quickReply: async (messages) => { seen.push(messages); return { text: "Private quick answer", model: "fixture", ms: 1 }; },
      log: () => {},
    },
    agentContext: () => ({ agent: { id: "memory-agent", name: "GitHub Memory Agent" }, system: "Scoped private memory", privateMemory: true, builtin: [], extra: [] }),
  });
  await chat("send", { id: "agent-chat", text: "What changed?" });
  await chat("send", { id: "agent-chat", text: "Tell me again." });
  const messages = openStore(dir).getState().conversations[0].messages;
  assert.equal(messages[0].privateMemory, true);
  assert.equal(messages[1].privateMemory, true);
  assert.equal(seen[1].some((message) => message.content === "Private quick answer"), true);
});

test("direct local chat stores the generated view with its answer and keeps a reply when formatting fails", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-view-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = { connect: async () => ({ endpoint: "http://127.0.0.1:12800/v1", model: "fixture" }) };
  let formatCalls = 0;
  const surface = { kind: "checklist", title: "Room readiness", source: "Assistant response", items: ["Open the room", "Check the members"] };
  const raw = "Open the room and check the members.";
  const fetchImpl = async (url, options) => {
    assert.equal(url, "http://127.0.0.1:12800/v1/chat/completions");
    const body = JSON.parse(options.body);
    if (body.response_format && ++formatCalls > 1) throw Error("Formatter offline");
    return Response.json({ choices: [{ message: { content: body.response_format ? JSON.stringify(surface) : raw } }] });
  };
  const chat = createChat({ ...openStore(dir), engine, fetchImpl });
  const { id } = await chat("new");
  await chat("send", { id, text: "Make a checklist for room readiness." });
  const first = openStore(dir).getState().conversations[0].messages.at(-1);
  assert.equal(first.content, raw);
  assert.ok(first.created);
  assert.equal(first.generatedSurface.title, surface.title);
  assert.deepEqual(first.generatedSurface.items, surface.items);
  const second = await chat("send", { id, text: "Make a checklist for another room." });
  assert.equal(second.messages.at(-1).content, raw);
  assert.equal(second.messages.at(-1).generatedSurface, undefined);
  assert.equal(formatCalls, 2);
});

test("live activity starts before inference and clears after a failed reply", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-activity-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let rejectReply;
  const waiting = new Promise((_resolve, reject) => { rejectReply = reject; });
  const store = openStore(dir);
  const chat = createChat({ ...store, engine: { connect: () => waiting } });
  const { id } = await chat("new");
  assert.equal(chat.activeCount(), 0);
  const reply = chat("send", { id, text: "A local test" });
  assert.equal(chat.activeCount(), 1);
  rejectReply(Error("fixture failure"));
  await assert.rejects(reply, /fixture failure/);
  assert.equal(chat.activeCount(), 0);
});

test("failed sends preserve history and the store rolls back unsuccessful transactions", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  const chat = createChat({
    ...store,
    engine: {
      connect: async () => {
        throw Error("unavailable");
      },
    },
  });
  const { id } = await chat("new");
  await assert.rejects(chat("send", { id, text: "Retry me" }), /unavailable/);
  assert.equal((await chat("get", { id })).messages.length, 0);
  assert.throws(() =>
    store.updateState((s) => {
      s.conversations = [];
      throw Error("abort");
    }),
  );
  assert.equal(openStore(dir).getState().conversations.length, 1);
});

test("private project and GitHub evidence require the original source permissions for replay", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-scope-chat-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  store.updateState(s => s.conversations.push({ id: "agent-chat", title: "Private", agentId: "reader", messages: [
    { role: "assistant", privateMemory: true, content: "Legacy GitHub claim" },
    { role: "assistant", privateMemory: true, memorySources: ["github","history"], content: "Combined evidence" },
  ] }));
  const bodies = [];
  let memorySources = ["history"];
  const chat = createChat({ ...store,
    engine: { connect: async () => ({ endpoint: "http://127.0.0.1:12800/v1", model: "fixture" }) },
    fetchImpl: async (_url, options) => {
      bodies.push(JSON.parse(options.body));
      return Response.json({ choices: [{ message: { content: "Local commit content" } }] });
    },
    agentContext: () => ({ agent: { id: "reader", name: "Reader" }, privateMemory: true, memorySources, system: "Reader", builtin: [], extra: [] }),
  });
  await chat("send", { id: "agent-chat", text: "Local history" });
  assert.doesNotMatch(JSON.stringify(bodies[0]), /Legacy GitHub claim|Combined evidence/);
  memorySources = ["github"];
  await chat("send", { id: "agent-chat", text: "Recently opened issues" });
  assert.match(JSON.stringify(bodies[1]), /Legacy GitHub claim/);
  assert.doesNotMatch(JSON.stringify(bodies[1]), /Local commit content|Combined evidence/);
});
