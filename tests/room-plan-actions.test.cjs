"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlanActions, listPlanSources } = require("../src/room-plan-actions.cjs");
const { createRoomPlans } = require("../src/room-plans.cjs");

function fixture({ beforeReserve = async () => {} } = {}) {
  const state = {
    conversations: [
      {
        id: "github-chat",
        title: "Repository",
        githubRepo: {
          selectionId: "repo-selection",
          account: { id: 8, login: "fixture-user" },
          repo: {
            id: 77,
            fullName: "fixture-org/fixture-repo",
            url: "https://github.com/fixture-org/fixture-repo",
          },
        },
        workSources: {
          selectionId: "repo-selection",
          revision: 1,
          selected: [
            {
              provider: "gmail",
              accountKey: "gmail-account",
              id: "thread-1",
              title: "Design review",
              url: "https://mail.google.com/thread-1",
            },
            {
              provider: "notion",
              accountKey: "notion-account",
              id: "page-1",
              title: "Launch plan",
              url: "https://www.notion.so/page-1",
            },
          ],
        },
      },
    ],
  };
  const sources = listPlanSources(state);
  const byProvider = (provider) => sources.find((source) => source.provider === provider);
  const plan = {
    id: "plan-1",
    conversationId: "room-chat",
    roomId: "room-1",
    revision: 1,
    approvedRevision: 1,
    approvedDigest: "approved",
    status: "running",
    sources,
    steps: [
      {
        id: "step-1",
        target: "connector",
        status: "awaiting-approval",
        instruction: "Send the reviewed update.",
        action: { sourceKey: byProvider("github").key, body: "Old body", number: 7 },
      },
    ],
  };
  const calls = [];
  const context = { state };
  const read = () => ({ plan, context });
  const write = (_conversationId, _id, mutate) => {
    mutate(plan, context);
    return plan;
  };
  const notes = [];
  const actions = createPlanActions({
    read,
    write,
    validApproval: () => {},
    providers: {
      async prepare(operation) {
        calls.push(["prepare", operation]);
        return {
          provider: operation.provider,
          action:
            operation.provider === "github" ? "comment" : operation.provider === "gmail" ? "reply" : "append",
          targetLabel: operation.source?.title || operation.githubRepo?.repo?.fullName || "target",
          body: operation.body,
        };
      },
      async dispatch(operation, reserve) {
        calls.push(["dispatch", operation]);
        await beforeReserve();
        reserve();
        calls.push(["wire", operation]);
        return { remoteId: "remote-1", url: "https://provider.test/receipt/remote-1" };
      },
    },
    finishStep: (current, step, result) => {
      step.status = "completed";
      step.result = result;
    },
    fail: (_current, step, reason) => {
      step.status = "failed";
      step.error = reason;
    },
    note: (_current, stage) => notes.push(stage),
    now: () => 1700000000000,
    closed: () => false,
    wake: () => {},
  });
  return { state, plan, sources, byProvider, actions, calls, notes };
}

function input(h, action, extra = {}) {
  return {
    conversationId: h.plan.conversationId,
    id: h.plan.id,
    stepId: "step-1",
    revision: 1,
    ...extra,
    action,
  };
}

test("previews each provider action without dispatch and preserves the exact edited body", async () => {
  for (const provider of ["github", "gmail", "notion"]) {
    const h = fixture();
    const sourceKey = h.byProvider(provider).key;
    const action = {
      sourceKey,
      body: `Edited ${provider} body`,
      ...(provider === "github" ? { number: 7 } : {}),
      ...(provider === "gmail" ? { to: "owner@example.test" } : {}),
    };
    const preview = await h.actions("previewAction", input(h, action, { previousPreviewId: null }));
    assert.equal(h.plan.steps[0].status, "awaiting-approval");
    assert.equal(h.calls.filter((call) => call[0] === "dispatch").length, 0);
    assert.deepEqual(h.plan.steps[0].action, action);
    assert.equal(h.plan.steps[0].preview.operation.body, action.body);
    assert.ok(h.plan.steps[0].preview.id);
    assert.equal(preview, h.plan);
  }
});

test("a second editor cannot replace an existing preview, and stale approval is rejected", async () => {
  const h = fixture();
  const sourceKey = h.byProvider("gmail").key;
  const first = await h.actions(
    "previewAction",
    input(h, { sourceKey, body: "First", to: "one@example.test" }, { previousPreviewId: null }),
  );
  await assert.rejects(
    () =>
      h.actions(
        "previewAction",
        input(h, { sourceKey, body: "Second", to: "two@example.test" }, { previousPreviewId: null }),
      ),
    /preview changed/i,
  );
  await assert.rejects(
    () => h.actions("approveAction", input(h, {}, { previewId: "stale-preview" })),
    /preview changed|expired/i,
  );
  assert.equal(h.calls.filter((call) => call[0] === "dispatch").length, 0);
  assert.equal(first.steps[0].preview.id, h.plan.steps[0].preview.id);
});

