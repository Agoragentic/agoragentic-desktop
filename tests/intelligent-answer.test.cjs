"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
let readNumberedChecklist;
test.before(async () => ({ readNumberedChecklist } = await import(pathToFileURL(path.resolve(__dirname, "../ui/intelligent-answer.js")).href)));

test("groups numbered checklist rows with nested verification details", () => {
  const result = readNumberedChecklist([
    "1. **Connect sources**", "   - **Verification:** The source appears in the room.", "",
    "2. **Review the plan**", "   - **Verification:** The plan has an owner.", "",
    "3. **Run a dry check**", "   - **Verification:** No external action is pending.", "", "---", "This remains prose.",
  ], 0);
  assert.equal(result.items.length, 3);
  assert.match(result.items[0].text, /Verification/);
  assert.match(result.items[2].text, /No external action/);
  assert.equal(result.end, 9);
});

test("rejects oversized runs without consuming them", () => {
  const lines = Array.from({ length: 41 }, (_, index) => `${index + 1}. Item ${index + 1}`);
  assert.equal(readNumberedChecklist(lines, 0), null);
  assert.equal(readNumberedChecklist(["1. " + "x".repeat(1201)], 0), null);
});
