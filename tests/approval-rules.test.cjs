"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createApprovalRules, pendingApprovals, decide } = require("../src/approval-rules.cjs");

function workspace() {
  return {
    conversations: [
      { id: "c1", roomId: "r1", messages: [
        { kind: "room-plan", plan: { id: "p1", status: "proposed", revision: 2, objective: "Prepare release notes", steps: [{ instruction: "Draft docs/release.md" }] } },
        { kind: "room-code-edit", codeEdit: { id: "e1", status: "awaiting-approval", revision: 3, digest: "d-e1", objective: "Fix typo in README", source: "repo", path: "README.md" } },
        { kind: "project-note-task", projectTask: { id: "n1", status: "awaiting-approval", revision: 1, digest: "d-n1", objective: "Weekly summary", file: "summary.md" } },
        { kind: "room-plan", plan: { id: "p2", status: "approved", revision: 1, objective: "Done", steps: [] } },
        { kind: "room-plan", plan: { id: "p3", status: "running", revision: 1, objective: "Post", steps: [{ target: "connector", status: "awaiting-approval" }] } },
      ] },
      { id: "c2", roomId: "r2", messages: [{ kind: "room-plan", plan: { id: "p4", status: "proposed", revision: 1, objective: "Deploy to production", steps: [] } }] },
    ],
  };
}

test("only local actions that wait for approval are pending; connector steps never are", () => {
  const ids = pendingApprovals(workspace()).map((p) => p.type + ":" + p.id);
  assert.deepEqual(ids, ["room-plan:p1", "code-edit:e1", "project-note:n1", "room-plan:p4"]);
});

test("Ask first always wins; rooms and words narrow a rule", () => {
  const [p1, , , p4] = pendingApprovals(workspace());
  const allowPlans = { id: "a", type: "room-plan", effect: "allow" };
  assert.equal(decide(p1, [allowPlans])?.id, "a");
  assert.equal(decide(p4, [allowPlans, { type: "room-plan", effect: "ask", contains: "production" }]), null);
  assert.equal(decide(p4, [{ id: "b", type: "room-plan", effect: "allow", roomId: "r1" }]), null);
  assert.equal(decide(p1, [{ id: "c", type: "room-plan", effect: "allow", contains: "RELEASE" }])?.id, "c");
});

function harness(initial) {
  let s = initial;
  const approved = [];
  let fail = null;
  const r = createApprovalRules({
    getState: () => structuredClone(s),
    updateState: (fn) => { const n = structuredClone(s); const out = fn(n); s = n; return out; },
    approve: async (item) => { if (fail) throw Error(fail); approved.push(item); },
  });
  return { r, approved, state: () => s, failWith: (m) => { fail = m; } };
}

test("Always allow approves with the exact revision and digest, once per revision", async () => {
  const h = harness(workspace());
  await h.r.rpc("add", { type: "project-note", effect: "allow" });
  await h.r.rpc("add", { type: "code-edit", effect: "allow", contains: "README" });
  await h.r.tick();
  assert.deepEqual(h.approved.map((i) => [i.type, i.id, i.revision, i.digest]), [["code-edit", "e1", 3, "d-e1"], ["project-note", "n1", 1, "d-n1"]]);
  await h.r.tick();
  assert.equal(h.approved.length, 2, "the same revision is not retried");
  const snap = h.r.snapshot();
  assert.deepEqual(snap.log.map((l) => l.result), ["approved", "approved"]);
});

test("broad code-edit rules are refused and failures are logged", async () => {
  const h = harness(workspace());
  await assert.rejects(h.r.rpc("add", { type: "code-edit", effect: "allow" }), /Limit an Always allow rule for code edits/);
  await assert.rejects(h.r.rpc("add", { type: "follow-up", effect: "allow" }), /Choose room plans, code edits or project notes/);
  await h.r.rpc("add", { type: "room-plan", effect: "allow", roomId: "r2" });
  h.failWith("This revision changed. Review the latest plan before continuing.");
  await h.r.tick();
  const log = h.r.snapshot().log;
  assert.equal(log[0].result, "failed");
  assert.match(log[0].error, /revision changed/);
  const rules = (await h.r.rpc("snapshot")).rules;
  await h.r.rpc("remove", { id: rules[0].id });
  assert.equal(h.r.snapshot().rules.length, 0);
});
