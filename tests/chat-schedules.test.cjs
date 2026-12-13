"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createChatSchedules, parseSchedule, nextRun } = require("../src/chat-schedules.cjs");
const { createTrustCheck } = require("../src/trust-check.cjs");

test("reads schedules from plain words", () => {
  assert.deepEqual(parseSchedule("Check my inbox every weekday at 8am"), { kind: "weekdays", hour: 8, minute: 0, weekdays: [1, 2, 3, 4, 5], prompt: "Check my inbox" });
  assert.equal(parseSchedule("summarize GitHub PRs daily at 5:30 pm").hour, 17);
  assert.equal(parseSchedule("summarize GitHub PRs daily at 5:30 pm").minute, 30);
  assert.deepEqual(parseSchedule("Every Monday and Thursday at 9, send me the news").weekdays, [1, 4]);
  assert.equal(parseSchedule("each morning give me the weather").hour, 8);
  assert.deepEqual(parseSchedule("check the news every 30 minutes"), { kind: "interval", intervalMinutes: 30, prompt: "check the news" });
  assert.deepEqual(parseSchedule("check the news every 2 hours"), { kind: "interval", intervalMinutes: 120, prompt: "check the news" });
  assert.deepEqual(parseSchedule("check the news hourly"), { kind: "interval", intervalMinutes: 60, prompt: "check the news" });
  assert.equal(parseSchedule("check the news every 10 minutes"), null);
  assert.equal(parseSchedule("What is a daily standup?"), null);
  assert.equal(parseSchedule("Write my daily standup notes"), null);
  assert.equal(parseSchedule("How do I run a backup every day at 2?"), null);
  assert.equal(parseSchedule("Explain recursion"), null);
});

test("next run skips weekends for weekdays", () => {
  const fri6pm = new Date(2026, 10, 27, 18, 0).getTime(); // Friday
  const n = new Date(nextRun({ kind: "weekdays", hour: 8, minute: 0, weekdays: [1, 2, 3, 4, 5] }, fri6pm));
  assert.equal(n.getDay(), 1); assert.equal(n.getHours(), 8);
});

test("offers, creates, runs when due and records the result", async () => {
  let t = new Date(2026, 10, 30, 7, 59).getTime(); // Monday 7:59
  const state = { conversations: [{ id: "c", messages: [] }] };
  const sent = [];
  const sch = createChatSchedules({ getState: () => state, updateState: (f) => f(state), now: () => t, estimateCost: () => 0.05,
    send: async (id, text, sid) => { sent.push({ id, text, sid }); } });
  const offer = await sch.rpc("offer", { text: "check my inbox every weekday at 8", conversationId: "c" });
  assert.equal(offer.explicit, true); assert.equal(offer.cost.perMonth, 1.1);
  const check = sch.offerFor("Any new emails in my inbox?");
  assert.equal(check.explicit, false); assert.match(check.label, /every weekday at 8:00/);
  assert.equal(sch.offerFor("Write a haiku"), null);
  const s = await sch.rpc("create", { conversationId: "c", prompt: offer.prompt, kind: offer.kind, hour: offer.hour, minute: offer.minute });
  assert.equal((await sch.tick()).length, 0);
  t += 2 * 60000;
  const done = await sch.tick();
  assert.equal(done.length, 1); assert.equal(sent[0].text, "check my inbox"); assert.equal(sent[0].sid, s.id);
  assert.equal(state.chatSchedules[0].lastRun.result, "responded");
  assert.ok(state.chatSchedules[0].next > t);
  // A run missed by more than six hours is skipped, not run late.
  t += 3 * 86400000;
  assert.equal((await sch.tick()).length, 0);
  assert.equal(state.chatSchedules[0].lastRun.result, "skipped");
});

