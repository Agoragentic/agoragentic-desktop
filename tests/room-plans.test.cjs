"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRoomPlans } = require("../src/room-plans.cjs");

function harness({
  planner,
  peer = true,
  remote = "complete",
  ackFailureOnce = false,
  now = 1_700_000_000_000,
} = {}) {
  let clock = now;
  let state = {
    workspace: {
      agents: [
        { id: "research", name: "Researcher", goal: "gather evidence" },
        { id: "builder", name: "Builder", goal: "implement changes" },
      ],
    },
    roomLibrary: { rooms: [{ id: "room-1", memberAgentIds: ["research", "builder"] }] },
    conversations: [{ id: "chat-1", roomId: "room-1", messages: [] }],
  };
  const link = peer ? { id: "link-1", peerId: "prime-1", name: "Blackbox Prime" } : null;
  const calls = [];
  const remoteCalls = [];
  const remoteJobs = new Map();
  let ackFailures = ackFailureOnce ? 1 : 0;
  let runnerCalls = 0;
  let modelCalls = 0;
  const defaultPlan = JSON.stringify({
    steps: [
      { owner: "A1", target: "local", instruction: "Collect the relevant evidence." },
      {
        owner: "A2",
        target: peer ? "blackbox" : "local",
        instruction: "Review the evidence and identify risks.",
      },
    ],
  });
  const runner = async () => {
    runnerCalls += 1;
    return {
      complete: async (messages) => {
        modelCalls += 1;
        calls.push(messages);
        if (planner) return typeof planner === "function" ? planner(modelCalls, messages) : planner;
        const system = messages?.[0]?.content || "";
        return system.includes("coordinate this room")
          ? defaultPlan
          : "Local deliverable from the assigned room agent.";
      },
    };
  };
  const tailnet = {
    stepLink: () => link,
    exchangeStep: async (action, packet) => {
      remoteCalls.push({ action, packet: structuredClone(packet) });
      if (action === "ackStep") {
        if (ackFailures > 0) {
          ackFailures -= 1;
          const error = Error("receipt service temporarily unavailable");
          error.statusCode = 503;
          throw error;
        }
        return { id: packet.id, acknowledged: true };
      }
      if (action === "cancelStep") return { id: packet.id, status: "cancelled" };
      if (remote === "transient" && action === "submitStep" && !remoteJobs.has(packet.id)) {
        remoteJobs.set(packet.id, { attempts: 1 });
        const error = Error("peer is temporarily unavailable");
        error.statusCode = 503;
        throw error;
      }
      if (action === "submitStep" && remote === "queued") {
        remoteJobs.set(packet.id, { attempts: 1 });
        return { id: packet.id, status: "queued" };
      }
      if (action === "stepStatus" && remote === "queued")
        return { id: packet.id, status: "completed", text: "Peer review complete." };
      if (action === "submitStep") {
        remoteJobs.set(packet.id, { attempts: (remoteJobs.get(packet.id)?.attempts || 0) + 1 });
        return { id: packet.id, status: "completed", text: "Peer review complete." };
      }
      return { id: packet.id, status: "completed", text: "Peer review complete." };
    },
  };
  const store = {
    getState: () => structuredClone(state),
    updateState: (fn) => {
      const next = structuredClone(state);
      const result = fn(next);
      state = next;
      return result;
    },
  };
  const plans = createRoomPlans({
    ...store,
    runner,
    tailnet,
    now: () => clock,
    pollMs: 999999,
    notify: () => {},
  });
  return {
    plans,
    calls,
    remoteCalls,
    state: () => state,
    setNow: (value) => {
      clock = value;
    },
    advance: (milliseconds) => {
      clock += milliseconds;
    },
    runnerCalls: () => runnerCalls,
    modelCalls: () => modelCalls,
    room: () => state.conversations[0].messages.find((message) => message.kind === "room-plan")?.plan,
  };
}

function latest(harness) {
  const plan = harness.room();
  assert.ok(plan, "expected a room plan message");
  return plan;
}

