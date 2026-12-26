"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { scenario, verifyCompleted, verifyStopped, decision } = require("../scripts/smoke-family-managed.cjs");

const requestId = "desktop-" + "a".repeat(32);
const requestRef = "sha256:" + createHash("sha256").update(JSON.stringify(requestId)).digest("hex");
const mandateHash = "sha256:" + "f".repeat(64);
const ids = ["root", "left", "right", "first", "second"];
const parents = [null, "root", "root", "left", "right"];

function example() {
  const agents = ids.map((id, index) => ({
    id, parent: parents[index], depth: index ? index < 3 ? 1 : 2 : 0,
    result: { report: index ? "1" : "44" }, dailyUnits: index ? 4 : scenario.dailyUnits,
    tools: [...scenario.tools], scopes: Object.keys(scenario.sources),
    state: "completed", verification: "verified", verificationScope: "exact_sum", workerId: null,
  }));
  const receipts = [];
  function emit(actor, target, action, reconciliation_result, extra = {}) {
    receipts.push({ seq: receipts.length + 1, actor, target, action, reconciliation_result, rootId: "root",
      ownerId: "owner", authority_source: mandateHash, external_effect: "none", settlement_effect: "none", ...extra });
  }
  for (const { id, parent } of agents) emit(parent || "owner", id, "deploy", "accepted");
  for (const id of ids) {
    const workerId = "worker-" + id;
    emit(id, id, "reserve_turn", "reserved", { workerId });
    emit(id, id, "turn", "sum_recomputed", { tool: "finish", checks: { workerId } });
  }
  return { rootId: "root", ownerId: "owner", requestRef, mandateHash, workerPlacement: "local",
    model: "extract", estimatedCostMicros: 0, agents, receipts };
}

test("managed acceptance rejects mismatched work, authority, worker receipts and effects", () => {
  verifyCompleted(example(), requestId);
  for (const mutate of [
    d => { d.requestRef = mandateHash; },
    d => { d.agents[0].result.report = "45"; },
    d => { d.agents[1].dailyUnits = 41; },
    d => { d.agents[3].tools.push("extra"); },
    d => { d.agents[2].scopes.push("extra"); },
    d => { d.agents[4].verification = "observed"; },
    d => { d.receipts[1].actor = "owner"; },
    d => { d.receipts[0].authority_source = requestRef; },
    d => { d.receipts.at(-1).checks.workerId = "other"; },
    d => { d.receipts.pop(); },
    d => { d.receipts.at(-1).external_effect = "unexpected"; },
    d => { d.receipts.at(-1).settlement_effect = "unexpected"; },
  ]) {
    const data = example();
    mutate(data);
    assert.throws(() => verifyCompleted(data, requestId), assert.AssertionError, String(mutate));
  }
});

test("managed acceptance requires the whole stopped branch and the owner receipt", () => {
  const data = example();
  for (const agent of data.agents) Object.assign(agent, {
    state: "revoked", deploymentState: "stopped", remaining: 0, nextRunAt: null,
  });
  data.receipts.push({ action: "revoke", target: data.rootId, actor: "owner",
    reconciliation_result: "revoked", affected: ids });
  verifyStopped(data, ids);
  for (const mutate of [
    d => { d.agents.pop(); },
    d => { d.agents[1].workerId = "stale"; },
    d => { d.agents[2].remaining = 1; },
    d => { d.agents[3].deploymentState = "executing"; },
    d => { d.agents[4].nextRunAt = "later"; },
    d => { d.receipts.at(-1).affected.pop(); },
    d => { d.receipts.pop(); },
  ]) {
    const copy = structuredClone(data);
    mutate(copy);
    assert.throws(() => verifyStopped(copy, ids), assert.AssertionError, String(mutate));
  }
});

test("the synthetic decision refuses changed content and unsafe defaults", async () => {
  const mandate = { ...scenario, requestId };
  const dialog = {};
  const desktop = { evaluate: (fn, expected) => fn({ dialog }, expected) };
  const prompt = { title: "Confirm governed family deployment", buttons: ["Deploy family", "Cancel"],
    defaultId: 1, cancelId: 1, detail: JSON.stringify({ mandate, digest: mandateHash }, null, 2) };
  await decision(desktop, mandate, mandateHash);
  assert.deepEqual(await dialog.showMessageBox(null, prompt), { response: 0 });
  for (const changed of [
    { defaultId: 0 }, { cancelId: 0 }, { buttons: ["Cancel", "Deploy family"] },
    { detail: prompt.detail.replace(mandateHash, requestRef) },
    { detail: prompt.detail.replace(requestId, "desktop-" + "b".repeat(32)) },
    { detail: prompt.detail.replace("45", "46") },
  ]) {
    await decision(desktop, mandate, mandateHash);
    await assert.rejects(dialog.showMessageBox(null, { ...prompt, ...changed }), /Unexpected family/);
  }
});