test("unsupported explicit recurrences never become weekday offers", () => {
  const state = { conversations: [{ id: "c", messages: [] }] };
  const sch = createChatSchedules({ getState: () => state, updateState: (f) => f(state) });
  assert.equal(sch.offerFor("check the news every 2 weeks"), null);
  assert.equal(sch.offerFor("check the news 24/7"), null);
  assert.equal(sch.offerFor("check the news every 10 minutes"), null);
});

test("interval schedules validate bounds, describe cost and preserve next across recreation", async () => {
  let t = new Date(2026, 10, 30, 7, 59).getTime();
  const state = { conversations: [{ id: "c", messages: [] }] };
  const sent = [];
  const options = { getState: () => state, updateState: (f) => f(state), now: () => t, send: async (...args) => { sent.push(args); return { status: "verified" }; } };
  const first = createChatSchedules(options);
  await assert.rejects(() => first.rpc("create", { conversationId: "c", prompt: "check news", kind: "interval", intervalMinutes: 10 }), /15 minutes/);
  const schedule = await first.rpc("create", { conversationId: "c", prompt: "check news", kind: "interval", intervalMinutes: 30 });
  assert.equal(schedule.label, "every 30 minutes");
  assert.equal(schedule.cost.runsPerMonth, 1440);
  const expectedNext = t + 30 * 60000;
  assert.equal(state.chatSchedules[0].next, expectedNext);
  const restarted = createChatSchedules(options);
  assert.equal(state.chatSchedules[0].next, expectedNext);
  t = expectedNext;
  const done = await restarted.tick();
  assert.equal(done[0].result, "verified");
  assert.equal(sent.length, 1);
});

test("same schedule cannot overlap tick and runNow, and failures are recorded", async () => {
  let release;
  const state = { conversations: [{ id: "c", messages: [] }] };
  const pending = new Promise((resolve) => { release = resolve; });
  const sch = createChatSchedules({ getState: () => state, updateState: (f) => f(state), send: async () => pending });
  const s = await sch.rpc("create", { conversationId: "c", prompt: "check news", kind: "daily", hour: 0, minute: 0 });
  const first = sch.rpc("runNow", { id: s.id });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await sch.rpc("runNow", { id: s.id }), { result: "busy", error: "A run is already in progress." });
  release();
  assert.equal((await first).result, "responded");
  assert.equal(state.chatSchedules[0].lastRun.result, "responded");
});

test("a persisted running run is recovered as interrupted without moving its next slot", () => {
  const next = Date.now() + 3600000;
  const state = { conversations: [{ id: "c", messages: [] }], chatSchedules: [{ id: "s", conversationId: "c", prompt: "check news", kind: "daily", hour: 8, minute: 0, enabled: true, next, lastRun: { at: new Date().toISOString(), result: "running" }, history: [] }] };
  createChatSchedules({ getState: () => state, updateState: (f) => f(state) });
  assert.equal(state.chatSchedules[0].next, next);
  assert.equal(state.chatSchedules[0].lastRun.result, "interrupted");
});

test("ideas come from checks asked on different days", async () => {
  const state = { conversations: [{ id: "c", messages: [
    { role: "user", content: "check my calendar for today", created: "2026-11-20T08:00:00Z" },
    { role: "user", content: "check my calendar for today please", created: "2026-11-21T08:00:00Z" },
    { role: "user", content: "write a poem", created: "2026-11-21T09:00:00Z" },
  ] }] };
  const sch = createChatSchedules({ getState: () => state, updateState: (f) => f(state), send: async () => {} });
  const { ideas } = await sch.rpc("list");
  assert.equal(ideas.length, 1); assert.equal(ideas[0].days, 2);
});

test("idle construction does not write; persistence failure releases the running lock", async () => {
  const state = { conversations: [{ id: "c", messages: [] }] };
  let fail = false, writes = 0, sends = 0;
  const scheduler = createChatSchedules({ getState: () => state, updateState: fn => { writes++; if (fail) throw Error("disk unavailable"); return fn(state); }, send: async () => { sends++; } });
  assert.equal(writes, 0);
  const job = await scheduler.rpc("create", { conversationId: "c", prompt: "Check the inbox", kind: "interval", intervalMinutes: 30 });
  fail = true;
  await assert.rejects(scheduler.rpc("runNow", { id: job.id }), /disk unavailable/);
  assert.equal(sends, 0);
  fail = false;
  assert.equal((await scheduler.rpc("runNow", { id: job.id })).result, "responded");
  assert.equal(sends, 1);
});

