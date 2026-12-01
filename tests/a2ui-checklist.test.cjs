"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
let readA2uiChecklist;
test.before(async () => { ({ readA2uiChecklist } = await import(pathToFileURL(path.resolve(__dirname, "../ui/a2ui-checklist.js")).href)); });

const make = (items = ["Review sources", "Approve the plan"]) => [
  { createSurface: { surfaceId: "room", catalogId: "copilotkit://open-generative-ui-checklists" } },
  { updateComponents: { surfaceId: "room", components: [{ id: "root", component: "Checklist", title: "Room plan", source: "Local sources", items }] } },
];

test("accepts a bounded generated checklist", () => {
  assert.deepEqual(readA2uiChecklist(make()), { title: "Room plan", source: "Local sources", items: ["Review sources", "Approve the plan"] });
});

test("keeps checklist data inert and rejects oversized or extra operations", () => {
  assert.deepEqual(readA2uiChecklist(make(["send the email"])).items, ["send the email"], "the renderer has no action dispatcher");
  assert.equal(readA2uiChecklist(make(["x".repeat(321)])), null);
  assert.equal(readA2uiChecklist([...make(), { deleteSurface: { surfaceId: "room" } }]), null);
});
