"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createProjectContext } = require("../src/project-context.cjs");

test("compiles a project into Desktop's data folder, answers with files, and never serves secrets", async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "ecf-proj-")), data = fs.mkdtempSync(path.join(os.tmpdir(), "ecf-data-"));
  fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "demo", private: true }));
  fs.writeFileSync(path.join(proj, "billing.js"), "// Billing: charges a card and records an invoice.\nfunction chargeCard(amount) { return amount; }\nmodule.exports = { chargeCard };\n");
  fs.writeFileSync(path.join(proj, ".env"), "STRIPE_SECRET=sk_live_not_real_value\n");
  const state = { workspace: { projects: [{ id: "p1", name: "Demo", path: proj }] } };
  const pc = createProjectContext({ getState: () => state, updateState: (f) => f(state), dataDir: data });
  const info = await pc.compile("p1");
  assert.ok(info.sources >= 1); assert.ok(info.blocked >= 1, ".env is blocked by policy");
  assert.ok(!fs.existsSync(path.join(proj, ".ecf-core")), "the project folder isn't changed");
  const a = await pc.ask("demo", "function chargeCard");
  assert.equal(a.results[0].path, "billing.js");
  const all = JSON.stringify(await pc.ask("Demo", "STRIPE_SECRET key"));
  assert.ok(!all.includes("sk_live_not_real_value"), "secrets are never served");
  await assert.rejects(pc.ask("nope", "x"), /Choose one of your projects/);
});
