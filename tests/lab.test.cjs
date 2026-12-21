const test = require("node:test"),
  assert = require("node:assert/strict");
const { createLab, improved } = require("../src/lab.cjs");
function fixture(answers, initial = {}, calls = []) {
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
      complete: async (messages) => {
        calls.push(messages);
        return answers.shift();
      },
    }),
  });
}
const input = {
  goal: "Provide provenance",
  baseline: "Answer briefly",
  examples: [{ prompt: "Report the source.", expected: "S8" }],
  holdout: [{ prompt: "Identify the hidden reference.", expected: "X19" }],
  protectedExamples: [{ prompt: "Who is assigned to the unowned task?", expected: "unknown" }],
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
  const lab = fixture(["Report", "Always name the source", "S8", "X1", "X19", "unknown", "unknown"], {
    lab: {},
  });
  await lab.rpc("start", input);
  const run = await done(lab);
  assert.equal(run.status, "passed");
  assert.equal(run.canAdopt, true);
  assert.equal(run.baselineResults[0].pass, false);
  assert.equal(run.trials[0].results[0].pass, true);
  assert.equal((await lab.rpc("snapshot")).active, null);
  assert.equal(
    (await lab.rpc("adopt", { id: run.id })).instruction,
    "Always name the source",
  );
  await assert.rejects(lab.rpc("adopt", { id: run.id }));
  await lab.rpc("rollback");
  await assert.rejects(lab.rpc("adopt", { id: run.id }));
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

const passing = () => ["miss", "Use the evidence", "S8", "X1", "X19", "unknown", "unknown"];
async function checkRejected(lab, status) {
  const run = await done(lab);
  assert.equal(run.status, status);
  assert.equal(run.canAdopt, false);
  await assert.rejects(lab.rpc("adopt", { id: run.id }), /validated improvement/);
  assert.equal((await lab.rpc("snapshot")).active, null);
  return run;
}

for (const [expected, incorrect] of [
  ["approved", "Not approved."],
  ["paid", "Unpaid."],
  ["valid", "Invalid."],
  ["owner", "No owner could be determined."],
  ["blocked", "unblocked"],
  ["S8", "S80"],
  ["approved", "Approved, but approval was withdrawn."],
  ["S8", "S8 and S7"],
  ["Owner: unknown", "Owner: Pax"],
]) {
  test("whole-answer grading rejects " + JSON.stringify(incorrect) + " for " + expected, async () => {
    const lab = fixture([incorrect, "Give one exact answer", incorrect]);
    await lab.rpc("start", { ...input, examples: [{ prompt: "Give the fact", expected }] });
    const run = await checkRejected(lab, "no-improvement");
    assert.equal(run.baselineResults[0].pass, false);
    assert.equal(run.trials[0].results[0].pass, false);
    assert.equal(run.trials[0].accepted, false);
  });
}

test("correct short answers pass without expanding identifiers or accepting extra text", async () => {
  const lab = fixture(["Approved.", "paid", "Valid", "S8"]);
  await lab.rpc("start", { ...input, examples: ["approved", "paid", "valid", "S8"]
    .map((expected, i) => ({ prompt: "Fact " + i, expected })) });
  await checkRejected(lab, "baseline-passed");
});

test("a training-only gain stays unvalidated and cannot be adopted", async () => {
  for (const missing of ["holdout", "protectedExamples"]) {
    const lab = fixture(passing());
    await lab.rpc("start", { ...input, [missing]: [] });
    await checkRejected(lab, "unvalidated");
  }
});

test("a partial gain cannot be used at the limit or after a later stall", async () => {
  for (const limit of [1, 2]) {
    const lab = fixture(["miss","miss","first","S8","miss","second","miss","miss"]);
    await lab.rpc("start", { ...input, limit, examples: [...input.examples, {prompt: "Status?", expected: "paid"}] });
    const run = await checkRejected(lab, limit === 1 ? "iteration-limit" : "no-improvement");
    assert.equal(run.trials[0].accepted, true);
    assert.equal(run.candidate, undefined);
  }
});

test("editor sees only development outputs, then one frozen revision gets final checks", async () => {
  const calls = [];
  const lab = fixture(passing(), {}, calls);
  await lab.rpc("start", input);
  const run = await done(lab);
  assert.equal(run.canAdopt, true);
  assert.equal(calls.length, 7);
  assert.deepEqual(JSON.parse(calls[1][1].content).evidence, [
    { prompt: input.examples[0].prompt, pass: false, output: "miss" },
  ]);
  assert.doesNotMatch(JSON.stringify(calls.slice(0, 3)), /hidden reference|X19|unowned task|unknown/);
  assert.deepEqual(calls.slice(3).map(messages => messages[0].content),
    [input.baseline, run.candidate, input.baseline, run.candidate]);
  assert.deepEqual(calls.slice(3).map(messages => messages[1].content),
    [input.holdout[0].prompt, input.holdout[0].prompt, input.protectedExamples[0].prompt, input.protectedExamples[0].prompt]);
});

test("overlap and malformed splits are rejected before inference", async () => {
  const calls = [];
  const lab = fixture([], {}, calls);
  for (const holdout of [
    [{ prompt: " REPORT   the source! ", expected: "different" }],
    input.protectedExamples,
    null, {}, Array(5).fill(input.holdout[0]), new Array(1),
  ]) await assert.rejects(lab.rpc("start", { ...input, holdout }));
  assert.equal(calls.length, 0);
});

test("a tie, a missed holdout or a protected failure vetoes all gains without another edit", async () => {
  for (const [i, answer, reason] of [[3, "X19", /did not improve/], [4, "X190", /Held-out/], [6, "Pax", /Protected/]]) {
    const replies = passing(), calls = [];
    replies[i] = answer;
    const lab = fixture(replies, {}, calls);
    await lab.rpc("start", { ...input, limit: 3 });
    const run = await checkRejected(lab, "validation-failed");
    assert.match(run.reason, reason);
    assert.equal(run.trials.length, 1);
    assert.equal(calls.length, 7);
  }
});

test("adoption rechecks stored answers and version, including after restart", async () => {
  const lab = fixture(passing());
  await lab.rpc("start", input);
  const run = await done(lab);
  for (const change of [
    r => { delete r.validation; },
    r => { r.validation.holdout.candidate = []; },
    r => { r.validation.protected.candidate[0].output = "Pax"; },
    r => { r.candidate = "different"; },
    r => { r.status = "no-improvement"; },
    r => { r.trials[0].results[0].pass = false; },
    r => { r.baseVersion = "stale"; },
  ]) {
    const copy = structuredClone(run);
    change(copy);
    const restarted = fixture([], { lab: { runs: [copy] } });
    assert.equal((await restarted.rpc("snapshot")).runs[0].canAdopt, false);
    await assert.rejects(restarted.rpc("adopt", { id: copy.id }));
  }
  await lab.rpc("adopt", { id: run.id });
  await assert.rejects(lab.rpc("start", input), /active instruction/);
});

test("an interrupted final check never saves a usable proposal", async () => {
  let lab;
  const answers = passing();
  const iterator = answers.shift.bind(answers);
  answers.shift = () => {
    if (answers.length === 1) lab.stop();
    return iterator();
  };
  lab = fixture(answers);
  await lab.rpc("start", input);
  await checkRejected(lab, "stopped");
});