test("source replacement after preview prevents dispatch", async () => {
  const h = fixture();
  const sourceKey = h.byProvider("notion").key;
  await h.actions("previewAction", input(h, { sourceKey, body: "Append this" }, { previousPreviewId: null }));
  h.state.conversations[0].workSources.selected = [];
  await assert.rejects(
    () => h.actions("approveAction", input(h, {}, { previewId: h.plan.steps[0].preview.id })),
    /removed|reconnected|destination/i,
  );
  assert.equal(h.calls.filter((call) => call[0] === "dispatch").length, 0);
});

test("approval reserves once, records a provider receipt, and rejects replay", async () => {
  const h = fixture();
  const sourceKey = h.byProvider("github").key;
  await h.actions(
    "previewAction",
    input(h, { sourceKey, body: "Post this", number: 7 }, { previousPreviewId: null }),
  );
  const previewId = h.plan.steps[0].preview.id;
  const result = await h.actions("approveAction", input(h, {}, { previewId }));
  assert.equal(result.steps[0].status, "completed");
  assert.equal(result.steps[0].delivery.status, "confirmed");
  assert.equal(result.steps[0].delivery.remoteId, "remote-1");
  assert.equal(h.calls.filter((call) => call[0] === "dispatch").length, 1);
  await assert.rejects(
    () => h.actions("approveAction", input(h, {}, { previewId })),
    /awaiting|preview|submitted/i,
  );
});

test("provider rejection is recorded as rejected and missing receipts are unconfirmed", async () => {
  for (const error of [
    Object.assign(new Error("bad request"), { definitelyRejected: true }),
    new Error("connection dropped"),
  ]) {
    const h = fixture();
    h.actions = createPlanActions({
      read: () => ({ plan: h.plan, context: { state: h.state } }),
      write: (_c, _i, fn) => {
        fn(h.plan, { state: h.state });
        return h.plan;
      },
      validApproval: () => {},
      providers: {
        prepare: async (operation) => ({
          provider: operation.provider,
          action: "comment",
          targetLabel: "target",
          body: operation.body,
        }),
        dispatch: async (_operation, reserve) => {
          reserve();
          throw error;
        },
      },
      finishStep: () => {},
      fail: (_plan, step, reason) => {
        step.status = "failed";
        step.error = reason;
      },
      note: () => {},
      now: () => 1700000000000,
      closed: () => false,
      wake: () => {},
    });
    const sourceKey = h.byProvider("github").key;
    await h.actions(
      "previewAction",
      input(h, { sourceKey, body: "Post this", number: 7 }, { previousPreviewId: null }),
    );
    const previewId = h.plan.steps[0].preview.id;
    await h.actions("approveAction", input(h, {}, { previewId }));
    assert.equal(h.plan.steps[0].delivery.status, error.definitelyRejected ? "rejected" : "unconfirmed");
  }
});

function roomHarness({
  dispatch = async (_operation, reserve) => {
    reserve();
    return { remoteId: "r-1" };
  },
} = {}) {
  const state = {
    workspace: { agents: [{ id: "agent-1", name: "Planner", goal: "coordinate" }] },
    roomLibrary: { rooms: [{ id: "room-1", memberAgentIds: ["agent-1"] }] },
    conversations: [
      {
        id: "source-chat",
        title: "Sources",
        githubRepo: {
          selectionId: "sel",
          account: { id: 8, login: "fixture" },
          repo: { id: 77, fullName: "fixture/repo", url: "https://github.com/fixture/repo" },
        },
        workSources: {
          selectionId: "sel",
          revision: 1,
          selected: [
            {
              provider: "gmail",
              accountKey: "gmail",
              id: "thread",
              title: "Review",
              url: "https://mail.google.com/thread",
            },
            {
              provider: "notion",
              accountKey: "notion",
              id: "page",
              title: "Plan",
              url: "https://www.notion.so/page",
            },
          ],
        },
      },
      { id: "room-chat", roomId: "room-1", title: "Room", messages: [] },
    ],
  };
  const sourceKeys = listPlanSources(state);
  const gmail = sourceKeys.find((source) => source.provider === "gmail");
  const updates = [];
  const store = {
    getState: () => structuredClone(state),
    updateState: (mutator) => {
      const next = structuredClone(state);
      const result = mutator(next);
      Object.assign(state, next);
      updates.push(result);
      return result;
    },
  };
  const planController = createRoomPlans({
    ...store,
    runner: async () => ({
      complete: async (messages) =>
        messages[0].content.includes("coordinate this room")
          ? JSON.stringify({
              steps: [
                {
                  owner: "A1",
                  target: "connector",
                  instruction: "Reply to the reviewed thread.",
                  action: { sourceKey: "S2", body: "Approved body", to: "owner@example.test" },
                },
              ],
            })
          : "unused",
    }),
    tailnet: { stepLink: () => null },
    providers: {
      prepare: async (operation) => ({
        provider: operation.provider,
        action: "reply",
        body: operation.body,
        targetLabel: "Review",
        targetUrl: "https://mail.google.com/thread",
        accountLabel: "fixture@example.test",
      }),
      dispatch,
    },
    notify: () => {},
    pollMs: 999999,
  });
  return { state, store, controller: planController, gmail, updates };
}

