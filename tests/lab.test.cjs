const test = require("node:test"),
  assert = require("node:assert/strict");
const { createLab, improved } = require("../src/lab.cjs");
function fixture(answers, initial = {}) {
  let state = structuredClone(initial);
  return createLab({
    getState: () => structuredClone(state),
    updateState: (f) => {
      const next = structuredClone(state);
      const result = f(next);
      state = next;
      return result;
    },
    getRunner: async () => ({
      model: "local-fixture",
      complete: async () => answers.shift(),
    }),
  });
}
const input = {
  goal: "Provide provenance",
  baseline: "Answer briefly",
  examples: [{ prompt: "Report", expected: "Source" }],
  limit: 2,
};
async function done(lab) {
  for (let i = 0; i < 100; i++) {
    const r = (await lab.rpc("snapshot")).runs[0];
    if (r.status !== "running") return r;
    await new Promise((res) => setTimeout(res, 2));
  }
  throw Error("still running");
}
test("leaves improving policy for approval, applies once, supports rollback", async () => {
  const lab = fixture(["Report", "Always name the source", "Source included"], {
    lab: {},
  });
  await lab.rpc("start", input);
  const run = await done(lab);
  assert.equal(run.status, "passed");
  assert.equal(run.baselineResults[0].pass, false);
  assert.equal(run.trials[0].results[0].pass, true);
  assert.equal((await lab.rpc("snapshot")).active, null);
  assert.equal(
    (await lab.rpc("adopt", { id: run.id })).instruction,
    "Always name the source",
  );
  await assert.rejects(lab.rpc("adopt", { id: run.id }));
  await lab.rpc("rollback");
  assert.equal((await lab.rpc("snapshot")).active, null);
});
test("new failures block adoption even with a higher aggregate pass count", async () => {
  assert.equal(
    improved(
      [{ pass: true }, { pass: false }, { pass: false }],
      [{ pass: false }, { pass: true }, { pass: true }],
    ),
    false,
  );
  const lab = fixture(["miss", "alternative", "still missing"]);
  await lab.rpc("start", input);
  const run = await done(lab);
  assert.equal(run.status, "no-improvement");
  await assert.rejects(lab.rpc("adopt", { id: run.id }));
});
test("reopens interrupted evaluation and rejects unbounded iteration counts", async () => {
  const lab = fixture([], { lab: { runs: [{ id: "x", status: "running" }] } });
  assert.equal((await lab.rpc("snapshot")).runs[0].status, "interrupted");
  await assert.rejects(lab.rpc("start", { ...input, limit: 99 }), /three/);
});