test("proposes an OpenIntelligentUI-ready plan and approval gates execution", async () => {
  const h = harness();
  const plan = await h.plans.rpc("propose", {
    conversationId: "chat-1",
    objective: "Prepare a release review",
  });
  assert.equal(plan.status, "proposed");
  assert.equal(plan.revision, 1);
  assert.deepEqual(
    plan.steps.map((step) => [step.agentName, step.target]),
    [
      ["Researcher", "local"],
      ["Builder", "blackbox"],
    ],
  );
  assert.equal(h.remoteCalls.length, 0, "planning must not contact Blackbox");
  await h.plans.pump();
  assert.equal(latest(h).status, "proposed");
  await h.plans.rpc("approve", { conversationId: "chat-1", id: plan.id, revision: 1 });
  assert.equal(latest(h).status, "approved");
  assert.equal(h.remoteCalls.length, 0, "approval alone does not synchronously execute a step");
  h.plans.close();
});

test("edits exact instructions, rejects stale revisions, then runs local and peer steps with a receipt", async () => {
  const h = harness();
  const original = await h.plans.rpc("propose", { conversationId: "chat-1", objective: "Ship the review" });
  const edited = await h.plans.rpc("edit", {
    conversationId: "chat-1",
    id: original.id,
    revision: 1,
    objective: "Ship the edited review",
    steps: original.steps.map((step, index) => ({
      id: step.id,
      agentId: step.agentId,
      target: step.target,
      instruction: index === 1 ? "Review this exact local evidence for release blockers." : step.instruction,
    })),
  });
  assert.equal(edited.revision, 2);
  assert.equal(edited.steps[1].instruction, "Review this exact local evidence for release blockers.");
  assert.throws(
    () => h.plans.rpc("approve", { conversationId: "chat-1", id: original.id, revision: 1 }),
    /revision changed/,
  );
  await h.plans.rpc("approve", { conversationId: "chat-1", id: original.id, revision: 2 });
  await h.plans.pump();
  assert.equal(latest(h).steps[0].status, "completed");
  assert.equal(latest(h).steps[0].result, "Local deliverable from the assigned room agent.");
  await h.plans.pump();
  assert.equal(latest(h).steps[1].status, "completed");
  assert.equal(latest(h).steps[1].result, "Peer review complete.");
  assert.ok(h.remoteCalls.some((call) => call.action === "submitStep"));
  await h.plans.pump();
  assert.ok(
    latest(h).steps[1].receiptSyncedAt,
    "the peer receipt must be acknowledged after the result is persisted",
  );
  assert.equal(latest(h).status, "completed");
  assert.equal(latest(h).approvedRevision, 2);
  h.plans.close();
});

test("asks the planner for a correction after invalid assignments without accepting model-supplied identity fields", async () => {
  const responses = [
    JSON.stringify({
      id: "attacker-plan",
      revision: 999,
      steps: [{ owner: "not-a-member", target: "local", instruction: "x" }],
    }),
    JSON.stringify({
      id: "attacker-plan",
      steps: [{ owner: "A1", target: "local", instruction: "Use the approved roster." }],
    }),
  ];
  const h = harness({ planner: () => responses.shift() });
  const plan = await h.plans.rpc("propose", { conversationId: "chat-1", objective: "Validate planning" });
  assert.equal(h.modelCalls(), 2);
  assert.match(plan.id, /^plan_/);
  assert.equal(plan.revision, 1);
  assert.equal(plan.steps[0].agentId, "research");
  assert.equal(plan.steps[0].instruction, "Use the approved roster.");
  h.plans.close();
});

