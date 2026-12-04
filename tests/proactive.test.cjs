"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createProactive, candidates, judge, inQuietHours } = require("../src/proactive.cjs");
const { createEmbeddedBackgroundRunner } = require("../src/profile-local.cjs");

const inbox = (messages) => ({ provenance: { provider: "gmail" }, data: { messages } });
const cal = (events) => ({ provenance: { provider: "googlecalendar" }, data: { events } });

function harness({ verdicts, at, records, state = {} }) {
  let s = { proactive: { enabled: true, ...state } };
  let clock = at;
  const delivered = [], prompts = [];
  const p = createProactive({
    getState: () => structuredClone(s),
    updateState: (fn) => { const next = structuredClone(s); const r = fn(next); s = next; return r; },
    readApps: async () => records(),
    runner: async () => ({ complete: async (msgs) => { prompts.push(msgs); return JSON.stringify({ items: verdicts(msgs) }); } }),
    deliver: (item) => delivered.push(item),
    now: () => new Date(clock),
  });
  return { p, delivered, prompts, state: () => s, setClock: (t) => { clock = t; } };
}
const noon = new Date(2026, 10, 25, 12, 0).getTime();

const privateRecords = () => [
  inbox([{ id: "sample-mail", subject: "synthetic-gmail-triage-canary" }]),
  cal([{ id: "sample-event", title: "synthetic-calendar-triage-canary", start: "2026-11-25T15:00" }]),
];

function privateTriage(workModels, completeLocal) {
  const state = { settings: { provider: "subscription", runtime: "codex" }, proactive: { enabled: true }, workModels };
  const admitted = [], hosted = [], delivered = [];
  const store = { getState: () => structuredClone(state), updateState: (update) => update(state) };
  const localRunner = async (_signal, forAgent, choice, kind) => {
    admitted.push({ forAgent, choice, kind });
    return { complete: async (messages) => {
      if (!["starter", "library"].includes(choice.provider)) {
        hosted.push(messages);
        return JSON.stringify({ items: [] });
      }
      const prompt = messages.find(message => message.role === "user").content;
      assert.match(prompt, /synthetic-gmail-triage-canary/);
      assert.match(prompt, /synthetic-calendar-triage-canary/);
      return completeLocal(choice);
    } };
  };
  const proactive = createProactive({
    ...store, readApps: async () => privateRecords(), deliver: item => delivered.push(item),
    runner: createEmbeddedBackgroundRunner({ store, localRunner }), now: () => new Date(noon),
  });
  return { proactive, admitted, hosted, delivered, state };
}

test("proactive Gmail and Calendar triage ignores hosted Background and backup settings", async () => {
  const h = privateTriage(
    { background: { provider: "openai", model: "hosted" }, backup: { provider: "subscription", runtime: "claude" } },
    () => JSON.stringify({ items: [{ id: "gmail:sample-mail", decision: "tell", kind: "mail", message: "Review the test message." }] }),
  );
  assert.deepEqual(await h.proactive.run(), { checked: 2, delivered: 1 });
  assert.deepEqual(h.admitted, [{ forAgent: true, choice: { provider: "starter" }, kind: "background" }]);
  assert.deepEqual(h.hosted, []);
  assert.equal(h.delivered[0].message, "Review the test message.");
});

test("failed proactive local triage never runs a hosted backup or consumes its events", async () => {
  const background = { provider: "library", model: "embedded-primary" };
  const h = privateTriage({ background, backup: { provider: "openai", model: "hosted" } }, () => { throw Error("local inference failed"); });
  await assert.rejects(h.proactive.run(), /local inference failed/);
  assert.deepEqual(h.admitted, [{ forAgent: true, choice: background, kind: "background" }]);
  assert.deepEqual(h.hosted, []);
  assert.deepEqual(h.delivered, []);
  assert.equal(h.state.proactive.seen, undefined);
});

test("proactive triage can fall back to an embedded model with the same admission kind", async () => {
  const backup = { provider: "library", model: "embedded-backup" };
  const h = privateTriage({ background: { provider: "starter" }, backup }, choice => {
    if (choice.provider === "starter") throw Error("starter offline");
    return JSON.stringify({ items: [] });
  });
  assert.deepEqual(await h.proactive.run(), { checked: 2, delivered: 0 });
  assert.deepEqual(h.admitted, [
    { forAgent: true, choice: { provider: "starter" }, kind: "background" },
    { forAgent: true, choice: backup, kind: "background" },
  ]);
  assert.deepEqual(h.hosted, []);
});

