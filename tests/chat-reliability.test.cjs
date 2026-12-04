"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createChat, normalizeRuntimeEndpoint } = require("../src/chat.cjs");
const { createChatSchedules } = require("../src/chat-schedules.cjs");
const { createScheduledChatSender } = require("../src/scheduled-chat.cjs");
const { createLocalExecution } = require("../src/local-execution.cjs");
const { createResourcePlanCoordinator } = require("../src/resource-plan.cjs");
const { openStore } = require("../src/store.cjs");

globalThis.fetch = async () => { throw Error("Unexpected network request in chat reliability test"); };

const createConversation = (id = "c") => ({ id, messages: [] });

test("legacy chats without updated timestamps remain listable beside newly seeded chats", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agoragentic-undated-chat-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, "workspace.json"), JSON.stringify({ version: 1, settings: { provider: "starter" },
    conversations: [{ id: "legacy", title: "Preserved", messages: [{ role: "user", content: "An old note" }] },
      { id: "new", title: "Prime", updated: "2026-12-04T12:00:00.000Z", messages: [] }] }));
  const store = openStore(directory), chat = createChat(store);
  assert.deepEqual((await chat("list")).map(row => row.id), ["new", "legacy"]);
  assert.equal(store.getState().conversations[0].messages[0].content, "An old note");
  assert.equal(store.getState().conversations[0].messages[0].created, undefined);
});
function memory(initial, beforeCommit = () => {}) {
  let state = initial;
  return {
    getState: () => structuredClone(state),
    updateState: (fn) => {
      const next = structuredClone(state);
      const result = fn(next);
      beforeCommit(next);
      state = next;
      return result;
    },
  };
}

function delayedResponse() {
  let enter, resolve, reject;
  const started = new Promise(done => { enter = done; });
  const response = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { started, resolve, reject, complete: signal => { enter(signal); return response; } };
}

test("Desktop, hosted and subscription cancel reach an uncooperative response and prevent commit", async () => {
  for (const provider of ["desktop-inference", "openai", "subscription"]) {
    const pending = delayedResponse();
    const store = memory({ settings: { provider, model: "test", runtime: "codex" }, conversations: [createConversation()] });
    let backups = 0;
    const chat = createChat({
      ...store,
      inferenceIdentity: () => "synthetic",
      desktopInference: { complete: (_messages, signal) => pending.complete(signal) },
      providers: { complete: ({ signal }) => pending.complete(signal) },
      subscriptions: { complete: async ({ signal }) => ({ text: await pending.complete(signal) }) },
      backupRunner: async () => { backups++; throw Error("Backup must not start after cancel"); },
    });
    const running = chat("send", { id: "c", text: "What changed?" });
    const signal = await pending.started;
    assert.deepEqual(await chat("cancel", { id: "c" }), { cancelled: true });
    assert.equal(signal?.aborted, true, provider);
    pending.resolve("A late answer");
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(backups, 0);
    assert.equal(chat.activeCount(), 0);
    assert.deepEqual(store.getState().conversations[0].messages, []);
  }
});

test("cancelling formatting keeps late replies from committing and releases the Work model", async () => {
  const pending = delayedResponse();
  const store = memory({ settings: { provider: "starter", model: "test" }, conversations: [createConversation()] });
  let released = 0, requests = 0;
  const chat = createChat({
    ...store,
    beginLocal: async () => ({ config: { endpoint: "http://127.0.0.1:1/v1", model: "test" }, release: () => released++ }),
    fetchImpl: async (_url, { signal }) => ++requests === 1
      ? { ok: true, json: async () => ({ choices: [{ message: { content: "Check the backup." } }] }) }
      : pending.complete(signal),
  });
  const running = chat("send", { id: "c", text: "Make a checklist" });
  const signal = await pending.started;
  await chat("cancel", { id: "c" });
  assert.equal(signal.aborted, true);
  pending.reject(Error("Formatting stopped"));
  await assert.rejects(running, { name: "AbortError" });
  assert.equal(released, 1);
  assert.deepEqual(store.getState().conversations[0].messages, []);
});

test("late backup and Quick responses cannot publish after cancellation", async () => {
  for (const quick of [false, true]) {
    const pending = delayedResponse();
    const store = memory({ settings: { provider: "openai", model: "test" }, conversations: [createConversation()] });
    const chat = createChat({
      ...store,
      lanes: quick ? { enabled: () => true, route: () => ({ lane: "quick" }), log() {},
        quickReply: async (_messages, { signal }) => ({ text: await pending.complete(signal) }) } : null,
      providers: { complete: async () => { throw Error("Synthetic primary failure"); } },
      backupRunner: async () => ({ complete: (_messages, signal) => pending.complete(signal) }),
    });
    const running = chat("send", { id: "c", text: "Give me the result." });
    const signal = await pending.started;
    await chat("cancel", { id: "c" });
    assert.equal(signal.aborted, true);
    pending.resolve("Late answer");
    await assert.rejects(running, { name: "AbortError" });
    assert.deepEqual(store.getState().conversations[0].messages, []);
  }
});