test("createRoomPlans carries selected sources into a connector plan and blocks delivery before approval", async () => {
  const h = roomHarness();
  const sources = h.controller.rpc("sources", { conversationId: "room-chat" });
  assert.equal(sources.length, 3);
  const plan = await h.controller.rpc("propose", {
    conversationId: "room-chat",
    objective: "Prepare the review reply",
    sourceKeys: sources.map((source) => source.key),
  });
  assert.equal(plan.status, "proposed");
  assert.equal(plan.steps[0].target, "connector");
  assert.equal(plan.steps[0].action.sourceKey, h.gmail.key);
  await h.controller.rpc("approve", { conversationId: "room-chat", id: plan.id, revision: plan.revision });
  await h.controller.pump();
  const current = h.controller.rpc("snapshot", { conversationId: "room-chat" })[0];
  assert.equal(current.steps[0].status, "awaiting-approval");
  assert.equal(current.steps[0].delivery, undefined);
  h.controller.close();
});

test("connector preview and approval through createRoomPlans preserve a single delivery reservation", async () => {
  let sends = 0;
  const h = roomHarness({
    dispatch: async (_operation, reserve) => {
      sends += 1;
      reserve();
      return { remoteId: "remote-42" };
    },
  });
  const plan = await h.controller.rpc("propose", {
    conversationId: "room-chat",
    objective: "Prepare the review reply",
    sourceKeys: h.controller.rpc("sources", { conversationId: "room-chat" }).map((source) => source.key),
  });
  await h.controller.rpc("approve", { conversationId: "room-chat", id: plan.id, revision: plan.revision });
  await h.controller.pump();
  let current = h.controller.rpc("snapshot", { conversationId: "room-chat" })[0];
  const step = current.steps[0];
  current = await h.controller.rpc("previewAction", {
    conversationId: "room-chat",
    id: plan.id,
    revision: current.revision,
    stepId: step.id,
    previousPreviewId: null,
    action: { sourceKey: step.action.sourceKey, body: "Edited exact reply", to: "owner@example.test" },
  });
  assert.equal(current.steps[0].preview.operation.body, "Edited exact reply");
  const previewId = current.steps[0].preview.id;
  current = await h.controller.rpc("approveAction", {
    conversationId: "room-chat",
    id: plan.id,
    revision: current.revision,
    stepId: step.id,
    previewId,
  });
  assert.equal(current.steps[0].delivery.status, "confirmed");
  assert.equal(current.steps[0].delivery.remoteId, "remote-42");
  assert.equal(sends, 1);
  await assert.rejects(
    () =>
      h.controller.rpc("approveAction", {
        conversationId: "room-chat",
        id: plan.id,
        revision: current.revision,
        stepId: step.id,
        previewId,
      }),
    /awaiting|preview|submitted/i,
  );
  h.controller.close();
});

