"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createPremortem } = require("../src/premortem.cjs");

test("a plan gets a six-month failure frame and plain lenses to answer for that plan", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-"));
  const r = await createPremortem({ dataDir }).plan({ plan: "Open a second tea shop in Lisbon by spring", audience: "office workers in central Lisbon", success: "break even within 9 months" });
  assert.equal(r.status, "complete");
  assert.match(r.frame, /6 months from now/);
  assert.ok(r.lenses.length >= 5);
  for (const x of r.lenses) { assert.ok(x.category && x.ask); assert.ok(x.likelihood >= 1 && x.severity >= 1); }
  assert.ok(!JSON.stringify(r.lenses).match(/GitHub|install|repo/i), "no software-launch wording in the lenses");
  assert.match(r.howToAnswer, /for THIS plan/);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "premortem-empty")), [], "it reads and writes nothing in the folder");
});

test("a plan with nothing about who it's for asks for that first; an empty plan is refused", async () => {
  const p = createPremortem({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "pm-")) });
  const r = await p.plan({ plan: "Open a second tea shop in Lisbon by spring" });
  assert.equal(r.status, "needs_context"); assert.match(r.question, /Who is this for/);
  await assert.rejects(p.plan({ plan: "x" }), /plan in a sentence/);
});
