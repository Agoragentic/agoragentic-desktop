const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const moduleUrl = pathToFileURL(
  path.join(__dirname, "..", "ui", "room-mentions.js"),
).href;

async function helpers() {
  try {
    return await import(moduleUrl);
  } catch (error) {
    if (!/Unexpected token|Cannot use import statement/.test(String(error))) throw error;
    const source = require("node:fs").readFileSync(new URL(moduleUrl), "utf8");
    const dataUrl = "data:text/javascript;charset=utf-8," + encodeURIComponent(source);
    return import(dataUrl);
  }
}

test("tokenAt respects word boundaries and the active caret", async () => {
  const { tokenAt } = await helpers();
  assert.deepEqual(tokenAt("hello @Ann", 10), { query: "ann", start: 6, end: 10 });
  assert.equal(tokenAt("email@Ann", 9), null);
  assert.equal(tokenAt("@Ann @Anna", 10)?.query, "anna");
});

test("prefix filtering does not collapse Ann and Anna", async () => {
  const { filterMentionItems } = await helpers();
  const items = [
    { type: "agent", id: "a", label: "Ann" },
    { type: "agent", id: "b", label: "Anna" },
    { type: "skill", id: "s", label: "Ann · skill" },
  ];
  assert.deepEqual(filterMentionItems(items, "ann").map((item) => item.id), ["a", "b", "s"]);
  assert.deepEqual(filterMentionItems(items, "anna").map((item) => item.id), ["b"]);
});

test("selectedMentionIds keeps exact matches and drops deleted mentions", async () => {
  const { selectedMentionIds } = await helpers();
  const items = [
    { type: "agent", id: "a", label: "Ann" },
    { type: "agent", id: "b", label: "Anna" },
  ];
  assert.deepEqual([...selectedMentionIds(items, "@Ann task").values()].map((item) => item.id), ["a"]);
  assert.deepEqual([...selectedMentionIds(items, "@Anna task").values()].map((item) => item.id), ["b"]);
  assert.equal(selectedMentionIds(items, "@Annabelle task").size, 0);
});

test("normalizeItems scopes room members and enabled room skills", async () => {
  const { normalizeItems } = await helpers();
  const snapshot = {
    rooms: [{ id: "r", memberAgentIds: ["a", "b"] }],
    agents: [
      { id: "a", name: "Ann" },
      { id: "b", name: "Ann" },
      { id: "x", name: "Else" },
    ],
  };
  const skills = [
    { id: "s1", roomId: "r", enabled: true, name: "Review" },
    { id: "s2", roomId: "other", enabled: true, name: "Wrong" },
    { id: "s3", roomId: "r", enabled: false, name: "Paused" },
  ];
  const items = normalizeItems(snapshot, skills, "r");
  assert.deepEqual(items.map((item) => item.id), ["a", "b", "s1"]);
  assert.equal(items[0].displayLabel, "Ann · agent 1");
  assert.equal(items[1].displayLabel, "Ann · agent 2");
});

test("normalizeItems creates unique handles for duplicate mixed types", async () => {
  const { normalizeItems } = await helpers();
  const items = normalizeItems(
    { rooms: [{ id: "r", memberAgentIds: ["a", "b"] }], agents: [
      { id: "a", name: "Ann" },
      { id: "b", name: "Ann" },
    ] },
    [{ id: "s", roomId: "r", enabled: true, name: "Ann" }],
    "r",
  );
  assert.deepEqual(items.map((item) => item.displayLabel), [
    "Ann · agent 1",
    "Ann · agent 2",
    "Ann · skill",
  ]);
  assert.equal(new Set(items.map((item) => item.displayLabel)).size, 3);
});

test("selectedMentionIds prefers longest handles and rejects substrings", async () => {
  const { selectedMentionIds } = await helpers();
  const items = [
    { type: "agent", id: "ann", label: "Ann" },
    { type: "agent", id: "ann-marie", label: "Ann Marie" },
    { type: "agent", id: "ann-skill", label: "Ann · skill" },
  ];
  assert.deepEqual(
    [...selectedMentionIds(items, "@Ann Marie please").values()].map((item) => item.id),
    ["ann-marie"],
  );
  assert.deepEqual(
    [...selectedMentionIds(items, "@Ann · skill please").values()].map((item) => item.id),
    ["ann-skill"],
  );
  assert.equal(selectedMentionIds(items, "@Annabelle please").size, 0);
});

test("normalizeItems preserves unique labels without adding noise", async () => {
  const { normalizeItems } = await helpers();
  const items = normalizeItems(
    { rooms: [{ id: "r", memberAgentIds: ["a"] }], agents: [{ id: "a", name: "Mira" }] },
    [],
    "r",
  );
  assert.equal(items[0].displayLabel, undefined);
});
