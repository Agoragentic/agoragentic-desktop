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

test("long references cannot crowd out an actual approval requirement in any decision field", async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-links-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const { plan } = createPremortem({ dataDir });
  const fixture = require("./fixtures/local-premortem.json");
  const reference = "https://example.invalid/" + "x".repeat(720) + "/receipt/paid";
  const extra = " Require paid wallet approval before booking.";
  const first = await plan(fixture);
  for (const field of ["plan", "audience", "success"]) {
    const expected = await plan({ ...fixture, [field]: fixture[field] + extra });
    assert.notDeepEqual(expected.lenses, first.lenses);
    for (const value of [reference + " " + fixture[field] + extra, fixture[field] + " " + reference + extra, fixture[field] + extra + " " + reference]) {
      const observed = await plan({ ...fixture, [field]: value });
      assert.deepEqual(observed.lenses, expected.lenses, field);
      assert.ok(observed.frame.length <= 400 && observed.frame.includes(fixture.plan));
    }
  }
});

test("oversized fields ask for shorter text before any scoring", async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-size-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  let loads = 0;
  const { plan } = createPremortem({ dataDir, load: () => { loads++; throw Error("unexpected load"); } });
  for (const field of ["plan", "audience", "success"]) {
    const value = "x".repeat(8193);
    await assert.rejects(plan({ plan: "Run a workshop", [field]: value }), new RegExp(field + ".*8192", "i"));
  }
  assert.equal(loads, 0);
});

test("plan-only mode ignores existing files and isolates simultaneous reviews, even on failure", async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-isolated-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fixture = require("./fixtures/local-premortem.json");
  const shared = path.join(dataDir, "premortem-empty");
  const { plan } = createPremortem({ dataDir });
  const before = await plan(fixture);
  const marker = "Require paid wallet approval and prove agent installation with a receipt.";
  fs.writeFileSync(path.join(shared, "README.md"), marker, { flag: "wx" });
  const after = await plan(fixture);
  assert.deepEqual(after.lenses, before.lenses);
  const roots = [];
  const failing = createPremortem({ dataDir, load: async () => ({
    async runPremortemSession({ repo }) {
      roots.push(repo);
      assert.deepEqual(fs.readdirSync(repo), []);
      await new Promise(resolve => setImmediate(resolve));
      throw Error("synthetic failure");
    },
  }) });
  await Promise.all([1, 2].map(() => assert.rejects(failing.plan(fixture), /synthetic failure/)));
  assert.equal(new Set(roots).size, 2);
  for (const dir of roots) assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(fs.readdirSync(shared), ["README.md"]);
  assert.equal(fs.readFileSync(path.join(shared, "README.md"), "utf8"), marker);
});
