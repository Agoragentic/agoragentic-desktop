"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const load = () => import(pathToFileURL(path.join(__dirname, "..", "ui", "knowledge-home.js")).href);

test("knowledge cards show one card per conversation, newest first", async () => {
  const { knowledgeItems } = await load();
  const out = knowledgeItems([
    { kind: "Conversation", id: "c1", updated: "2026-11-20" },
    { kind: "Note", id: "n1", updated: "2026-11-27" },
    { kind: "Conversation", id: "c1", updated: "2026-11-20" },
    { kind: "Conversation", id: "c2", updated: "2026-11-28" },
    { kind: "Task", id: "t1" },
  ]);
  assert.deepEqual(out.map((x) => x.id), ["c2", "n1", "c1", "t1"]);
  assert.deepEqual(knowledgeItems(undefined), []);
});
