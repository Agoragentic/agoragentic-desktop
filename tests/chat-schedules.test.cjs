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
  assert.equal(state.chatSchedules[0].lastRun.result, "ran");
  assert.ok(state.chatSchedules[0].next > t);
  // A run missed by more than six hours is skipped, not run late.
  t += 3 * 86400000;
  assert.equal((await sch.tick()).length, 0);
  assert.equal(state.chatSchedules[0].lastRun.result, "skipped");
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

test("the trust check sees the message in progress, but not one a schedule sent", async () => {
  const state = { conversations: [{ id: "c", messages: [], inFlight: { text: "Email sam@example.com that I'm late", at: new Date().toISOString() } }] };
  let got = null;
  const tc = createTrustCheck({ getState: () => state, updateState: (f) => f(state), checker: async () => ({ complete: async (m) => { got = JSON.parse(m[1].content); return JSON.stringify({ allowed: true, quote: "Email sam@example.com that I'm late", terms: [] }); } }) });
  assert.equal((await tc.check({ conversationId: "c", app: "Gmail", tool: "send", args: { to: "sam@example.com" } })).decision, "allow");
  assert.equal(got.userMessages[0].text, "Email sam@example.com that I'm late");
  state.conversations[0].inFlight.scheduled = true;
  assert.equal((await tc.check({ conversationId: "c", app: "Gmail", tool: "send", args: { to: "sam@example.com" } })).decision, "ask");
});
