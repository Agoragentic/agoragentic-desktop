"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readEvents } = require("../src/app-events.cjs");
const { createEventTriggers } = require("../src/event-triggers.cjs");
const { candidates } = require("../src/proactive.cjs");

test("GitHub, Linear and Slack events read from fixed endpoints", async () => {
  const gh = await readEvents("github", async (url) => {
    assert.equal(url, "https://api.github.com/notifications?per_page=20");
    return [{ id: "1", updated_at: "2026-11-29T12:00:00Z", reason: "review_requested", repository: { full_name: "o/r" }, subject: { title: "Fix build", type: "PullRequest", url: "https://api.github.com/repos/o/r/pulls/7" } }];
  });
  assert.deepEqual(gh[0], { id: "github:1:2026-11-29T12:00:00Z", title: "Fix build", detail: "o/r · PullRequest · review requested", url: "https://github.com/o/r/pull/7", at: "2026-11-29T12:00:00Z" });
  const lin = await readEvents("linear", async (url, method, body) => {
    assert.equal(method, "POST");
    assert.match(body.query, /orderBy: updatedAt/);
    return { data: { issues: { nodes: [{ id: "i", identifier: "ENG-1", title: "Crash", url: "https://linear.app/x", updatedAt: "2026-11-29T12:00:00Z", state: { name: "Todo" }, assignee: { name: "Sam" } }] } } };
  });
  assert.equal(lin[0].title, "ENG-1 Crash");
  assert.equal(lin[0].detail, "Todo · assigned to Sam");
  const queries = [];
  const sl = await readEvents("slack", async (url) => {
    if (url.endsWith("auth.test")) return { ok: true, user_id: "UME" };
    queries.push(new URL(url).searchParams.get("query"));
    return { ok: true, messages: { matches: [{ ts: "1764417600.0001", text: "can you review?", user: "U2", username: "ana", channel: { id: "C1", name: "eng" } }, { ts: "1764417601.0", text: "mine", user: "UME", channel: { id: "C1" } }] } };
  });
  assert.deepEqual(queries, ["<@UME>", "is:dm"]);
  assert.equal(sl.length, 1, "the user's own messages and duplicates are skipped");
  assert.equal(sl[0].title, "ana in #eng: can you review?");
  assert.equal(candidates([{ provenance: { provider: "slack" }, data: { appEvents: sl } }])[0].source, "Slack");
});

test("app triggers fire once per new event, only after they were added, and filter by words", async () => {
  let s = { roomSkills: [{ id: "s1", name: "Triage", conversationId: "c1", enabled: true }] };
  const runs = [];
  let events = [];
  const t = createEventTriggers({
    getState: () => structuredClone(s),
    updateState: (fn) => { const n = structuredClone(s); const r = fn(n); s = n; return r; },
    skillState: (id) => s.roomSkills.find((r) => r.id === id),
    runSkill: async (sk, note) => runs.push(note),
    readMail: async () => [],
    readApp: async (app) => ({ events: app === "github" ? events : [] }),
    now: () => Date.parse("2026-11-29T12:00:00Z"),
  });
  await assert.rejects(t.rpc("add", { kind: "app", app: "jira", skillId: "s1" }), /GitHub, Linear or Slack/);
  await t.rpc("add", { kind: "app", app: "github", skillId: "s1", match: "review" });
  events = [
    { id: "github:old", title: "Old review", detail: "", at: "2026-11-28T00:00:00Z" },
    { id: "github:a", title: "Fix build", detail: "review requested", at: "2026-11-29T12:05:00Z" },
    { id: "github:b", title: "Docs", detail: "mention", at: "2026-11-29T12:05:00Z" },
  ];
  await t.checkApps();
  assert.deepEqual(runs, ["GitHub: Fix build"]);
  await t.checkApps();
  assert.equal(runs.length, 1);
});