test("a proposed peer worker cannot own its step and the planner can correct that assignment", async () => {
  const invalid = JSON.stringify({
    steps: [{ owner: "Blackbox Prime", target: "blackbox", instruction: "Review the example." }],
  });
  const h = harness({
    planner: (attempt, messages) => {
      if (attempt === 1) return invalid;
      assert.equal(messages.at(-2).content, invalid);
      assert.equal(messages.at(-2).role, "assistant");
      assert.match(messages.at(-1).content, /Blackbox Prime is a destination/);
      return JSON.stringify({
        steps: [{ owner: "A2", target: "blackbox", instruction: "Review the example." }],
      });
    },
  });
  try {
    const p = await h.plans.rpc("propose", { conversationId: "chat-1", objective: "Ask for a peer review." });
    assert.equal(h.modelCalls(), 2);
    assert.equal(p.steps[0].agentId, "builder");
    assert.equal(p.steps[0].target, "blackbox");
    assert.equal(p.status, "proposed");
    assert.equal(h.remoteCalls.length, 0);
  } finally {
    h.plans.close();
  }
});

test("rejects approval when a selected owner leaves the room or the paired peer changes", async () => {
  const owner = harness();
  const ownerPlan = await owner.plans.rpc("propose", { conversationId: "chat-1", objective: "Owner guard" });
  owner.state().roomLibrary.rooms[0].memberAgentIds = ["research"];
  assert.throws(
    () => owner.plans.rpc("approve", { conversationId: "chat-1", id: ownerPlan.id, revision: 1 }),
    /owner is no longer/,
  );
  owner.plans.close();

  const peer = harness();
  const peerPlan = await peer.plans.rpc("propose", { conversationId: "chat-1", objective: "Peer guard" });
  peer.state().conversations[0].messages[0].plan.peer = {
    id: "changed-link",
    peerId: "changed-peer",
    name: "Other Prime",
  };
  assert.throws(
    () => peer.plans.rpc("approve", { conversationId: "chat-1", id: peerPlan.id, revision: 1 }),
    /paired worker changed/,
  );
  peer.plans.close();
});

test("declining a proposal leaves an auditable declined receipt and never contacts the peer", async () => {
  const h = harness();
  const plan = await h.plans.rpc("propose", { conversationId: "chat-1", objective: "Decline this" });
  await h.plans.rpc("decline", { conversationId: "chat-1", id: plan.id, revision: 1 });
  assert.equal(latest(h).status, "declined");
  assert.ok(latest(h).receipts.some((receipt) => receipt.stage === "declined"));
  assert.equal(h.remoteCalls.length, 0);
  assert.throws(
    () => h.plans.rpc("approve", { conversationId: "chat-1", id: plan.id, revision: 1 }),
    /already has a decision/,
  );
  h.plans.close();
});

test("stops execution when an approved instruction is mutated after approval", async () => {
  const h = harness();
  const plan = await h.plans.rpc("propose", {
    conversationId: "chat-1",
    objective: "Protect the approved digest",
  });
  await h.plans.rpc("approve", { conversationId: "chat-1", id: plan.id, revision: 1 });
  h.state().conversations[0].messages[0].plan.steps[0].instruction = "Tampered after approval.";
  await h.plans.pump();
  assert.equal(latest(h).status, "failed");
  assert.ok(
    latest(h).receipts.some(
      (receipt) => receipt.stage === "failed" && /Approved plan contents changed/.test(receipt.description),
    ),
  );
  assert.equal(h.remoteCalls.length, 0);
  h.plans.close();
});