test("the trust check sees the message in progress, but not one a schedule sent", async () => {
  const state = { conversations: [{ id: "c", messages: [], inFlight: { text: "Email sam@example.com that I'm late", at: new Date().toISOString() } }] };
  let got = null;
  const tc = createTrustCheck({ getState: () => state, updateState: (f) => f(state), checker: async () => ({ complete: async (m) => { got = JSON.parse(m[1].content); return JSON.stringify({ allowed: true, quote: "Email sam@example.com that I'm late", terms: [] }); } }) });
  assert.equal((await tc.check({ conversationId: "c", app: "Gmail", tool: "send", args: { to: "sam@example.com" } })).decision, "allow");
  assert.equal(got.userMessages[0].text, "Email sam@example.com that I'm late");
  state.conversations[0].inFlight.scheduled = true;
  assert.equal((await tc.check({ conversationId: "c", app: "Gmail", tool: "send", args: { to: "sam@example.com" } })).decision, "ask");
});

test("scheduled chat preserves unknown, failed, and approval-waiting receipt outcomes", async () => {
  const state = { conversations: [{ id: "c", messages: [] }] };
  const outcomes = [
    [{ status: "unknown", name: "write" }, "unconfirmed"],
    [{ status: "failed", name: "read" }, "failed"],
    [{ status: "awaiting-approval", name: "send" }, "waiting-approval"],
  ];
  for (const [row, expected] of outcomes) {
    const schedules = createChatSchedules({ getState: () => state, updateState: (f) => f(state), send: async () => ({ messages: [{ toolReceipts: [row] }] }) });
    const schedule = await schedules.rpc("create", { conversationId: "c", prompt: "check news", kind: "interval", intervalMinutes: 30 });
    await schedules.rpc("runNow", { id: schedule.id });
    assert.equal(state.chatSchedules[0].lastRun.result, expected);
    state.chatSchedules.shift();
  }
});

test("receipt uncertainty outranks direct success and pauses recurrence until explicit resume", async () => {
  let clock = new Date("2026-12-03T12:00:00Z").getTime(), calls = 0;
  const state = { conversations: [{ id: "c", messages: [] }] };
  const send = async () => { calls++; return { status: "responded", messages: [{ toolReceipts: [{ status: "unknown", name: "write" }] }] }; };
  const options = { getState: () => state, updateState: (f) => f(state), now: () => clock, send };
  const scheduler = createChatSchedules(options);
  const saved = await scheduler.rpc("create", { conversationId: "c", prompt: "check status", kind: "interval", intervalMinutes: 30 });
  clock = state.chatSchedules[0].next;
  assert.equal((await scheduler.tick())[0].result, "unconfirmed");
  assert.equal(calls, 1); assert.equal(state.chatSchedules[0].enabled, false); assert.match(state.chatSchedules[0].pauseReason, /unconfirmed/);
  clock += 31 * 60000;
  assert.deepEqual(await scheduler.tick(), []); assert.equal(calls, 1);
  const restarted = createChatSchedules(options);
  assert.deepEqual(await restarted.tick(), []); assert.equal(calls, 1);
  await restarted.rpc("setEnabled", { id: saved.id, enabled: true });
  assert.equal(state.chatSchedules[0].pauseReason, undefined);
  assert.equal((await restarted.rpc("runNow", { id: saved.id })).result, "unconfirmed");
  assert.equal(calls, 2); assert.equal(state.chatSchedules[0].enabled, false);
});

