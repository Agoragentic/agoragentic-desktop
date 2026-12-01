"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const load = () => import(pathToFileURL(path.join(__dirname, "..", "ui", "conversation-context.js")).href);

test("room work groups what needs the person ahead of running and queued work", async () => {
  const { groupWork } = await load();
  const g = groupWork({
    tasks: [
      { key: "a", status: "Working" },
      { key: "b", status: "Needs approval" },
      { key: "c", status: "Queued" },
      { key: "d", status: "Up next" },
      { key: "e", status: "Sending" },
    ],
    recent: [{ key: "f", status: "Completed" }],
  });
  assert.deepEqual(g.waiting.map((t) => t.key), ["b"]);
  assert.deepEqual(g.running.map((t) => t.key), ["a", "e"]);
  assert.deepEqual(g.queued.map((t) => t.key), ["c", "d"]);
  assert.deepEqual(g.recent.map((t) => t.key), ["f"]);
  assert.deepEqual(groupWork(null), { waiting: [], running: [], queued: [], recent: [] });
});

test("relative times stay short and tolerate bad input", async () => {
  const { relativeTime } = await load();
  const now = Date.parse("2026-11-28T12:00:00Z");
  assert.equal(relativeTime("2026-11-28T11:59:50Z", now), "just now");
  assert.equal(relativeTime("2026-11-28T11:30:00Z", now), "30 min ago");
  assert.equal(relativeTime("2026-11-28T09:00:00Z", now), "3 h ago");
  assert.equal(relativeTime("2026-11-26T12:00:00Z", now), "2 d ago");
  assert.equal(relativeTime("", now), "");
  assert.equal(relativeTime("not a date", now), "");
});

test("routine schedules and next-run times read naturally", async () => {
  const { describeSchedule, untilTime } = await load();
  assert.match(describeSchedule({ kind: "weekly", hour: 9, minute: 0, weekdays: [5, 1, 2, 3, 4] }), /^Weekdays at /);
  assert.match(describeSchedule({ kind: "weekly", hour: 9, minute: 0, weekdays: [1, 3] }), /^Mon, Wed at /);
  assert.match(describeSchedule({ kind: "daily", hour: 17, minute: 30 }), /^Every day at /);
  assert.equal(describeSchedule(null), "");
  const now = Date.parse("2026-11-28T12:00:00Z");
  assert.equal(untilTime(now + 30e3, now), "any moment");
  assert.equal(untilTime(now + 20 * 60e3, now), "in 20 min");
  assert.equal(untilTime(new Date(now + 5 * 3600e3).toISOString(), now), "in 5 h");
  assert.equal(untilTime(now + 3 * 86400e3, now), "in 3 d");
  assert.equal(untilTime("nope", now), "");
});