test("cancelled embedded admission dispatches neither inference nor fallback", async () => {
  const controller = new AbortController();
  const calls = [];
  const store = { getState: () => ({ workModels: { backup: { provider: "library" } } }) };
  const runner = createEmbeddedBackgroundRunner({
    store,
    async localRunner(signal, _forAgent, choice) {
      assert.equal(signal, controller.signal);
      calls.push(choice.provider);
      controller.abort();
      return { complete: () => calls.push("inference") };
    },
  });
  const model = await runner();
  await assert.rejects(model.complete([], controller.signal), { name: "AbortError" });
  assert.deepEqual(calls, ["starter"]);
});

test("candidates come from inbox headers and calendar events with stable ids", () => {
  const c = candidates([inbox([{ id: "m1", from: "Dana <dana@acme.com>", subject: "Revised quote?", date: "Wed" }]), cal([{ id: "e1", title: "Standup", start: "2026-11-26T09:00" }])]);
  assert.deepEqual(c.map((x) => x.id), ["gmail:m1", "calendar:e1:2026-11-26T09:00"]);
  assert.match(c[0].text, /Subject: Revised quote\?/);
});

test("learned rules override the model, and fallback messages drop email addresses", () => {
  const items = [{ id: "gmail:m1", source: "Gmail", text: "From: dana@acme.com · Subject: Invoice 42 · Date: Wed" }];
  const raw = JSON.stringify({ items: [{ id: "gmail:m1", kind: "Vendor invoice", decision: "silent", message: "" }] });
  const v = judge(raw, items, [{ kind: "vendor invoice", decision: "tell" }]);
  assert.equal(v[0].decision, "tell");
  assert.equal(v[0].ruled, true);
  assert.doesNotMatch(v[0].message, /@/);
  assert.equal(judge("not json", items, []), null);
  assert.deepEqual(judge(JSON.stringify({ items: [{ id: "unknown", decision: "tell" }] }), items, []), []);
});

test("tell now is delivered, later becomes a follow-up, and nothing is judged twice", async () => {
  const h = harness({
    at: noon,
    records: () => [inbox([{ id: "a", from: "Client", subject: "Need the quote today" }, { id: "b", from: "Vendor", subject: "Invoice" }, { id: "c", from: "News", subject: "Weekly digest" }])],
    verdicts: () => [
      { id: "gmail:a", kind: "client reply", decision: "tell", message: "Acme wants the revised quote today." },
      { id: "gmail:b", kind: "invoice", decision: "later", message: "Pay the vendor invoice.", followUpHours: 24 },
      { id: "gmail:c", kind: "newsletter", decision: "silent" },
    ],
  });
  await h.p.run();
  assert.deepEqual(h.delivered.map((d) => d.message), ["Acme wants the revised quote today."]);
  assert.equal(h.p.snapshot().followUps.length, 1);
  await h.p.run();
  assert.equal(h.prompts.length, 1, "already-seen items are not sent to the model again");
  h.setClock(noon + 25 * 3600e3);
  await h.p.run();
  assert.deepEqual(h.delivered.map((d) => d.message).slice(-1), ["Pay the vendor invoice."]);
  assert.equal(h.p.snapshot().followUps.length, 0);
});

test("quiet hours and the daily cap hold updates for the morning", async () => {
  const late = new Date(2026, 10, 25, 23, 30).getTime();
  const h = harness({ at: late, records: () => [inbox([{ id: "x", subject: "Meeting moved" }])], verdicts: () => [{ id: "gmail:x", kind: "meeting change", decision: "tell", message: "Standup moved to 10." }] });
  await h.p.run();
  assert.equal(h.delivered.length, 0);
  const f = h.p.snapshot().followUps[0];
  assert.equal(f.reason, "quiet hours");
  assert.equal(new Date(f.dueAt).getHours(), 8);
  h.setClock(new Date(2026, 10, 26, 8, 1).getTime());
  await h.p.run();
  assert.equal(h.delivered.length, 1);

  const capped = harness({ at: noon, state: { dailyCap: 1 }, records: () => [inbox([{ id: "1" }, { id: "2" }])], verdicts: () => [{ id: "gmail:1", kind: "k", decision: "tell", message: "one" }, { id: "gmail:2", kind: "k", decision: "tell", message: "two" }] });
  await capped.p.run();
  assert.deepEqual(capped.delivered.map((d) => d.message), ["one"]);
  assert.equal(capped.p.snapshot().followUps[0].reason, "daily limit");
  assert.equal(inQuietHours(new Date(2026, 0, 1, 7), { quietStart: 22, quietEnd: 8 }), true);
  assert.equal(inQuietHours(new Date(2026, 0, 1, 12), { quietStart: 22, quietEnd: 8 }), false);
});

