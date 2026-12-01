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