test("a committed automatic answer reconciles the exact due slot after a failed schedule checkpoint", async (t) => {
  let clock = Date.parse("2026-12-04T12:00:00Z"), failCheckpoint = false, calls = 0;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agoragentic-schedule-checkpoint-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const workspace = openStore(directory);
  workspace.updateState(state => {
    state.settings = { provider: "starter", model: "test" };
    state.conversations = [createConversation()];
  });
  const makeSchedules = (store) => {
    const chat = createChat({
      ...store,
      beginLocal: async () => ({ config: { endpoint: "http://127.0.0.1:1/v1", model: "test" }, release() {} }),
      primeTurn: async () => {
        calls++;
        return { text: "Checked.", receipts: [{ status: "completed", name: "synthetic-read" }] };
      },
    });
    const send = createScheduledChatSender({ chat, store, usage: { run: (_kind, fn) => fn() } });
    return createChatSchedules({
      ...store, send, now: () => clock,
      updateState: fn => store.updateState(next => {
        const result = fn(next);
        if (failCheckpoint && next.chatSchedules?.[0]?.lastRun?.result === "responded") throw Error("Synthetic scheduler checkpoint failure");
        return result;
      }),
    });
  };
  const scheduler = makeSchedules(workspace);
  const schedule = await scheduler.rpc("create", { conversationId: "c", prompt: "Check status", kind: "interval", intervalMinutes: 15 });
  clock = Date.parse(schedule.nextAt);
  failCheckpoint = true;
  await scheduler.tick();
  const crashed = workspace.getState();
  const answer = crashed.conversations[0].messages.at(-1);
  assert.equal(crashed.chatSchedules[0].lastRun.result, "running");
  assert.equal(answer.scheduleRunId, crashed.chatSchedules[0].lastRun.runId);
  assert.equal(answer.scheduleSlot, clock);
  assert.equal(crashed.conversations[0].messages[0].kind, "scheduled");
  failCheckpoint = false;
  const reopened = openStore(directory);
  const restarted = makeSchedules(reopened);
  assert.deepEqual(await restarted.tick(), []);
  assert.equal(calls, 1);
  assert.equal(reopened.getState().chatSchedules[0].lastRun.result, "responded");
  assert.ok(reopened.getState().chatSchedules[0].next > clock);
});

test("ambiguous automatic recovery pauses and refuses both automatic and ad hoc replay", async () => {
  const clock = Date.parse("2026-12-04T12:00:00Z");
  const store = memory({
    conversations: [createConversation()],
    chatSchedules: [{ id: "s", conversationId: "c", prompt: "Check status", kind: "interval",
      intervalMinutes: 15, next: clock, enabled: true,
      lastRun: { at: new Date(clock).toISOString(), runId: "uncertain", result: "running" } }],
  });
  let calls = 0;
  const scheduler = createChatSchedules({ ...store, now: () => clock, send: async () => { calls++; } });
  assert.equal(store.getState().chatSchedules[0].lastRun.result, "interrupted");
  assert.equal(store.getState().chatSchedules[0].enabled, false);
  assert.deepEqual(await scheduler.tick(), []);
  assert.equal((await scheduler.rpc("runNow", { id: "s" })).result, "paused");
  assert.equal(calls, 0);
});

test("thrown Prime uncertainty remains a schedule hold with a visible receipt", async () => {
  let clock = Date.parse("2026-12-04T12:00:00Z");
  const store = memory({ settings: { provider: "starter", model: "test" }, conversations: [createConversation()] });
  const chat = createChat({
    ...store,
    beginLocal: async () => ({ config: { endpoint: "http://127.0.0.1:1/v1", model: "test" }, release() {} }),
    primeTurn: async () => {
      throw Object.assign(Error("The effect was not observed"), {
        primeProgress: { status: "aborted", receipts: [{ name: "synthetic", state: "unknown", id: "synthetic-call" }] },
      });
    },
  });
  const send = createScheduledChatSender({ chat, store, usage: { run: (_kind, fn) => fn() } });
  const schedules = createChatSchedules({ ...store, send, now: () => clock });
  const schedule = await schedules.rpc("create", { conversationId: "c", prompt: "Check status", kind: "interval", intervalMinutes: 15 });
  clock = Date.parse(schedule.nextAt);
  assert.equal((await schedules.tick())[0].result, "unconfirmed");
  const state = store.getState();
  assert.equal(state.chatSchedules[0].enabled, false);
  assert.equal(state.conversations[0].messages.at(-1).toolReceipts[0].status, "unknown");
  assert.equal(state.conversations[0].messages.at(-1).scheduleRunId, state.chatSchedules[0].lastRun.runId);
});

