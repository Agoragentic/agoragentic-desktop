"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { createAgentWorkflows } = require("../src/agent-workflows.cjs");
const { createAutopilot } = require("../src/autopilot.cjs");
const { createLab } = require("../src/lab.cjs");
const { openStore } = require("../src/store.cjs");

const original = { id: "prior", instruction: "Original guidance" };
const proposal = "Answer using the exact status or citation from the evidence.";

async function exercise(t, answers, scheduled = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-lab-"));
  let store = openStore(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateState(s => { s.lab = { active: original, history: [], runs: [] }; });
  const lab = createLab({
    ...store,
    getRunner: async () => ({
      model: "fixture",
      complete: async () => { assert.ok(answers.length); return answers.shift(); },
    }),
  });
  const workflows = createAgentWorkflows({ ...store, lab });
  let fire;
  const autopilot = createAutopilot({
    ...store, steps: workflows,
    clock: { setTimeout(fn) { fire = fn; return 1; }, clearTimeout() { fire = null; } },
  });
  await autopilot("configure", { running: scheduled, steps: ["Evaluate guidance"] });
  if (scheduled) {
    fire();
    for (let i = 0; i < 200; i++) {
      if ((await autopilot("snapshot")).receipts[0]?.status === "completed") break;
      await sleep(10);
    }
  } else {
    await autopilot("runNow");
  }
  const { receipts: [receipt] } = await autopilot.close();
  assert.equal(receipt.status, "completed", receipt.error);
  assert.equal(receipt.scheduled, scheduled);
  const result = receipt.steps[0].result;
  assert.equal(result.adopted, false);
  assert.equal(answers.length, 0);
  // A retry on the same receipt must neither launch inference nor adopt.
  const retry = await workflows["Evaluate guidance"]({
    receiptKey: receipt.receiptKey, goal: receipt.goal, signal: new AbortController().signal,
  });
  assert.deepEqual(retry, result);
  store.close();
  store = openStore(dir);
  const reopened = createLab({ ...store });
  const saved = await reopened.rpc("snapshot");
  assert.deepEqual(saved.active, original);
  assert.deepEqual(saved.history, []);
  assert.equal(saved.runs.length, 1);
  assert.equal(result.reviewRequired, saved.runs[0].canAdopt);
  return { result, reopened };
}

test("Autopilot rejects unblocked and S80, including on retry and restart", async t => {
  const { result, reopened } = await exercise(t, ["open", "S7", proposal, "unblocked", "S80"]);
  assert.equal(result.status, "no-improvement");
  assert.equal(result.reviewRequired, false);
  await assert.rejects(reopened.rpc("adopt", { id: result.runId }));
});

test("Autopilot cannot promote an earlier partial gain when a later trial stalls", async t => {
  const { result } = await exercise(t, ["open", "S7", proposal, "blocked", "S7", "Revise", "open", "S7"]);
  assert.equal(result.status, "no-improvement");
  assert.equal(result.reviewRequired, false);
});

for (const scheduled of [false, true]) {
  test((scheduled ? "Scheduled" : "Run now") + " success requires explicit review and permits rollback", async t => {
    const { result, reopened } = await exercise(t, [
      "open", "S7", proposal, "blocked", "S8",
      "wrong", "T40", "pending", "T4", "unknown", "unknown",
    ], scheduled);
    assert.equal(result.status, "passed");
    assert.equal(result.reviewRequired, true);
    const args = { id: result.runId };
    const active = await reopened.rpc("adopt", args);
    assert.equal(active.instruction, proposal);
    await assert.rejects(reopened.rpc("adopt", args));
    assert.deepEqual(await reopened.rpc("rollback"), original);
    await assert.rejects(reopened.rpc("adopt", args));
  });
}

test("Autopilot keeps the current rule on a protected factual failure", async t => {
  const { result, reopened } = await exercise(t, [
    "open", "S7", proposal, "blocked", "S8",
    "wrong", "T40", "pending", "T4", "unknown", "Pat",
  ]);
  assert.equal(result.status, "validation-failed");
  assert.equal(result.reviewRequired, false);
  await assert.rejects(reopened.rpc("adopt", { id: result.runId }));
});
