const test = require("node:test"),
  assert = require("node:assert/strict");
const { createRoutines } = require("../src/routines.cjs");
test("schedule persists, catches up once and disabling stops new reports", () => {
  let s = {
      workspace: { tasks: [{ id: "x", title: "Release", status: "blocked" }] },
    },
    now = 1;
  const api = createRoutines({
    getState: () => structuredClone(s),
    updateState: (f) => f(s),
    clock: () => now,
  });
  assert.equal(api.rpc("snapshot").reports.length, 0);
  api.rpc("schedule", { cadence: "daily" });
  now += 86400000 * 3;
  api.tick();
  api.tick();
  const r = api.rpc("snapshot");
  assert.equal(r.reports.length, 1);
  assert.equal(r.reports[0].blocked, 1);
  assert.equal(r.reports[0].items[0].id, "x");
  api.rpc("schedule", { cadence: "manual" });
  now += 86400000;
  api.tick();
  assert.equal(api.rpc("snapshot").reports.length, 1);
});
