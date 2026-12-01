import { appendIntelligentAnswer, appendOrderedTable } from "./intelligent-answer.js";

const cards = new WeakMap();

const labels = {
  proposed: "Review plan",
  approved: "Approved",
  running: "In progress",
  stopping: "Stopping",
  completed: "Completed",
  failed: "Needs attention",
  declined: "Declined",
  cancelled: "Stopped",
  pending: "Waiting",
  queued: "Queued",
  submitting: "Sending",
  "awaiting-approval": "Needs your approval",
  sending: "Sending",
};

function node(tag, cls, text) {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (text !== undefined) item.textContent = text;
  return item;
}

function button(text, cls, action) {
  const item = node("button", cls, text);
  item.type = "button";
  item.addEventListener("click", action);
  return item;
}

function normalized(plan) {
  return {
    ...plan,
    steps: Array.isArray(plan.steps)
      ? plan.steps.map((step, index) => ({
          ...step,
          id: step.id || `draft-${index + 1}`,
          instruction: String(step.instruction || ""),
          target: ["blackbox", "connector"].includes(step.target) ? step.target : "local",
          action: step.action ? { ...step.action } : null,
          status: step.status || "pending",
        }))
      : [],
  };
}

function providerLabel(provider) {
  return { github: "GitHub", gmail: "Gmail", notion: "Notion" }[provider] || provider || "Connector";
}

const verb = { github: "Post comment", gmail: "Reply to thread", notion: "Append paragraph" };
const approveLabel = { github: "Approve and post", gmail: "Approve and send", notion: "Approve and append" };
function sourceFor(plan, step) {
  return plan.sources?.find((s) => s.key === step.action?.sourceKey);
}
function destinationLabel(plan, step) {
  if (step.target === "blackbox") return "Blackbox Prime";
  if (step.target === "connector") return providerLabel(sourceFor(plan, step)?.provider);
  return "Local";
}
function operationFields(operation) {
  const fields = node("dl", "room-plan-operation-fields");
  const rows = [
    ["Action", verb[operation.provider]],
    ["Account", operation.accountLabel],
    ["Destination", operation.targetLabel],
    ["Location", operation.targetUrl],
    ["Recipient", operation.to],
    ["Subject", operation.subject],
    ["Content", operation.body],
  ];
  for (const [name, value] of rows)
    if (value !== undefined && value !== null && (value !== "" || name === "Subject"))
      fields.append(
        node("dt", "", name),
        node("dd", name === "Content" ? "room-plan-body" : "", value || "(no subject)"),
      );
  return fields;
}
function labeled(name, control) {
  const label = node("label", "field", name);
  control.setAttribute("aria-label", name);
  label.append(control);
  return label;
}
function draftFields(draft, sources, prefix = "") {
  const group = node("div", "room-plan-connector-fields");
  const select = document.createElement("select");
  for (const source of sources) {
    const option = node("option", "", providerLabel(source.provider) + " · " + source.label);
    option.value = source.key;
    select.append(option);
  }
  select.value = draft.sourceKey || sources[0]?.key || "";
  draft.sourceKey = select.value;
  const destLabel = prefix ? prefix + "connector source" : "Destination";
  const contentLabel = prefix ? prefix + "connector content" : "Action content";
  const extra = node("div", "room-plan-extra");
  function drawExtra() {
    extra.replaceChildren();
    const provider = sources.find((s) => s.key === draft.sourceKey)?.provider;
    if (!["github", "gmail"].includes(provider)) return;
    const github = provider === "github";
    const key = github ? "number" : "to",
      control = document.createElement("input");
    control.type = github ? "number" : "email";
    if (github) {
      control.min = "1";
      control.step = "1";
    } else control.maxLength = 254;
    control.value = draft[key] ?? "";
    control.addEventListener("input", () => {
      draft[key] = control.value;
    });
    extra.append(
      labeled(
        github
          ? prefix
            ? prefix + "GitHub issue or pull request number"
            : "Issue or pull request number"
          : prefix
            ? prefix + "Gmail recipient"
            : "Recipient email",
        control,
      ),
    );
  }
  select.addEventListener("change", () => {
    draft.sourceKey = select.value;
    delete draft.to;
    delete draft.number;
    drawExtra();
  });
  drawExtra();
  const body = node("textarea", "room-plan-connector-body");
  body.value = draft.body || "";
  body.maxLength = 12000;
  body.rows = 3;
  body.addEventListener("input", () => {
    draft.body = body.value;
  });
  group.append(labeled(destLabel, select), extra, labeled(contentLabel, body));
  return group;
}
function appendConnector(card, view, plan, step, index) {
  const source = sourceFor(plan, step),
    provider = source?.provider,
    delivery = step.delivery;
  const title = "Step " + (index + 1) + " · " + (verb[provider] || "Connector action");
  if (step.status !== "awaiting-approval") {
    const summary = node("details", "room-plan-operation");
    const receipt = delivery
      ? {
          confirmed: "Confirmed by provider",
          sending: "Sending",
          rejected: "Rejected",
          unconfirmed: "Delivery unconfirmed",
        }[delivery.status]
      : null;
    summary.append(node("summary", "", title + (receipt ? " · " + receipt : "")));
    const proposed = {
      ...step.action,
      provider,
      targetLabel: source?.label + (step.action?.number ? " #" + step.action.number : ""),
    };
    summary.append(operationFields(delivery?.operation || proposed));
    if (delivery) {
      const fields = node("dl", "room-plan-operation-fields");
      for (const [label, value] of [
        ["Receipt", delivery.id],
        ["Provider ID", delivery.remoteId],
        ["Approved", delivery.approvedAt],
        ["Finished", delivery.finished],
        ["Provider link", delivery.url],
      ]) {
        if (value) fields.append(node("dt", "", label), node("dd", "", value));
      }
      summary.append(fields);
    }
    card.append(summary);
    return;
  }
  const panel = node("section", "room-plan-connector-approval");
  panel.dataset.stepId = step.id;
  const payload = {
    conversationId: view.conversationId,
    id: plan.id,
    revision: plan.revision,
    stepId: step.id,
  };
  const review = step.preview;
  if (
    view.actionEditor &&
    (view.actionEditor.stepId !== step.id || view.actionEditor.previewId !== (review?.id || null))
  )
    view.actionEditor = null;
  const refresh = () => {
    view.signature = "";
    render(card, view.message);
  };
  panel.append(node("h4", "", title));
  if (review && !view.actionEditor) {
    panel.append(operationFields(review.operation));
    const buttons = node("div", "room-plan-actions");
    buttons.append(
      button("Edit action", "btn", () => {
        view.actionEditor = { stepId: step.id, previewId: review.id, draft: { ...step.action } };
        refresh();
      }),
      button(approveLabel[review.operation.provider], "btn primary", () =>
        call(view, "approveAction", { ...payload, previewId: review.id }),
      ),
    );
    panel.append(buttons);
  } else {
    view.actionEditor ??= { stepId: step.id, previewId: review?.id || null, draft: { ...step.action } };
    const editor = view.actionEditor;
    panel.append(
      draftFields(editor.draft, plan.sources),
      button("Preview action", "btn primary", () =>
        call(view, "previewAction", {
          ...payload,
          previousPreviewId: editor.previewId,
          action: { ...editor.draft },
        }),
      ),
    );
    if (review)
      panel.append(
        button("Cancel edit", "btn", () => {
          view.actionEditor = null;
          refresh();
        }),
      );
  }
  card.append(panel);
}

