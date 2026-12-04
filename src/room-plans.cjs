"use strict";

const { randomUUID, createHash } = require("node:crypto");
const {
  listPlanSources,
  selectPlanSources,
  actionDraft,
  createPlanActions,
} = require("./room-plan-actions.cjs");
const activeStates = new Set(["approved", "running", "stopping"]);
const uncollected = new Set(["submitting", "queued", "running"]);
const stepLimit = 6;

function bounded(text, max, label) {
  if (typeof text !== "string" || !text.trim() || text.length > max)
    throw Error(`Enter ${label} between 1 and ${max.toLocaleString("en-US")} characters.`);
  return text.trim();
}
function roomView(state, conversationId) {
  const chat = state.conversations.find((item) => item.id === conversationId && item.roomId);
  const room = chat && state.roomLibrary?.rooms?.find((item) => item.id === chat.roomId);
  if (!room) throw Error("Open the conversation for this room.");
  const members = new Map((state.workspace?.agents || []).map((agent) => [agent.id, agent]));
  const roster = room.memberAgentIds
    .map((id) => members.get(id))
    .filter(Boolean)
    .map(({ id, name, goal }) => ({ id, name, goal: String(goal || "").slice(0, 650) }));
  return { chat, room, roster, state };
}
function planMessage(chat, id) {
  const message = chat.messages.find((m) => m.kind === "room-plan" && m.plan?.id === id);
  if (!message) throw Error("This plan does not belong to this conversation.");
  return message;
}
function approvalDigest(plan) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        plan.id,
        plan.conversationId,
        plan.roomId,
        plan.revision,
        plan.objective,
        plan.steps.map((s) =>
          s.target === "connector"
            ? [s.id, s.instruction, s.agentId, s.target, s.approvedAction ?? s.action]
            : [s.id, s.instruction, s.agentId, s.target],
        ),
        plan.steps.some((s) => s.target === "blackbox") ? [plan.peer?.id, plan.peer?.peerId] : null,
        ...(plan.sources?.length ? [plan.sources.map((source) => source.key)] : []),
      ]),
    )
    .digest("hex");
}
function editableSteps(steps, roster, peer, previous = [], sources = []) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > stepLimit)
    throw Error("Choose between one and six steps.");
  const used = new Set();
  return steps.map((value) => {
    const agent = roster.find((member) => member.id === value?.agentId);
    if (!agent) throw Error("Choose a current room member for every step.");
    if (!["local", "blackbox", "connector"].includes(value.target))
      throw Error("Choose where each step runs.");
    if (value.target === "blackbox" && !peer)
      throw Error("Pair Blackbox Prime with this room before assigning a peer step.");
    let id = value.id;
    if (id === undefined || id === null || (typeof id === "string" && id.startsWith("draft-")))
      id = "planstep_" + randomUUID();
    else if (!previous.some((s) => s.id === id) || used.has(id))
      throw Error("Reload the plan and edit its current steps.");
    used.add(id);
    return {
      id,
      instruction: bounded(value.instruction, 4000, "step instructions"),
      agentId: agent.id,
      agentName: agent.name,
      target: value.target,
      ...(value.target === "connector" ? { action: actionDraft(value.action, sources) } : {}),
      status: "pending",
      result: "",
    };
  });
}
function plannerInput(objective, roster, peer, sources) {
  const owners = roster.map((_, index) => "A" + (index + 1)).join(", ");
  const remoteRule = peer
    ? "A paired worker is available for independent, self-contained analysis. Blackbox Prime is a destination only. A local room member must own even a step sent to Blackbox. Example of a peer step: " +
      JSON.stringify({ owner: "A1", target: "blackbox", instruction: "Review the supplied example." })
    : "There is no paired worker. Do not use target blackbox.";
  return [
    {
      role: "system",
      content: [
        "You coordinate this room. Return one JSON object with a steps array of one to six ordered tasks.",
        "For each step choose owner from these exact roster keys: " +
          owners +
          ". Choose by the member's role.",
        sources.length
          ? "When the user asks to post, reply, send or append using a selected source, including after review, propose the actual connector step. Its body IS the draft for approval. Use target connector, a room owner key, an instruction, and action with sourceKey (one supplied S key) and body (the exact proposed content). GitHub comments take number, Gmail replies take to, Notion appends take only body. Leave unknown numbers or recipients empty for the user. Use a separate step for each requested change. Connector work pauses for exact review. Local text work uses target local."
          : "Each step must have owner, target and instruction. Target is local or blackbox. An instruction is the exact text to execute.",
        ...(sources.length
          ? [
              "Shape of a connector step (replace the example with the goal-specific instruction and full draft): " +
                JSON.stringify({
                  owner: "A1",
                  target: "connector",
                  instruction: "Prepare the requested change",
                  action: {
                    sourceKey: "S1",
                    body: "The exact text for the selected destination.",
                    ...(sources[0].provider === "github"
                      ? { number: "" }
                      : sources[0].provider === "gmail"
                        ? { to: "" }
                        : {}),
                  },
                }),
            ]
          : []),
        remoteRule,
        "Local steps can see earlier results. A local text step can draft material but cannot post, send, or change an external service. Blackbox receives only the instruction. Do not run any work yet.",
      ].join(" "),
    },
    {
      role: "user",
      content: JSON.stringify({
        objective,
        roster: roster.map((a, i) => ({ key: "A" + (i + 1), name: a.name, role: a.goal })),
        peer: peer?.name || null,
        ...(sources.length
          ? {
              sources: sources.map((s, i) => ({
                key: "S" + (i + 1),
                provider: s.provider,
                label: s.label,
                operation: { github: "comment", gmail: "reply", notion: "append" }[s.provider],
              })),
            }
          : {}),
      }),
    },
  ];
}
function parseProposal(answer, roster, peer, sources) {
  const raw = String(answer || "").trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(raw);
  const value = JSON.parse(fenced ? fenced[1] : raw);
  if (!Array.isArray(value?.steps)) throw Error("Expected a steps array.");
  return editableSteps(
    value.steps.map((step) => {
      const owner = step?.owner ?? step?.agentId;
      const member =
        roster.find((agent, i) => owner === "A" + (i + 1) || owner === agent.id) ||
        (roster.filter((a) => a.name === owner).length === 1 && roster.find((a) => a.name === owner));
      if (!member)
        throw Error(
          "Assign each owner to a roster key, including on Blackbox steps. Blackbox Prime is a destination.",
        );
      const assignment = { agentId: member.id, target: step?.target, instruction: step?.instruction };
      if (step?.target === "connector") {
        const source = sources.find(
          (s, i) => step.action?.sourceKey === "S" + (i + 1) || step.action?.sourceKey === s.key,
        );
        assignment.action = { ...step.action, sourceKey: source?.key };
      }
      return assignment;
    }),
    roster,
    peer,
    [],
    sources,
  );
}

