"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createKnowledge } = require("../src/knowledge.cjs");
function harness(initial = {}) {
  let state = { conversations: [], ...initial };
  return {
    api: createKnowledge({
      getState: () => structuredClone(state),
      updateState: (fn) => {
        const next = structuredClone(state);
        fn(next);
        state = next;
      },
    }),
  };
}
test("typed notes preserve legacy notes and support filters, edits and attach", () => {
  const h = harness({
    notes: [
      {
        id: "old",
        title: "Legacy",
        body: "old body",
        source: "manual",
        updated: "2020-01-01",
      },
    ],
  });
  const n = h.api("remember", {
    title: "Person card",
    body: "Ada owns release",
    source: "README.md",
    type: "person",
  });
  assert.equal(n.type, "person");
  assert.equal(h.api("search", { query: "Ada", type: "person" }).total, 1);
  assert.equal(h.api("attach", { id: n.id }).excerpt, "Ada owns release");
  h.api("update", { id: n.id, body: "Ada owns launch" });
  assert.match(h.api("search", { query: "launch" }).items[0].excerpt, /launch/);
  assert.equal(h.api("search", { query: "Legacy" }).total, 1);
});
test("brief exposes open tasks and handoff citations", () => {
  const h = harness({
    workspace: {
      tasks: [{ id: "t", title: "Ship", description: "next", status: "open" }],
      handoffs: [
        {
          id: "h",
          title: "Release",
          objective: "verify",
          nextSteps: ["test"],
          acceptance: ["receipt"],
        },
      ],
    },
  });
  const b = h.api("brief");
  assert.equal(b.citations.length, 2);
  assert.equal(b.tasks[0].title, "Ship");
});
test("rejects unsupported note types and bounds attachment", () => {
  const h = harness();
  assert.throws(
    () => h.api("remember", { title: "x", body: "y", type: "instruction" }),
    /supported/,
  );
  const n = h.api("remember", { title: "x", body: "z" });
  assert.ok(h.api("attach", { id: n.id }).excerpt.length <= 4000);
});
test("returns unique refs and attaches the selected message, task and document", () => {
  const h = harness({
    conversations: [
      {
        id: "c",
        title: "Chat",
        updated: "2024",
        messages: [
          { role: "user", content: "first" },
          { role: "assistant", content: "second" },
        ],
      },
    ],
    workspace: {
      tasks: [{ id: "t", title: "Task", description: "do it", status: "open" }],
      handoffs: [],
    },
    connections: {
      records: [
        {
          id: "r",
          title: "Imported",
          observedAt: "2024",
          provenance: { path: "README.md" },
          data: { files: [{ path: "a.md", excerpt: "doc text" }] },
        },
      ],
    },
  });
  const items = h.api("search", { query: "" }).items;
  assert.equal(
    h.api("attach", { ref: "conversation:c:1" }).excerpt,
    "assistant: second",
  );
  assert.equal(
    h.api("attach", { ref: "task:t" }).excerpt.includes("do it"),
    true,
  );
  assert.equal(h.api("attach", { ref: "document:r:0" }).excerpt, "doc text");
  assert.ok(
    items.some((x) => x.ref === "conversation:c:0") &&
      items.some((x) => x.ref === "conversation:c:1"),
  );
});
test("rejects oversized or invalid updates", () => {
  const h = harness();
  const n = h.api("remember", { title: "x", body: "z" });
  assert.throws(() => h.api("update", { id: n.id, type: "bad" }), /supported/);
  assert.throws(
    () => h.api("update", { id: n.id, body: "x".repeat(4001) }),
    /4,000/,
  );
});