test("feedback creates visible rules that reach the model, and off means no reading", async () => {
  const h = harness({ at: noon, records: () => [inbox([{ id: "z", subject: "Invoice" }])], verdicts: () => [] });
  let snap = await h.p.rpc("feedback", { kind: "Vendor invoice", decision: "tell" });
  snap = await h.p.rpc("feedback", { kind: "vendor  invoice!", decision: "silent" });
  assert.deepEqual(snap.rules.map((r) => [r.kind, r.decision]), [["vendor invoice!", "silent"]], "same kind replaces the old rule");
  await h.p.run();
  assert.match(h.prompts[0][0].content, /Learned rules: .*vendor invoice!.*silent/);
  snap = await h.p.rpc("removeRule", { kind: "Vendor invoice" });
  assert.equal(snap.rules.length, 0);
  await assert.rejects(h.p.rpc("feedback", { kind: "", decision: "tell" }), /Choose a kind/);
  await assert.rejects(h.p.rpc("configure", { quietStart: 30 }), /between 0 and 23/);
  const off = harness({ at: noon, state: { enabled: false }, records: () => { throw Error("must not read"); }, verdicts: () => [] });
  assert.equal((await off.p.run()).skipped, "off");
});

test("the morning briefing arrives once a day after quiet hours, from real data", async () => {
  const { morningBriefing } = require("../src/proactive.cjs");
  const morning = new Date(2026, 10, 26, 8, 5).getTime();
  const yesterday = new Date(2026, 10, 25, 15, 0).toISOString();
  const today9 = new Date(2026, 10, 26, 9, 30).toISOString();
  const state = {
    conversations: [{ title: "Release desk", messages: [{ created: yesterday }] }],
    roomGoals: [{ status: "completed", objective: "Ship notes", completedAt: yesterday }, { status: "awaiting-approval", objective: "Publish 0.19" }],
    connections: { records: [{ provenance: { provider: "googlecalendar" }, data: { events: [{ id: "e", title: "Design review", start: today9 }, { id: "f", title: "Next week", start: new Date(2026, 11, 3).toISOString() }] } }] },
    proactive: { briefing: true, followUps: [{ message: "Pay the vendor invoice.", dueAt: new Date(2026, 10, 26, 12).toISOString() }] },
  };
  const text = morningBriefing(state, new Date(morning));
  assert.match(text, /Yesterday: 1 message across 1 conversation · 1 thing finished/);
  assert.match(text, /Today on your calendar:\n• .*Design review/);
  assert.doesNotMatch(text, /Next week/);
  assert.match(text, /Follow-ups due today:\n• Pay the vendor invoice\./);
  assert.match(text, /Waiting on you:\n• Approve room goal: Publish 0\.19/);

  let s = structuredClone(state), clock = morning;
  const delivered = [];
  const p = createProactive({
    getState: () => structuredClone(s), updateState: (fn) => { const n = structuredClone(s); const r = fn(n); s = n; return r; },
    readApps: async () => [], runner: async () => ({ complete: async () => "{}" }), deliver: (i) => delivered.push(i), now: () => new Date(clock),
  });
  await p.run();
  await p.run();
  assert.equal(delivered.filter((d) => d.kind === "briefing").length, 1, "once per day, even with triage off");
  clock = new Date(2026, 10, 27, 6, 0).getTime();
  await p.run();
  assert.equal(delivered.length, 1, "not during quiet hours");
  clock = new Date(2026, 10, 27, 8, 1).getTime();
  await p.run();
  assert.equal(delivered.length, 2);
});