function stepSummary(plan, step) {
  const text =
    step.target === "connector"
      ? (verb[sourceFor(plan, step)?.provider] || "Connector action") + " · " + step.action.body
      : step.instruction;
  return text.length > 180 ? text.slice(0, 177) + "…" : text;
}

function payloadTable(plan) {
  const operations = [
    { createSurface: { surfaceId: "room-plan", catalogId: "copilotkit://open-generative-ui-tables" } },
    {
      updateComponents: {
        surfaceId: "room-plan",
        components: [
          {
            id: "root",
            component: "Table",
            title: "Plan steps",
            columns: ["Step", "Owner", "Destination", "Status"],
            rows: plan.steps.map((step, index) => [
              `${index + 1}. ${stepSummary(plan, step)}`,
              step.agentName || step.agentId || "Room agent",
              destinationLabel(plan, step),
              step.waitingOnPeer ? "Waiting for peer" : labels[step.status] || step.status,
            ]),
            source: "Room plan, revision " + plan.revision,
          },
        ],
      },
    },
  ];
  return operations;
}

function render(card, message) {
  const view = cards.get(card);
  const plan = normalized(message.plan || {});
  const signature = JSON.stringify([
    plan.revision,
    plan.status,
    plan.objective,
    JSON.stringify(plan.sources || []),
    plan.steps.map((step) => [
      step.id,
      step.instruction,
      step.agentId,
      step.target,
      step.status,
      step.result,
      step.waitingOnPeer,
      step.receiptPending,
      step.receiptSyncedAt,
      step.receiptUnavailableAt,
      step.action,
      step.preview?.id,
      step.delivery?.status,
    ]),
    plan.receipts?.length || 0,
  ]);
  const currentDraft = view.draft;
  if (view.signature === signature && !view.editing) return;
  const editing = view.editing;
  view.signature = signature;
  const receiptsOpen = card.querySelector(".room-plan-receipts")?.open || false;
  const instructionsOpen = card.querySelector(".room-plan-exact")?.open || false;
  card.replaceChildren();
  card.dataset.planId = plan.id;
  card.classList.add("room-plan-card");

  const heading = node("div", "room-plan-heading");
  heading.append(
    node("strong", "", "Room plan · Revision " + plan.revision),
    node("span", "step-badge", labels[plan.status] || plan.status),
  );
  card.append(heading, node("p", "room-plan-objective", plan.objective || "Untitled goal"));
  if (plan.peer?.name) card.append(node("small", "room-plan-peer", `Paired worker · ${plan.peer.name}`));
  const connectorSteps = plan.steps.filter((step) => step.target === "connector");
  if (plan.steps.some((step) => step.target !== "connector" && step.instruction.length > 180)) {
    const exact = node("details", "room-plan-exact");
    exact.open = instructionsOpen;
    exact.append(node("summary", "", "Read full instructions"));
    for (const [index, step] of plan.steps.entries()) {
      const item = node("div", "room-plan-exact-step");
      item.append(
        node(
          "strong",
          "",
          `${index + 1}. ${step.agentName || step.agentId || "Room agent"} · ${destinationLabel(plan, step)}`,
        ),
        node("p", "", step.instruction),
      );
      exact.append(item);
    }
    card.append(exact);
  }

  const table = node("div", "room-plan-table");
  appendOrderedTable(table, payloadTable(plan));
  card.append(table);

  const actions = node("div", "room-plan-actions");
  const canEdit = plan.status === "proposed";
  if (canEdit && !editing)
    actions.append(
      button("Edit plan", "btn", () => {
        view.draft = {
          objective: plan.objective,
          sourceKeys: (plan.sources || []).map((source) => source.key),
          steps: plan.steps.map((step) => ({ ...step, action: step.action ? { ...step.action } : null })),
        };
        view.editing = true;
        render(card, message);
      }),
    );
  if (canEdit && !editing)
    actions.append(
      button("Approve plan", "btn primary", async () => {
        await call(view, "approve", {
          conversationId: view.conversationId,
          id: plan.id,
          revision: plan.revision,
        });
      }),
    );
  // Always allow: approve this plan and future plans in this room. Connector steps still stop for review.
  if (canEdit && !editing && plan.roomId && typeof view.app.approvalRules === "function")
    actions.append(
      button("Approve and always allow in this room", "btn", async () => {
        try {
          await view.app.approvalRules("add", { type: "room-plan", effect: "allow", roomId: plan.roomId, label: "Plans in this room" });
        } catch (e) {
          view.notice.textContent = e.message;
          return;
        }
        await call(view, "approve", { conversationId: view.conversationId, id: plan.id, revision: plan.revision });
      }),
    );
  if (canEdit && !editing)
    actions.append(
      button("Decline plan", "btn", async () => {
        await call(view, "decline", {
          conversationId: view.conversationId,
          id: plan.id,
          revision: plan.revision,
        });
      }),
    );
  if (["approved", "running"].includes(plan.status) && !editing)
    actions.append(
      button("Stop", "btn", async () => {
        await call(view, "stop", {
          conversationId: view.conversationId,
          id: plan.id,
          revision: plan.revision,
        });
      }),
    );
  if (editing) {
    const editor = node("div", "room-plan-editor");
    const objective = node("textarea", "room-plan-objective-input");
    objective.value = currentDraft.objective;
    objective.maxLength = 6000;
    objective.setAttribute("aria-label", "Plan objective");
    const objectiveLabel = node("label", "field", "Plan objective");
    objective.addEventListener("input", () => {
      currentDraft.objective = objective.value;
    });
    objectiveLabel.append(objective);
    editor.append(objectiveLabel);
    const list = node("div", "room-plan-step-editor");
    const agents = Array.isArray(plan.roster)
      ? plan.roster
      : Array.isArray(plan.agents)
        ? plan.agents
        : Array.isArray(message.agents)
          ? message.agents
          : [];
    currentDraft.steps.forEach((step, index) => {
      const row = node("div", "room-plan-step-row");
      const instruction = node("textarea", "room-plan-instruction");
      instruction.value = step.instruction;
      instruction.maxLength = 4000;
      instruction.setAttribute("aria-label", `Step ${index + 1} instruction`);
      const owner = document.createElement("select");
      owner.className = "room-plan-owner";
      owner.setAttribute("aria-label", `Step ${index + 1} owner`);
      for (const agent of agents) {
        const option = node("option", "", agent.name || agent.id);
        option.value = agent.id;
        owner.append(option);
      }
      if (!agents.some((agent) => agent.id === step.agentId)) {
        const option = node("option", "", step.agentName || step.agentId || "Choose an agent");
        option.value = step.agentId || "";
        owner.append(option);
      }
      owner.value = step.agentId || "";
      const target = document.createElement("select");
      target.setAttribute("aria-label", `Step ${index + 1} destination`);
      ["local", ...(plan.peer ? ["blackbox"] : []), ...(plan.sources?.length ? ["connector"] : [])].forEach(
        (value) => {
          const option = node(
            "option",
            "",
            value === "blackbox"
              ? "Blackbox Prime"
              : value === "connector"
                ? "GitHub, Gmail or Notion"
                : "Local agent",
          );
          option.value = value;
          target.append(option);
        },
      );
      target.value = step.target;
      instruction.addEventListener("input", () => {
        step.instruction = instruction.value;
      });
      owner.addEventListener("input", () => {
        step.agentId = owner.value;
      });
      target.addEventListener("change", () => {
        step.target = target.value;
        if (step.target === "connector")
          step.action ??= { sourceKey: plan.sources[0].key, body: step.instruction };
        render(card, message);
      });
      const up = button("↑", "btn room-plan-move", () => {
        if (index)
          [currentDraft.steps[index - 1], currentDraft.steps[index]] = [
            currentDraft.steps[index],
            currentDraft.steps[index - 1],
          ];
        render(card, message);
      });
      const down = button("↓", "btn room-plan-move", () => {
        if (index < currentDraft.steps.length - 1)
          [currentDraft.steps[index + 1], currentDraft.steps[index]] = [
            currentDraft.steps[index],
            currentDraft.steps[index + 1],
          ];
        render(card, message);
      });
      up.disabled = index === 0;
      down.disabled = index === currentDraft.steps.length - 1;
      up.title = `Move step ${index + 1} up`;
      down.title = `Move step ${index + 1} down`;
      row.append(
        node("span", "room-plan-step-number", String(index + 1)),
        step.target === "connector" ? node("span", "room-plan-editor-kind", "Connector action") : instruction,
        owner,
        target,
        up,
        down,
        button("Remove", "btn", () => {
          currentDraft.steps.splice(index, 1);
          render(card, message);
        }),
      );
      if (step.target === "connector")
        row.append(draftFields(step.action, plan.sources, `Step ${index + 1} `));
      list.append(row);
    });
    editor.append(
      list,
      button("Add step", "btn", () => {
        if (currentDraft.steps.length < 6)
          currentDraft.steps.push({
            id: `draft-${Date.now()}`,
            instruction: "",
            agentId: agents[0]?.id || "",
            target: "local",
            status: "pending",
          });
        render(card, message);
      }),
    );
    const save = button("Save edits", "btn primary", async () => {
      currentDraft.objective = objective.value.trim();
      await call(view, "edit", {
        conversationId: view.conversationId,
        id: plan.id,
        revision: plan.revision,
        objective: currentDraft.objective,
        sourceKeys: currentDraft.sourceKeys || [],
        steps: currentDraft.steps.map((step) =>
          step.target === "connector" && !step.instruction.trim()
            ? {
                ...step,
                instruction:
                  verb[plan.sources.find((s) => s.key === step.action.sourceKey)?.provider] ||
                  "Connector action",
              }
            : step,
        ),
      });
    });
    const cancel = button("Cancel editing", "btn", () => {
      view.draft = null;
      view.editing = false;
      view.signature = "";
      render(card, message);
    });
    actions.append(save, cancel);
    card.append(editor);
  }
  if (actions.childElementCount) card.append(actions);
  if (!editing)
    for (const step of connectorSteps) appendConnector(card, view, plan, step, plan.steps.indexOf(step));
  const receipts = node("details", "room-plan-receipts");
  receipts.open = receiptsOpen;
  receipts.append(node("summary", "", `Receipts (${plan.receipts?.length || 0})`));
  const list = node("ol");
  for (const receipt of plan.receipts || [])
    list.append(
      node(
        "li",
        "",
        `${new Date(receipt.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ${receipt.description || receipt.stage}`,
      ),
    );
  receipts.append(list);
  card.append(receipts);
  if (plan.steps.some((step) => step.result)) {
    const results = node("div", "room-plan-results");
    for (const step of plan.steps.filter((step) => step.result)) {
      results.append(
        node("h4", "", `${step.agentName || step.agentId || "Agent"} · ${destinationLabel(plan, step)}`),
      );
      appendIntelligentAnswer(results, step.result, { role: "delegated" });
    }
    card.append(results);
  }
  for (const step of plan.steps.filter(
    (step) =>
      step.target === "blackbox" &&
      (step.receiptPending || step.receiptSyncedAt || step.receiptUnavailableAt),
  )) {
    const detail = step.receiptSyncedAt
      ? "Peer acknowledged delivery"
      : step.receiptUnavailableAt
        ? "Peer record expired"
        : "Awaiting peer acknowledgement";
    card.append(node("small", "room-plan-peer", `Step ${plan.steps.indexOf(step) + 1} · ${detail}`));
  }
  card.append(view.notice);
}