test("approval-waiting receipt is paused, not failed", async () => {
  const state = { conversations: [{ id: "c", messages: [] }] };
  const scheduler = createChatSchedules({ getState: () => state, updateState: (f) => f(state), send: async () => ({ status: "responded", messages: [{ toolReceipts: [{ status: "awaiting-approval", name: "send" }] }] }) });
  const saved = await scheduler.rpc("create", { conversationId: "c", prompt: "check status", kind: "interval", intervalMinutes: 30 });
  const result = await scheduler.rpc("runNow", { id: saved.id });
  assert.equal(result.result, "waiting-approval"); assert.equal(state.chatSchedules[0].lastRun.result, "waiting-approval");
  assert.equal(state.chatSchedules[0].enabled, false); assert.equal(state.chatSchedules[0].lastRun.error, undefined);
});

test("manual request IDs make dropped acknowledgments safe and reject stale revisions", async () => {
  const state = { conversations: [{ id: "c", messages: [] }] }, sent = [];
  const scheduler = createChatSchedules({ getState: () => state, updateState: (f) => f(state), send: async (_id, _text, _sid, meta) => { sent.push(meta); return { status: "verified", model: "fixture-model" }; } });
  const saved = await scheduler.rpc("create", { conversationId: "c", prompt: "check status", kind: "interval", intervalMinutes: 30 });
  const first = await scheduler.rpc("runNow", { id: saved.id, requestId: "manual-1", expectedRevision: saved.revision });
  assert.equal(first.result, "verified"); assert.equal(sent.length, 1); assert.equal(sent[0].requestId, "manual-1");
  const replay = await scheduler.rpc("runNow", { id: saved.id, requestId: "manual-1", expectedRevision: saved.revision });
  assert.equal(replay.replayed, true); assert.equal(sent.length, 1);
  await assert.rejects(scheduler.rpc("runNow", { id: saved.id, requestId: "manual-2", expectedRevision: saved.revision }), /changed/);
});

test("stop this run cancels the active request without pausing recurrence", async () => {
  let release; const state = { conversations: [{ id: "c", messages: [] }] };
  const pending = new Promise((resolve) => { release = resolve; });
  const scheduler = createChatSchedules({ getState: () => state, updateState: (f) => f(state), send: async (_id, _text, _sid, meta) => { await pending; if (meta.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" }); return { status: "verified" }; } });
  const saved = await scheduler.rpc("create", { conversationId: "c", prompt: "check status", kind: "interval", intervalMinutes: 30 });
  const run = scheduler.rpc("runNow", { id: saved.id, requestId: "stop-1", expectedRevision: saved.revision });
  await new Promise((resolve) => setImmediate(resolve));
  await scheduler.rpc("stopRun", { id: saved.id }); release();
  assert.equal((await run).result, "cancelled");
  assert.equal(state.chatSchedules[0].enabled, true); assert.equal(state.chatSchedules[0].lastRun.result, "cancelled");
});

test("stale stop requests cannot cancel a newer chat run", async () => {
  let release; const state = { conversations: [{ id: "c", messages: [] }] };
  const pending = new Promise((resolve) => { release = resolve; });
  const scheduler = createChatSchedules({ getState: () => state, updateState: (f) => f(state), send: async (_id, _text, _sid, meta) => { await pending; return { status: meta.signal?.aborted ? "cancelled" : "verified" }; } });
  const saved = await scheduler.rpc("create", { conversationId: "c", prompt: "check status", kind: "interval", intervalMinutes: 30 });
  const run = scheduler.rpc("runNow", { id: saved.id, requestId: "stale-stop", expectedRevision: saved.revision });
  await new Promise((resolve) => setImmediate(resolve));
  const runId = state.chatSchedules[0].lastRun.runId;
  await scheduler.rpc("stopRun", { id: saved.id, runId: "old-run" });
  release();
  assert.equal((await run).result, "verified"); assert.equal(state.chatSchedules[0].lastRun.result, "verified"); assert.equal(runId, state.chatSchedules[0].lastRun.runId);
});