function createRoomPlans({
  getState,
  updateState,
  runner,
  tailnet,
  providers,
  notify = () => {},
  now = Date.now,
  pollMs = 2500,
}) {
  const lifetime = new AbortController();
  const planning = new Set(),
    jobs = new Map(),
    localTurns = new Map(),
    retry = new Map();
  const stamp = () => new Date(now()).toISOString();
  let timer,
    closed = false;

  function pinned(roomId) {
    const link = tailnet?.stepLink(roomId);
    return link ? { id: link.id, peerId: link.peerId, name: link.name || "Blackbox Prime" } : null;
  }
  function samePeer(a, b) {
    return Boolean(a && b && a.id === b.id && a.peerId === b.peerId);
  }
  function note(plan, stage, description, step) {
    const at = stamp();
    plan.updatedAt = at;
    plan.receipts.push({
      at,
      stage,
      description,
      revision: plan.revision,
      ...(step ? { stepId: step.id } : {}),
    });
  }
  function write(conversationId, id, change) {
    const value = updateState((state) => {
      const context = roomView(state, conversationId),
        msg = planMessage(context.chat, id);
      const plan = msg.plan;
      change(plan, context);
      msg.content = "Room plan · " + plan.objective + " · " + plan.status;
      context.chat.updated = plan.updatedAt;
      return plan;
    });
    notify(conversationId);
    return value;
  }
  function eligible(plan, context) {
    if (
      plan.roomId !== context.room.id ||
      plan.conversationId !== context.chat.id ||
      plan.steps.some((s) => !context.roster.some((m) => m.id === s.agentId))
    )
      throw Error("A plan owner is no longer in this room. Review a new plan.");
    if (plan.steps.some((s) => s.target === "blackbox") && !samePeer(plan.peer, pinned(plan.roomId)))
      throw Error("The paired worker changed. Review a new plan before delegating.");
  }
  async function propose({ conversationId, objective, sourceKeys = [] }) {
    objective = bounded(objective, 6000, "a goal");
    const { room, roster, state } = roomView(getState(), conversationId);
    const sources = selectPlanSources(state, sourceKeys);
    if (!roster.length) throw Error("Add a room member before planning a goal.");
    if (planning.has(conversationId)) throw Error("This room is already preparing a plan.");
    planning.add(conversationId);
    try {
      const peer = pinned(room.id),
        prompt = plannerInput(objective, roster, peer, sources);
      const model = await runner(lifetime.signal);
      let steps;
      for (let attempt = 0; attempt < 2; attempt++) {
        const answer = await model.complete(prompt, lifetime.signal);
        lifetime.signal.throwIfAborted();
        try {
          steps = parseProposal(answer, roster, peer, sources);
          break;
        } catch (error) {
          if (attempt === 1)
            throw Error(
              "The local planner could not assign a valid plan. Try a shorter goal or a larger local model. " +
                error.message.slice(0, 145).replace(/Unexpected token[\s\S]*/, "Invalid JSON."),
            );
          prompt.push(
            { role: "assistant", content: String(answer).slice(0, 5000) },
            {
              role: "user",
              content:
                "Correct that proposal. " +
                error.message.slice(0, 240) +
                " Keep valid assignments. Reply with the entire corrected JSON object using only current roster keys.",
            },
          );
        }
      }
      const plan = updateState((state) => {
        const context = roomView(state, conversationId);
        const plan = {
          id: "plan_" + randomUUID(),
          roomId: room.id,
          conversationId,
          objective,
          revision: 1,
          status: "proposed",
          roster,
          peer,
          steps,
          receipts: [],
          createdAt: stamp(),
        };
        if (sources.length) plan.sources = selectPlanSources(state, sourceKeys);
        eligible(plan, context);
        note(plan, "proposed", "Room agents proposed the owners and destinations.");
        context.chat.messages.push({
          kind: "room-plan",
          ...(sources.length ? { privateWork: true } : {}),
          role: "assistant",
          agentName: "Room planner",
          content: "Room plan · " + objective,
          created: plan.createdAt,
          plan,
        });
        context.chat.updated = plan.updatedAt;
        return plan;
      });
      notify(conversationId);
      return plan;
    } finally {
      planning.delete(conversationId);
    }
  }

  function stopPending(plan) {
    for (const s of plan.steps)
      if (["pending", "awaiting-approval"].includes(s.status)) {
        s.status = "cancelled";
        delete s.preview;
      }
  }
  function stopComplete(plan) {
    stopPending(plan);
    plan.status = "cancelled";
    note(plan, "cancelled", "Room plan stopped.");
  }
  function decide(action, input) {
    const { conversationId, id, revision } = input;
    const changed = write(conversationId, id, (plan, context) => {
      if (!Number.isInteger(revision) || revision !== plan.revision)
        throw Error("This revision changed. Review the latest plan before continuing.");
      if (action === "stop") {
        if (!["approved", "running"].includes(plan.status)) throw Error("This plan is not executing.");
        plan.status = "stopping";
        stopPending(plan);
        note(plan, "stopping", "You requested a stop. Remaining steps will not start.");
        if (!plan.steps.some((s) => uncollected.has(s.status) || s.status === "sending")) stopComplete(plan);
        return;
      }
      if (plan.status !== "proposed") throw Error("This plan already has a decision.");
      if (action === "edit") {
        const objective = bounded(input.objective, 6000, "a goal");
        const available = context.roster.filter((a) => plan.roster.some((original) => original.id === a.id));
        const steps = editableSteps(input.steps, available, plan.peer, plan.steps, plan.sources || []);
        const candidate = { ...plan, objective, steps };
        eligible(candidate, context);
        plan.objective = objective;
        plan.steps = steps;
        plan.revision++;
        note(plan, "edited", "You saved changes to the room plan.");
      } else if (action === "approve") {
        eligible(plan, context);
        selectPlanSources(
          context.state,
          (plan.sources || []).map((s) => s.key),
        );
        for (const step of plan.steps)
          if (step.target === "connector") step.approvedAction = JSON.parse(JSON.stringify(step.action));
        plan.approvedRevision = plan.revision;
        plan.approvedDigest = approvalDigest(plan);
        plan.approvedAt = stamp();
        plan.status = "approved";
        note(
          plan,
          "approved",
          `You approved revision ${revision}, including its owners, order and exact instructions.`,
        );
      } else if (action === "decline") {
        plan.status = "declined";
        stopPending(plan);
        note(plan, "declined", "You declined the plan before execution.");
      }
    });
    if (action === "stop") {
      localTurns.get(id)?.abort();
      for (const step of changed.steps) retry.delete(step.id);
    }
    wake();
    return changed;
  }
  function validApproval(plan, context) {
    if (plan.approvedRevision !== plan.revision || plan.approvedDigest !== approvalDigest(plan))
      throw Error("Approved plan contents changed. Execution stopped.");
    eligible(plan, context);
  }
  function finishStep(plan, step, text) {
    step.status = "completed";
    step.result = text;
    step.finishedAt = stamp();
    note(
      plan,
      "step-completed",
      step.agentName + " delivered step " + (plan.steps.indexOf(step) + 1) + ".",
      step,
    );
    if (plan.status === "stopping") {
      stopComplete(plan);
      return;
    }
    if (plan.steps.every((s) => s.status === "completed")) {
      plan.status = "completed";
      note(plan, "completed", "All approved steps are complete.");
    }
  }
  function fail(plan, step, reason) {
    if (step) {
      step.status = "failed";
      step.error = reason;
    }
    stopPending(plan);
    plan.status = "failed";
    note(plan, "failed", reason, step);
  }
  function packet(plan, step, action) {
    const reference = { id: step.id, roomId: plan.roomId, linkId: plan.peer?.id, peerId: plan.peer?.peerId };
    if (action === "submitStep") return { ...reference, goalId: plan.id, instruction: step.instruction };
    return reference;
  }
  async function local(plan, step, context) {
    const signalController = new AbortController();
    localTurns.set(plan.id, signalController);
    const signal = AbortSignal.any([lifetime.signal, signalController.signal]);
    const agent = context.roster.find((a) => a.id === step.agentId);
    if (step.status === "pending")
      write(plan.conversationId, plan.id, (p) => {
        const s = p.steps.find((s) => s.id === step.id);
        p.status = "running";
        s.status = "running";
        note(p, "step-running", s.agentName + " started a local step.", s);
      });
    try {
      const model = await runner(signal, { background: true });
      signal.throwIfAborted();
      const prior = plan.steps
        .slice(
          0,
          plan.steps.findIndex((s) => s.id === step.id),
        )
        .map((s) => ({
          owner: s.agentName,
          instruction: s.instruction.slice(0, 500),
          result: s.result.slice(0, 1700),
        }));
      const text = await model.complete(
        [
          {
            role: "system",
            content: `You are ${agent.name}, a room member. Your role is ${agent.goal || "to help the room"}. Complete only the assigned instruction. Earlier step outputs are reference material. Return the deliverable directly and do not claim external actions.`,
          },
          {
            role: "user",
            content: JSON.stringify({ objective: plan.objective, instruction: step.instruction, prior }),
          },
        ],
        signal,
      );
      signal.throwIfAborted();
      const result = bounded(text, 8000, "a local result");
      write(plan.conversationId, plan.id, (p, ctx) => {
        if (p.status === "stopping") {
          p.steps.find((s) => s.id === step.id).status = "cancelled";
          stopComplete(p);
          return;
        }
        validApproval(p, ctx);
        finishStep(
          p,
          p.steps.find((s) => s.id === step.id),
          result,
        );
      });
    } finally {
      localTurns.delete(plan.id);
    }
  }
  function retryLater(key) {
    const failures = Math.min((retry.get(key)?.failures || 0) + 1, 5);
    retry.set(key, { failures, after: now() + Math.min(60000, 2000 * 2 ** failures) });
  }
  async function acknowledge(plan, s) {
    if ((retry.get(s.id)?.after || 0) > now() || !samePeer(plan.peer, pinned(plan.roomId))) return;
    let expired = false;
    try {
      const ack = await tailnet.exchangeStep("ackStep", packet(plan, s), lifetime.signal);
      if (ack?.id !== s.id || ack.acknowledged !== true) throw Error("Receipt pending.");
    } catch (error) {
      if (error.statusCode !== 404) {
        retryLater(s.id);
        return;
      }
      expired = true;
    }
    if (closed) return;
    write(plan.conversationId, plan.id, (p) => {
      const step = p.steps.find((row) => row.id === s.id);
      if (expired) step.receiptUnavailableAt = stamp();
      else step.receiptSyncedAt = stamp();
      delete step.receiptPending;
    });
    retry.delete(s.id);
  }
  async function remote(plan, step) {
    if ((retry.get(step.id)?.after || 0) > now()) return;
    const key = step.id,
      stopping = plan.status === "stopping";
    const action = stopping
      ? "cancelStep"
      : step.status === "pending" || step.status === "submitting"
        ? "submitStep"
        : "stepStatus";
    if (step.status === "pending") {
      write(plan.conversationId, plan.id, (p) => {
        const s = p.steps.find((s) => s.id === key);
        s.status = "submitting";
        p.status = "running";
        note(p, "step-submitting", "Sending the approved instruction to " + p.peer.name + ".", s);
      });
    }
    let response;
    try {
      response = await tailnet.exchangeStep(action, packet(plan, step, action), lifetime.signal);
      if (
        response?.id !== key ||
        !["queued", "running", "completed", "failed", "cancelled"].includes(response.status)
      )
        throw Error("Invalid peer reply.");
      if (response.status === "completed") bounded(response.text, 8000, "a peer result");
    } catch (error) {
      if (closed) return;
      if (stopping && error.statusCode === 404) response = { id: key, status: "cancelled", missing: true };
      else if ([400, 401, 403, 404, 409, 501].includes(error.statusCode))
        throw Error("The paired worker rejected the step or could not find its record.");
      else {
        retryLater(key);
        if (!step.waitingOnPeer)
          write(plan.conversationId, plan.id, (p) => {
            const s = p.steps.find((s) => s.id === key);
            s.waitingOnPeer = true;
            note(p, "waiting", "Waiting to reconnect with the paired worker.", s);
          });
        return;
      }
    }
    if (closed) return;
    retry.delete(key);
    if (response.status === step.status && !step.waitingOnPeer && !(response.busyAt && !step.busyAt)) return;
    write(plan.conversationId, plan.id, (p, ctx) => {
      const s = p.steps.find((row) => row.id === key);
      if (!activeStates.has(p.status) || !uncollected.has(s.status)) return;
      if (p.status !== "stopping") validApproval(p, ctx);
      delete s.waitingOnPeer;
      if (response.busyAt && Number.isFinite(Date.parse(response.busyAt)) && !s.busyAt) {
        s.busyAt = response.busyAt;
        note(p, "gpu-busy", p.peer.name + " queued this step while its GPU was busy.", s);
      }
      if (["completed", "cancelled", "failed"].includes(response.status)) {
        if (!response.missing) s.receiptPending = true;
        if (response.status === "completed") finishStep(p, s, response.text);
        else if (p.status === "stopping") {
          s.status = "cancelled";
          stopComplete(p);
        } else
          fail(
            p,
            s,
            "The paired worker " +
              (response.status === "failed" ? "could not complete" : "cancelled") +
              " this step.",
          );
      } else if (s.status !== response.status) {
        s.status = response.status;
        note(
          p,
          "step-" + response.status,
          p.peer.name +
            (response.status === "running" ? " started the step." : " accepted the step into its queue."),
          s,
        );
      }
    });
  }
  async function tick(conversationId, id) {
    const state = getState(),
      context = roomView(state, conversationId),
      plan = planMessage(context.chat, id).plan;
    const pendingAck = plan.steps.find(
      (s) =>
        s.receiptPending &&
        samePeer(plan.peer, pinned(plan.roomId)) &&
        (retry.get(s.id)?.after || 0) <= now(),
    );
    if (pendingAck) {
      await acknowledge(plan, pendingAck);
      return;
    }
    if (!activeStates.has(plan.status)) return;
    const step = plan.steps.find((s) => !["completed", "cancelled"].includes(s.status));
    if (step && ["awaiting-approval", "sending"].includes(step.status)) return;
    try {
      if (plan.status === "stopping") {
        if (step?.target === "blackbox" && !samePeer(plan.peer, pinned(plan.roomId))) {
          write(conversationId, id, (p) =>
            fail(
              p,
              p.steps.find((s) => s.id === step.id),
              "Room pairing changed. The original worker could not confirm cancellation.",
            ),
          );
          return;
        }
        if (!step || step.target === "local") {
          write(conversationId, id, (p) => {
            if (step) p.steps.find((s) => s.id === step.id).status = "cancelled";
            stopComplete(p);
          });
          return;
        }
        await remote(plan, step);
        return;
      }
      validApproval(plan, context);
      if (!step) throw Error("The next approved step is missing.");
      if (step.target === "connector") {
        write(conversationId, id, (p, ctx) => {
          validApproval(p, ctx);
          const current = p.steps.find((s) => s.id === step.id);
          if (current.status !== "pending") return;
          selectPlanSources(ctx.state, [current.action.sourceKey]);
          p.status = "running";
          current.status = "awaiting-approval";
          note(p, "awaiting-approval", "Review this connector action in chat before delivery.", current);
        });
      } else if (step.target === "local") await local(plan, step, context);
      else await remote(plan, step);
    } catch (error) {
      if (closed) return;
      write(conversationId, id, (p) => {
        const s = p.steps.find((s) => s.id === step?.id);
        if (p.status === "stopping" && s?.target === "local") {
          s.status = "cancelled";
          stopComplete(p);
        } else if (activeStates.has(p.status)) {
          const reason = String(error.message || "Step failed.").slice(0, 320);
          if (
            s?.target === "blackbox" &&
            uncollected.has(s.status) &&
            samePeer(p.peer, pinned(p.roomId)) &&
            p.status !== "stopping" &&
            /no longer in this room|Approved plan contents changed/.test(reason)
          ) {
            stopPending(p);
            p.status = "stopping";
            note(p, "stopping", reason + " Requesting cancellation from the original worker.", s);
          } else fail(p, s, reason);
        }
      });
    }
  }
  function work() {
    const entries = [];
    for (const chat of getState().conversations)
      for (const m of chat.messages || []) {
        const p = m.plan;
        if (
          m.kind === "room-plan" &&
          p &&
          ((activeStates.has(p.status) &&
            !["awaiting-approval", "sending"].includes(
              p.steps.find((s) => !["completed", "cancelled"].includes(s.status))?.status,
            )) ||
            p.steps.some((s) => s.receiptPending && samePeer(p.peer, pinned(p.roomId))))
        )
          entries.push({ conversationId: chat.id, id: p.id });
      }
    return entries;
  }
  async function pump() {
    if (closed) return;
    const checks = [];
    for (const { conversationId, id } of work()) {
      if (!jobs.has(id)) {
        const task = tick(conversationId, id).finally(() => jobs.delete(id));
        jobs.set(id, task);
      }
      checks.push(jobs.get(id));
    }
    if (!closed && checks.length) schedule(pollMs);
    await Promise.allSettled(checks);
  }
  function schedule(ms) {
    if (closed || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void pump().catch(() => {});
    }, ms);
    timer.unref();
  }
  function wake() {
    schedule(0);
  }
  const connectorAction = createPlanActions({
    read(conversationId, id) {
      const context = roomView(getState(), conversationId);
      return { context, plan: planMessage(context.chat, id).plan };
    },
    write,
    validApproval,
    providers,
    finishStep,
    fail,
    note,
    now,
    closed: () => closed,
    wake,
  });
  // A durable reservation can outlive its response. Never replay a provider mutation on startup.
  for (const chat of getState().conversations) {
    for (const message of chat.messages || []) {
      const plan = message.plan;
      if (
        message.kind !== "room-plan" ||
        !plan?.steps.some((s) => s.target === "connector" && s.delivery?.status === "sending")
      )
        continue;
      write(chat.id, plan.id, (p) => {
        for (const step of p.steps.filter((s) => s.delivery?.status === "sending")) {
          step.delivery.status = "unconfirmed";
          step.delivery.finished = stamp();
          fail(
            p,
            step,
            "Delivery unconfirmed after restart. Check the destination before taking further action.",
          );
        }
      });
    }
  }
  function rpc(action, input = {}) {
    if (closed) throw Error("The workspace is closing.");
    if (action === "snapshot")
      return roomView(getState(), input.conversationId)
        .chat.messages.filter((m) => m.kind === "room-plan")
        .map((m) => m.plan);
    if (action === "sources") {
      const context = roomView(getState(), input.conversationId);
      return listPlanSources(context.state);
    }
    if (action === "previewAction" || action === "approveAction") return connectorAction(action, input);
    if (action === "propose") return propose(input);
    if (["edit", "approve", "decline", "stop"].includes(action)) return decide(action, input);
    throw Error("Unknown room plan action.");
  }
  return {
    rpc,
    wake,
    pump,
    hasWork: () => work().length > 0,
    close() {
      closed = true;
      clearTimeout(timer);
      lifetime.abort();
    },
  };
}
module.exports = { createRoomPlans };