test("memory wait checkpoints once, yields to unrelated work, and resumes the original slot", async () => {
  let clock = Date.parse("2026-12-04T12:00:00Z"), availableRamMiB = 1024, writes = 0, localCalls = 0, hostedCalls = 0;
  const store = memory({ settings: { provider: "starter", model: "test" }, conversations: [createConversation("local"), createConversation("hosted")] }, () => { writes++; });
  const sample = async () => ({ capturedAt: clock, ramMiB: 16_384, availableRamMiB });
  const engine = { connect: async () => ({ endpoint: "http://127.0.0.1:1/v1", model: "test" }) };
  const coordinator = createResourcePlanCoordinator({ readSnapshot: sample, now: () => clock, policy: { recoveryDwellMs: 0 } });
  const execution = createLocalExecution({ engine, coordinator, readSnapshot: sample });
  const chat = createChat({
    ...store,
    beginLocal: execution.begin,
    agentModel: ({ id }) => id === "hosted" ? { provider: "openai" } : null,
    providers: { complete: async () => { hostedCalls++; return "Hosted done."; } },
    primeTurn: async () => { localCalls++; return { text: "Local done." }; },
    lanes: { enabled: () => true, route: () => { throw Error("Scheduled work must use background Work admission"); } },
  });
  const send = createScheduledChatSender({ chat, store, usage: { run: (_kind, fn) => fn() } });
  const schedules = createChatSchedules({ ...store, send, now: () => clock });
  const hosted = await schedules.rpc("create", { conversationId: "hosted", prompt: "Get synthetic status", kind: "interval", intervalMinutes: 15 });
  const local = await schedules.rpc("create", { conversationId: "local", prompt: "Check synthetic status", kind: "interval", intervalMinutes: 15 });
  clock = Date.parse(local.nextAt);
  const outcome = await schedules.tick();
  assert.ok(outcome.some(row => row.id === hosted.id && row.result === "unverified"));
  assert.equal(hostedCalls, 1);
  assert.equal(localCalls, 0);
  const waiting = store.getState().chatSchedules.find(row => row.id === local.id).lastRun;
  assert.equal(waiting.result, "waiting-memory");
  const waitWrites = writes;
  await schedules.tick();
  assert.equal(writes, waitWrites, "an unchanged wait needs no additional workspace transaction");
  availableRamMiB = 12_000;
  await schedules.tick();
  assert.equal(localCalls, 1);
  assert.equal(store.getState().conversations[0].messages.at(-1).scheduleRunId, waiting.runId);
  assert.equal(store.getState().conversations[0].messages.at(-1).scheduleSlot, waiting.slot);
});

test("chat exposes and cancels a durable pre-inference wait between scheduler ticks", async () => {
  const clock = Date.parse("2026-12-04T12:00:00Z");
  const store = memory({ settings: {}, conversations: [createConversation()], chatSchedules: [{
    id: "s", conversationId: "c", prompt: "Check status", kind: "interval", intervalMinutes: 15, next: clock,
    enabled: true, lastRun: { at: new Date(clock).toISOString(), runId: "waiting", slot: clock,
      result: "waiting-memory", resourceWait: { phase: "before-inference", reason: "Insufficient RAM" } },
  }] });
  const schedules = createChatSchedules({ ...store, send: () => assert.fail("Cancelled slot must not dispatch"), now: () => clock });
  const chat = createChat({ ...store, cancelScheduledWait: schedules.cancelWaiting });
  assert.deepEqual((await chat("get", { id: "c", tail: 100 })).scheduledWait, {
    scheduleId: "s", runId: "waiting", at: new Date(clock).toISOString(), reason: "Insufficient RAM",
  });
  assert.deepEqual(await chat("cancel", { id: "c" }), { cancelled: true });
  assert.deepEqual(await chat("cancel", { id: "c" }), { cancelled: false });
  assert.equal((await chat("get", { id: "c" })).scheduledWait, undefined);
  assert.deepEqual(await schedules.tick(), []);
  const schedule = store.getState().chatSchedules[0];
  assert.equal(schedule.enabled, true);
  assert.equal(schedule.lastRun.result, "cancelled");
  assert.equal(schedule.next, clock + 15 * 60_000);
});

test("runtime endpoint and bounded history contracts preserve exact compatibility", async () => {
  for (const runtime of ["prime", "pi"]) {
    assert.equal(normalizeRuntimeEndpoint("http://localhost:1234/", runtime), "http://localhost:1234/v1");
    assert.throws(() => normalizeRuntimeEndpoint("https://localhost:1234/v1", runtime), /require an HTTP/);
    assert.throws(() => normalizeRuntimeEndpoint("http://[::1]:1234/v1", runtime), /require an HTTP/);
  }
  assert.equal(normalizeRuntimeEndpoint("https://[::1]:1234", "desktop"), "https://[::1]:1234/v1");
  assert.throws(() => normalizeRuntimeEndpoint("http://example.com:1234", "desktop"), /loopback/);
  const conversation = createConversation();
  conversation.messages = ["old", "recent", "latest"].map(content => ({ role: "user", content }));
  const chat = createChat(memory({ settings: {}, conversations: [conversation] }));
  const result = await chat("get", { id: "c", tail: 2 });
  assert.deepEqual(result.messages.map(row => row.content), ["recent", "latest"]);
  assert.equal(result.totalMessages, 3);
  assert.equal(result.messageOffset, 1);
  assert.equal((await chat("get", { id: "c" })).messages.length, 3);
  await assert.rejects(chat("get", { id: "c", tail: -2 }), /positive message history size/);
});
