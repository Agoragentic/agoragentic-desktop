"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { generateAnswerSurface } = require("../src/answer-format.cjs");

test("does not initialize a formatter for ordinary prose", async () => {
  let calls = 0;
  assert.equal(await generateAnswerSurface({ request: "Say hello", answer: "Hello", complete: async () => { calls++; } }), null);
  assert.equal(calls, 0);
});

test("requests and validates a constrained checklist surface", async () => {
  let schema;
  const surface = await generateAnswerSurface({
    request: "Give me an onboarding checklist with verification steps.",
    answer: "The room should be checked in three steps.",
    complete: async (messages, signal, suppliedSchema) => {
      assert.ok(signal);
      schema = suppliedSchema;
      return JSON.stringify({ kind: "checklist", title: "Onboarding", source: "Room onboarding guide", items: ["Open the room", "Verify the sources"] });
    },
  });
  assert.equal(surface.origin, "model");
  assert.deepEqual(surface.items, ["Open the room", "Verify the sources"]);
  assert.equal(schema.properties.kind.const, "checklist");
});

test("validates a requested table and rejects a mismatched model kind", async () => {
  const table = await generateAnswerSurface({ request: "Compare these two options in a table", answer: "Option A and Option B", complete: async () => JSON.stringify({kind:"table",title:"Options",source:"User-provided options",columns:["Name","Score"],rows:[["A","4"],["B","3"]]}) });
  assert.equal(table.kind, "table"); assert.deepEqual(table.rows, [["A","4"],["B","3"]]);
  const mismatch = await generateAnswerSurface({ request: "Compare these two options in a table", answer: "Option A", complete: async () => JSON.stringify({kind:"checklist",title:"Wrong",source:"User-provided options",items:["A"]}) });
  assert.equal(mismatch, null);
});

test("does not call the formatter for an already structured matching answer", async () => {
  let calls=0;
  const answer='```agora-checklist\n{"kind":"checklist","title":"Local steps","source":"Room guide","items":["Open","Verify"]}\n```';
  const surface=await generateAnswerSurface({request:"Give me a checklist",answer,complete:async()=>{calls++;}});
  assert.equal(calls,0); assert.equal(surface.origin,"model");
});

test("calculator keeps the supplied assumptions and declines an invented rate", async () => {
  const request = "Create an interactive estimate for four reviews at fifteen minutes each, with ten minutes of setup.";
  const spec = {kind: "calculator", title: "Review time", quantity: 4, unitAmount: 15, fixedAmount: 10, units: "minutes"};
  const run = (prompt, candidate) => generateAnswerSurface({request: prompt, answer: "4 × 15 + 10", complete: async () => JSON.stringify(candidate)});
  const result = await run(request, spec);
  assert.equal(result.quantity * result.unitAmount + result.fixedAmount, 70);
  assert.equal(result.source, "Original answer");
  assert.equal(await run(request, {...spec, unitAmount: 150}), null);
  assert.equal(await run("Estimate the review effort", spec), null);
});

test("consumes an upstream A2UI table without a second inference call", async () => {
  const operations = [{createSurface: {surfaceId: "chat", catalogId: "copilotkit://open-generative-ui-tables"}},
    {updateComponents: {surfaceId: "chat", components: [{id: "root", component: "Table", title: "Timing", source: "Original answer", columns: ["Task"], rows: [["Review"]]}]}}];
  let calls = 0;
  const result = await generateAnswerSurface({request: "Compare in a table", answer: "```a2ui\n" + JSON.stringify(operations) + "\n```",
    complete: async () => { calls++; }});
  assert.deepEqual(result.rows, [["Review"]]);
  assert.equal(calls, 0);
});

test("does not build a surface for outbound drafts", async () => {
  let calls = 0;
  const surface = await generateAnswerSurface({ request: "Draft an email with three action items", answer: "Checklist", complete: async () => { calls++; } });
  assert.equal(surface, null); assert.equal(calls, 0);
});