test("restart converts a reserved connector write to unconfirmed without replaying it", async () => {
  let sends = 0,
    finishTransport;
  const h = roomHarness({
    dispatch: async (_operation, reserve) => {
      sends += 1;
      reserve();
      return new Promise((resolve) => {
        finishTransport = resolve;
      });
    },
  });
  const plan = await h.controller.rpc("propose", {
    conversationId: "room-chat",
    objective: "Prepare the review reply",
    sourceKeys: h.controller.rpc("sources", { conversationId: "room-chat" }).map((source) => source.key),
  });
  await h.controller.rpc("approve", { conversationId: "room-chat", id: plan.id, revision: plan.revision });
  await h.controller.pump();
  let current = h.controller.rpc("snapshot", { conversationId: "room-chat" })[0];
  current = await h.controller.rpc("previewAction", {
    conversationId: "room-chat",
    id: plan.id,
    revision: current.revision,
    stepId: current.steps[0].id,
    previousPreviewId: null,
    action: {
      sourceKey: current.steps[0].action.sourceKey,
      body: "Edited exact reply",
      to: "owner@example.test",
    },
  });
  const previewId = current.steps[0].preview.id;
  const active = h.controller.rpc("approveAction", {
    conversationId: "room-chat",
    id: plan.id,
    revision: current.revision,
    stepId: current.steps[0].id,
    previewId,
  });
  assert.equal(sends, 1);
  assert.equal(h.store.getState().conversations.at(-1).messages[0].plan.steps[0].delivery.status, "sending");
  h.controller.close();
  finishTransport({ remoteId: "late-response" });
  await assert.rejects(active, /reopen/i);
  const reopened = createRoomPlans({
    ...h.store,
    runner: async () => ({ complete: async () => "unused" }),
    tailnet: { stepLink: () => null },
    providers: {
      prepare: async () => ({}),
      dispatch: async () => {
        sends += 1;
        return { remoteId: "duplicate" };
      },
    },
    notify: () => {},
  });
  const after = reopened.rpc("snapshot", { conversationId: "room-chat" })[0];
  assert.equal(after.steps[0].delivery.status, "unconfirmed");
  assert.equal(sends, 1);
  reopened.close();
});

test("revalidates the selected grant immediately before the wire request", async () => {
  const h = fixture({
    beforeReserve: async () => {
      h.state.conversations[0].workSources.selected = [];
    },
  });
  const draft = {
    sourceKey: h.byProvider("gmail").key,
    to: "owner@example.test",
    body: "Approved release handoff",
  };
  await h.actions("previewAction", input(h, draft));
  await assert.rejects(
    h.actions("approveAction", input(h, {}, { previewId: h.plan.steps[0].preview.id })),
    /removed|reconnected/,
  );
  assert.equal(
    h.calls.some(([kind]) => kind === "wire"),
    false,
  );
  assert.equal(h.plan.steps[0].delivery, undefined);
});
test("binds the exact body and account in the preview to its approval", async () => {
  const h = fixture();
  await h.actions(
    "previewAction",
    input(h, { sourceKey: h.byProvider("notion").key, body: "Approved paragraph" }),
  );
  const step = h.plan.steps[0];
  step.preview.operation.body = "Different paragraph";
  await assert.rejects(
    h.actions("approveAction", input(h, {}, { previewId: step.preview.id })),
    /preview changed|expired/i,
  );
  assert.equal(
    h.calls.some(([kind]) => kind === "dispatch"),
    false,
  );
});
test("serializes simultaneous approvals while the provider validates its destination", async () => {
  let release;
  const h = fixture({
    beforeReserve: () =>
      release
        ? Promise.resolve()
        : new Promise((resolve) => {
            release = resolve;
          }),
  });
  await h.actions(
    "previewAction",
    input(h, { sourceKey: h.byProvider("github").key, number: 7, body: "One approved comment" }),
  );
  const request = input(h, {}, { previewId: h.plan.steps[0].preview.id });
  const first = h.actions("approveAction", request);
  assert.equal(typeof release, "function");
  await assert.rejects(h.actions("approveAction", request), /already being processed/);
  release();
  await first;
  assert.equal(h.calls.filter(([kind]) => kind === "wire").length, 1);
});

test("an unpaired room gives its planner connector targets for selected sources", async () => {
  const h = roomHarness();
  let prompt;
  const controller = createRoomPlans({
    ...h.store,
    tailnet: { stepLink: () => null },
    runner: async () => ({
      complete: async (messages) => {
        prompt = messages;
        return JSON.stringify({
          steps: [
            {
              owner: "A1",
              target: "connector",
              instruction: "Post the update",
              action: { sourceKey: "S1", number: 7, body: "Update" },
            },
          ],
        });
      },
    }),
  });
  try {
    const key = controller
      .rpc("sources", { conversationId: "room-chat" })
      .find((s) => s.provider === "github").key;
    const plan = await controller.rpc("propose", {
      conversationId: "room-chat",
      objective: "Post this to issue 7.",
      sourceKeys: [key],
    });
    assert.equal(plan.steps[0].target, "connector");
    assert.doesNotMatch(prompt[0].content, /every target must be local/i);
    assert.equal(JSON.parse(prompt[1].content).sources[0].operation, "comment");
  } finally {
    controller.close();
    h.controller.close();
  }
});