async function call(view, action, payload) {
  try {
    const updated = await view.app.roomPlans(action, payload);
    const nextPlan = updated?.plan || (updated?.id === view.message.plan.id ? updated : null);
    view.editing = false;
    view.actionEditor = null;
    view.draft = null;
    view.signature = "";
    view.notice.textContent = "";
    if (nextPlan) {
      view.message.plan = nextPlan;
      render(view.card, view.message);
    }
  } catch (error) {
    view.notice.textContent = error.message;
  }
}

export function appendRoomPlan(article, app, conversationId, message) {
  article.classList.add("room-plan-turn");
  const view = {
    app,
    conversationId,
    message,
    card: article,
    editing: false,
    signature: "",
    notice: node("p", "status"),
    actionEditor: null,
  };
  cards.set(article, view);
  render(article, message);
}

export function refreshRoomPlans(thread, messages) {
  const byId = new Map(
    messages
      .filter((message) => message.kind === "room-plan" && message.plan)
      .map((message) => [message.plan.id, message]),
  );
  for (const card of thread.querySelectorAll(".room-plan-turn[data-plan-id]")) {
    const message = byId.get(card.dataset.planId);
    const view = cards.get(card);
    if (message && view) {
      if (
        view.editing &&
        message.plan.revision === view.message.plan.revision &&
        message.plan.status === "proposed"
      )
        continue;
      view.editing = false;
      view.message = message;
      render(card, message);
    }
  }
}

