"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// quick-search.js imports control-icon.js, which only touches the DOM when called.
const load = () => import(pathToFileURL(path.join(__dirname, "..", "ui", "quick-search.js")).href);

test("conversation hits collapse to one row per conversation with a count", async () => {
  const { collapseConversations } = await load();
  const out = collapseConversations([
    { kind: "Conversation", id: "a", title: "Planning" },
    { kind: "Note", id: "n1", title: "Note" },
    { kind: "Conversation", id: "a", title: "Planning" },
    { kind: "Conversation", id: "b", title: "Release" },
  ]);
  assert.deepEqual(out.map((x) => [x.kind, x.id, x.matchCount]), [
    ["Conversation", "a", 2],
    ["Note", "n1", undefined],
    ["Conversation", "b", 1],
  ]);
});

test("groups follow a stable kind order", async () => {
  const { groupResults } = await load();
  const kinds = groupResults([
    { kind: "Task" }, { kind: "Note" }, { kind: "Conversation" }, { kind: "Mystery" },
  ]).map(([k]) => k);
  assert.deepEqual(kinds, ["Conversation", "Note", "Task", "Mystery"]);
});
