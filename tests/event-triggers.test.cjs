"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createEventTriggers } = require("../src/event-triggers.cjs");

function harness({ mail = [], pending = false } = {}) {
  let clock = Date.parse("2026-11-29T12:00:00Z");
  let s = {
    roomSkills: [{ id: "s1", name: "Release review", conversationId: "c1", roomId: "r1", enabled: true }, { id: "s2", name: "Announce", conversationId: "c1", roomId: "r1", enabled: true }],
    roomGoals: [],
  };
  const runs = [];
  const t = createEventTriggers({
    getState: () => structuredClone(s),
    updateState: (fn) => { const n = structuredClone(s); const r = fn(n); s = n; return r; },
    skillState: (id) => { const row = s.roomSkills.find((r) => r.id === id); return row && { ...row, pending }; },
    runSkill: async (skill, note) => { runs.push([skill.id, note]); },
    readMail: async () => mail,
    now: () => clock,
  });
  return { t, runs, tick: (ms) => { clock += ms; }, set: (fn) => fn(s) };
}

test("a finished room goal runs the chained skill, but a skill never triggers itself", async () => {
  const h = harness();
  await h.t.rpc("add", { kind: "goal-finished", skillId: "s2", conversationId: "c1" });
  h.tick(1000);
  h.set((s) => s.roomGoals.push(
    { id: "g1", roomId: "r1", status: "completed", objective: "Ship notes", completedAt: "2026-11-29T12:00:01Z" },
    { id: "g2", roomId: "r1", status: "completed", objective: "Announce", skillId: "s2", completedAt: "2026-11-29T12:00:01Z" },
    { id: "g3", roomId: "r9", status: "completed", objective: "Other room", completedAt: "2026-11-29T12:00:01Z" },
    { id: "g0", roomId: "r1", status: "completed", objective: "Before the trigger", completedAt: "2026-11-29T11:00:00Z" }));
  await h.t.checkGoals();
  assert.deepEqual(h.runs, [["s2", "Room goal finished: Ship notes"]]);
  await h.t.checkGoals();
  assert.equal(h.runs.length, 1, "each goal fires once");
});

test("email triggers match sender or subject words on new messages only", async () => {
  const mail = [{ provenance: { provider: "gmail" }, data: { messages: [{ id: "m1", from: "Acme Billing", subject: "Invoice 42" }, { id: "m2", from: "News", subject: "Digest" }] } }];
  const h = harness({ mail });
  await assert.rejects(h.t.rpc("add", { kind: "email", skillId: "s1", conversationId: "c1", match: "" }), /Enter words/);
  await h.t.rpc("add", { kind: "email", skillId: "s1", conversationId: "c1", match: "invoice" });
  await h.t.checkMail();
  assert.deepEqual(h.runs, [["s1", "Gmail: Invoice 42"]]);
  h.tick(120e3);
  await h.t.checkMail();
  assert.equal(h.runs.length, 1, "messages already seen do not fire again");
});

test("limits: once a minute, and never while the skill is running", async () => {
  const h = harness();
  const trig = await h.t.rpc("add", { kind: "webhook", skillId: "s1", conversationId: "c1" });
  assert.equal(await h.t.fire(trig.id, "one"), "started");
  assert.equal(await h.t.fire(trig.id, "two"), "skipped: fired less than a minute ago");
  const busy = harness({ pending: true });
  const t2 = await busy.t.rpc("add", { kind: "webhook", skillId: "s1", conversationId: "c1" });
  assert.equal(await busy.t.fire(t2.id, "x"), "skipped: already running");
  await assert.rejects(h.t.rpc("add", { kind: "webhook", skillId: "s1", conversationId: "other" }), /saved skill from this room/);
  const listed = (await h.t.rpc("list", { conversationId: "c1" })).triggers[0];
  assert.equal(listed.lastResult.result, "skipped: fired less than a minute ago");
  assert.equal(listed.token, undefined, "the secret token is only exposed inside the URL");
});

test("the webhook listens on 127.0.0.1, needs the secret path, and refuses browsers", async (t) => {
  const h = harness();
  const port = await h.t.startServer(0);
  t.after(() => h.t.close());
  const trig = await h.t.rpc("add", { kind: "webhook", skillId: "s1", conversationId: "c1" });
  const { triggers } = await h.t.rpc("list", { conversationId: "c1" });
  const url = triggers[0].url;
  assert.match(url, new RegExp("^http://127\\.0\\.0\\.1:" + port + "/hooks/[A-Za-z0-9_-]{32}$"));
  const ok = await fetch(url, { method: "POST", body: JSON.stringify({ event: "deploy finished" }) });
  assert.equal(ok.status, 202);
  assert.deepEqual(h.runs, [["s1", "Webhook: deploy finished"]]);
  assert.equal((await fetch(url, { method: "POST", headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await fetch(url.replace(/hooks\/.+$/, "hooks/" + "x".repeat(32)), { method: "POST" })).status, 404);
  assert.equal((await fetch(url)).status, 404);
  assert.equal(trig.kind, "webhook");
});
