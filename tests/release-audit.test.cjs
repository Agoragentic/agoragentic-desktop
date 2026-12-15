"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createEcosystem } = require("../src/ecosystem.cjs");

const listAll = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

test("release readiness reads the chosen folder, never changes it, and keeps a summary to save", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rel-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo-agent", version: "1.0.0", scripts: { test: "node --test" } }));
  fs.writeFileSync(path.join(dir, "README.md"), "# Demo agent\n");
  const before = listAll(dir);
  let s = {}, saved = null;
  const eco = createEcosystem({ getState: () => structuredClone(s), updateState: (fn) => { const n = structuredClone(s); fn(n); s = n; }, pickFolder: async () => dir, saveMarkdown: async (name, text) => { saved = { name, text }; return "C:/out/" + name; } });
  const a = await eco("runReleaseAudit");
  assert.ok(["ready", "needs_fixes", "blocked"].includes(a.status));
  assert.ok(Array.isArray(a.stages) && a.stages.length > 3);
  assert.ok(a.fixes.length > 0, "a bare folder gets suggested fixes");
  assert.deepEqual(listAll(dir), before, "nothing was written into the folder");
  assert.equal(s.ecosystem.releaseAudits.length, 1);
  const out = await eco("exportReleaseAudit", { auditId: a.id });
  assert.match(out.path, /release-check-/); assert.match(saved.text, /Agoragentic Audit Summary/);
});

test("cancelling the folder picker does nothing", async () => {
  let s = {};
  const eco = createEcosystem({ getState: () => s, updateState: (fn) => fn(s), pickFolder: async () => null });
  assert.deepEqual(await eco("runReleaseAudit"), { cancelled: true });
});

test("a new release check suggests only missing files and keeps the saved report intact", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rel-existing-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = {};
  const eco = createEcosystem({
    getState: () => structuredClone(state), updateState: fn => fn(state), pickFolder: async () => dir,
  });
  const original = await eco("runReleaseAudit");
  const goals = "docs/AGORAGENTIC_GOALS.md";
  assert.ok(original.fixes.some(x => x.target === goals));
  fs.mkdirSync(path.join(dir, "docs"));
  fs.writeFileSync(path.join(dir, goals), "Review the existing goals.");
  const audit = await eco("runReleaseAudit");
  assert.ok(!audit.fixes.some(x => x.target === goals));
  assert.ok(audit.fixes.some(x => x.target === "docs/AGORAGENTIC_WORKFLOWS.md"));
  assert.ok(state.ecosystem.releaseAudits[1].fixes.some(x => x.target === goals));
  assert.equal(fs.readFileSync(path.join(dir, goals), "utf8"), "Review the existing goals.");
});

test("release cards show local scope, warnings and skipped stages without relying on color", async (t) => {
  const { mountEcosystem } = await import("../ui/ecosystem.js");
  const element = () => ({
    dataset: {}, append() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {},
  });
  const root = element();
  const originals = { document: globalThis.document, Option: globalThis.Option };
  t.after(() => {
    for (const [name, old] of Object.entries(originals)) {
      if (old === undefined) delete globalThis[name];
      else globalThis[name] = old;
    }
  });
  globalThis.document = { createElement: element };
  globalThis.Option = class {};
  const releaseAudits = ["pass", "warn", "fail"].map((status, i) => ({
    id: "sample-" + i, folder: "Sample", status: status === "fail" ? "needs_fixes" : "ready",
    observedAt: "2026-01-01T12:00:00Z", risks: [], fixes: [],
    stages: [{ id: "agent-discovery", status }, { id: "declared-tests", status: "skip" }],
  }));
  const view = mountEcosystem(root, {
    agentOs: async () => [],
    ecosystem: async op => op === "snapshot" ? { runs: [], evidence: [], activity: [], releaseAudits }
      : { total: 0, version: "fixture", entries: [] },
    notify: assert.fail,
  });
  await view.refresh();
  assert.match(root.innerHTML, /Local checks passed/);
  assert.match(root.innerHTML, /Review local warnings/);
  assert.match(root.innerHTML, /Needs fixes/);
  for (const word of ["Passed", "Review", "Failed"]) assert.ok(root.innerHTML.includes("Agent discovery · " + word));
  assert.match(root.innerHTML, /Declared tests · Skipped/);
  assert.doesNotMatch(root.innerHTML, /Ready to release/);
});