export function mountPlanPrompt(buttonHost, app, conversationId, roomId) {
  const details = node("details", "room-plan-prompt");
  details.append(node("summary", "", "Plan a goal"));
  const form = document.createElement("form");
  form.className = "room-plan-prompt-form";
  const objective = node("textarea");
  objective.rows = 2;
  objective.required = true;
  objective.maxLength = 6000;
  objective.placeholder = "What should the room accomplish?";
  objective.setAttribute("aria-label", "Goal to plan");
  const status = node("p", "status");
  const sourceHost = node("fieldset", "room-plan-source-picker");
  sourceHost.hidden = true;
  sourceHost.append(node("legend", "", "Optional work sources"));
  const sourceInputs = [];
  Promise.resolve(app.roomPlans("sources", { conversationId }))
    .then((sources) => {
      for (const source of Array.isArray(sources) ? sources : []) {
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = source.key;
        input.setAttribute("aria-label", `${providerLabel(source.provider)} · ${source.label}`);
        const label = node(
          "label",
          "room-plan-source-option",
          `${providerLabel(source.provider)} · ${source.label}`,
        );
        label.prepend(input);
        sourceHost.append(label);
        sourceInputs.push(input);
      }
      if (!sourceInputs.length)
        sourceHost.append(
          node(
            "small",
            "room-plan-peer",
            "Choose a repository, Gmail thread or Notion page in a repository conversation to use it here.",
          ),
        );
      sourceHost.hidden = false;
    })
    .catch(() => {
      sourceHost.hidden = false;
      sourceHost.append(
        node("small", "room-plan-peer", "Work sources are unavailable. Reopen the room to refresh them."),
      );
    });
  const submit = button("Ask agents to plan", "btn primary", async () => {
    submit.disabled = true;
    status.textContent = "Agents are assigning the work…";
    try {
      await app.roomPlans("propose", {
        conversationId,
        roomId,
        objective: objective.value.trim(),
        sourceKeys: sourceInputs.filter((input) => input.checked).map((input) => input.value),
      });
      objective.value = "";
      for (const input of sourceInputs) input.checked = false;
      details.open = false;
      status.textContent = "Plan proposed in chat.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!submit.disabled) submit.click();
  });
  form.append(node("label", "field", "Goal to plan"), objective, sourceHost, submit, status);
  form.firstChild.append(objective);
  details.append(form);
  buttonHost.append(details);
}