test("retries a persisted peer submission idempotently after controller recreation", async () => {
  const h = harness({ remote: "transient" });
  const plan = await h.plans.rpc("propose", { conversationId: "chat-1", objective: "Recover a peer step" });
  await h.plans.rpc("approve", { conversationId: "chat-1", id: plan.id, revision: 1 });
  // Approval schedules the first local step. Let that scheduled turn settle before
  // explicitly advancing to the peer step so the test does not race its timer.
  await new Promise((resolve) => setTimeout(resolve, 10));
  await h.plans.pump();
  const firstSubmission = h.remoteCalls.find((call) => call.action === "submitStep");
  assert.ok(firstSubmission);
  h.plans.close();

  const resumed = createRoomPlans({
    getState: h.state,
    updateState: (fn) => {
      const next = structuredClone(h.state());
      const result = fn(next);
      Object.assign(h.state(), next);
      return result;
    },
    runner: async () => ({ complete: async () => "local" }),
    tailnet: {
      stepLink: () => ({ id: "link-1", peerId: "prime-1", name: "Blackbox Prime" }),
      exchangeStep: async (action, packet) => {
        h.remoteCalls.push({ action, packet });
        assert.equal(action, "submitStep", "a possibly lost submission is retried with its canonical id");
        assert.deepEqual(packet, firstSubmission.packet, "the retry must be byte-for-byte equivalent");
        return { id: packet.id, status: "completed", text: "Recovered peer result." };
      },
    },
    now: () => 1_700_000_010_000,
    pollMs: 999999,
    notify: () => {},
  });
  await resumed.pump();
  const submissions = h.remoteCalls.filter((call) => call.action === "submitStep");
  assert.equal(submissions.length, 2);
  assert.equal(new Set(submissions.map((call) => call.packet.id)).size, 1);
  resumed.close();
});

test("keeps a completed peer result and retries only the receipt acknowledgement after restart", async () => {
  const h = harness({ ackFailureOnce: true });
  const plan = await h.plans.rpc("propose", { conversationId: "chat-1", objective: "Persist the receipt" });
  await h.plans.rpc("approve", { conversationId: "chat-1", id: plan.id, revision: 1 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await h.plans.pump();
  await h.plans.pump();
  const beforeClose = latest(h);
  assert.equal(beforeClose.status, "completed");
  assert.equal(beforeClose.steps[1].status, "completed");
  assert.equal(beforeClose.steps[1].receiptPending, true);
  assert.equal(h.remoteCalls.filter((call) => call.action === "submitStep").length, 1);
  const tempRoot = fs.mkdtempSync(
    path.join("D:/Agoragentic/projects/Agoragentic Desktop/.build-cache/", "room-plan-guards-"),
  );
  const stateFile = path.join(tempRoot, "workspace.json");
  fs.writeFileSync(stateFile, JSON.stringify(h.state()), "utf8");
  h.plans.close();

  let persisted = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const resumed = createRoomPlans({
    getState: () => structuredClone(persisted),
    updateState: (fn) => {
      const next = structuredClone(persisted);
      const result = fn(next);
      persisted = next;
      fs.writeFileSync(stateFile, JSON.stringify(persisted), "utf8");
      return result;
    },
    runner: async () => ({ complete: async () => "unused" }),
    tailnet: {
      stepLink: () => ({ id: "link-1", peerId: "prime-1", name: "Blackbox Prime" }),
      exchangeStep: async (action, packet) => {
        h.remoteCalls.push({ action, packet });
        assert.equal(action, "ackStep");
        return { id: packet.id, acknowledged: true };
      },
    },
    now: () => 1_700_000_010_000,
    pollMs: 999999,
    notify: () => {},
  });
  await resumed.pump();
  assert.equal(h.remoteCalls.filter((call) => call.action === "submitStep").length, 1);
  const resumedPlan = persisted.conversations[0].messages.find(
    (message) => message.kind === "room-plan",
  ).plan;
  assert.ok(resumedPlan.steps[1].receiptSyncedAt);
  assert.equal(resumedPlan.steps[1].receiptPending, undefined);
  resumed.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("stopping a running plan cancels pending work and records a stop receipt", async () => {
  const h = harness({ remote: "queued" });
  const plan = await h.plans.rpc("propose", { conversationId: "chat-1", objective: "Stop safely" });
  await h.plans.rpc("approve", { conversationId: "chat-1", id: plan.id, revision: 1 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await h.plans.pump();
  await h.plans.rpc("stop", { conversationId: "chat-1", id: plan.id, revision: 1 });
  assert.ok(["stopping", "cancelled"].includes(latest(h).status));
  assert.ok(latest(h).steps.some((step) => step.status === "cancelled" || step.status === "queued"));
  assert.ok(
    latest(h).receipts.some((receipt) => receipt.stage === "stopping" || receipt.stage === "cancelled"),
  );
  h.plans.close();
});
