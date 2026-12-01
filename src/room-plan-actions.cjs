"use strict";
const { createHash, randomUUID } = require("node:crypto");
const { sourceCatalog } = require("./room-skill-sources.cjs");
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const previewLifetime = 15 * 60 * 1000;

function listPlanSources(state) {
  return sourceCatalog(state).map(({ key, provider, label }) => ({ key, provider, label }));
}
function selectPlanSources(state, keys = []) {
  if (!Array.isArray(keys) || keys.length > 12 || new Set(keys).size !== keys.length)
    throw Error("Choose up to twelve distinct sources for this plan.");
  const available = listPlanSources(state);
  return keys.map((key) => {
    const selected = available.find((s) => s.key === key);
    if (!selected) throw Error("A selected source is no longer available. Choose its replacement.");
    return selected;
  });
}
function actionDraft(input, sources) {
  const source = sources.find((s) => s.key === input?.sourceKey);
  if (!source) throw Error("Choose a destination you selected for this plan.");
  if (
    typeof input.body !== "string" ||
    !input.body.trim() ||
    input.body.length > 12000 ||
    input.body.includes("\0")
  )
    throw Error("Enter message or change text of 1 to 12,000 characters.");
  const draft = { sourceKey: source.key, body: input.body };
  if (source.provider === "gmail") {
    const to = input.to ?? "";
    if (typeof to !== "string" || to.length > 254 || /[\r\n]/.test(to))
      throw Error("Enter one recipient email address.");
    draft.to = to.trim();
  }
  if (
    source.provider === "github" &&
    input.number !== undefined &&
    input.number !== null &&
    input.number !== ""
  ) {
    if (
      !/^\d+$/.test(String(input.number)) ||
      !Number.isSafeInteger(Number(input.number)) ||
      Number(input.number) < 1
    )
      throw Error("Enter a positive issue or pull request number.");
    draft.number = Number(input.number);
  }
  return draft;
}
function destination(state, plan, key) {
  if (!plan.sources?.some((s) => s.key === key))
    throw Error("This destination was not selected for the plan.");
  const chosen = sourceCatalog(state).find((s) => s.key === key);
  if (!chosen)
    throw Error("This source was removed or reconnected. Start a new plan with the current source.");
  const parent = state.conversations.find((c) => c.id === chosen.conversationId);
  return {
    provider: chosen.provider,
    githubRepo: parent.githubRepo,
    source: {
      provider: chosen.provider,
      id: chosen.sourceId,
      accountKey: chosen.accountKey,
      title: chosen.label,
      url: chosen.url,
    },
  };
}
function previewSeal(plan, step, preview) {
  return digest([plan.approvedDigest, step.id, step.action, preview.id, preview.expires, preview.operation]);
}

// The provider rechecks its current account and target before calling reserve immediately before the write.
function createPlanActions({
  read,
  write,
  validApproval,
  providers,
  finishStep,
  fail,
  note,
  now,
  closed,
  wake,
}) {
  const locks = new Set();
  const stamp = () => new Date(now()).toISOString();
  function awaiting(plan, context, input) {
    if (closed()) throw Error("The workspace is closing.");
    validApproval(plan, context);
    const step = plan.steps.find((s) => s.id === input.stepId);
    if (
      input.revision !== plan.approvedRevision ||
      plan.status !== "running" ||
      step?.target !== "connector" ||
      step.status !== "awaiting-approval" ||
      step.delivery ||
      plan.steps.find((s) => s.status !== "completed")?.id !== step.id
    )
      throw Error("This action is no longer awaiting approval. Review the current plan.");
    return step;
  }
  function reviewed(plan, context, input) {
    const step = awaiting(plan, context, input),
      q = step.preview;
    if (!q || q.id !== input.previewId || q.expires <= now() || q.seal !== previewSeal(plan, step, q))
      throw Error("This preview changed or expired. Review a fresh preview.");
    destination(context.state, plan, step.action.sourceKey);
    return { step, q };
  }
  async function rpc(action, input) {
    const { conversationId, id, stepId } = input;
    const { plan, context } = read(conversationId, id);
    const original = awaiting(plan, context, input);
    if (locks.has(stepId)) throw Error("This action is already being processed.");
    locks.add(stepId);
    try {
      if (action === "previewAction") {
        const prior = input.previousPreviewId ?? null;
        const checkPrior = (s) => {
          if ((s.preview?.id ?? null) !== prior)
            throw Error("The preview changed. Review the current action.");
        };
        checkPrior(original);
        const draft = actionDraft(input.action, plan.sources);
        const target = destination(context.state, plan, draft.sourceKey);
        if (target.provider === "github" && !draft.number)
          throw Error("Enter the issue or pull request number.");
        const operation = await providers.prepare({
          ...target,
          body: draft.body,
          number: draft.number,
          to: draft.to,
        });
        return write(conversationId, id, (p, ctx) => {
          const s = awaiting(p, ctx, input);
          checkPrior(s);
          destination(ctx.state, p, draft.sourceKey);
          s.action = draft;
          const q = { id: randomUUID(), expires: now() + previewLifetime, operation };
          q.seal = previewSeal(p, s, q);
          s.preview = q;
          note(
            p,
            "action-previewed",
            "Prepared the exact " + operation.provider + " " + operation.action + " for review.",
            s,
          );
        });
      }

      const { q } = reviewed(plan, context, input);
      let reserved = false,
        status = "confirmed",
        result;
      const reserve = () => {
        if (reserved) throw Error("This action was already submitted.");
        write(conversationId, id, (p, ctx) => {
          const { step, q: live } = reviewed(p, ctx, input);
          step.status = "sending";
          step.delivery = {
            id: live.id,
            status: "sending",
            operation: live.operation,
            approvedAt: stamp(),
            revision: p.revision,
          };
          delete step.preview;
          note(
            p,
            "action-approved",
            "You approved this exact " + live.operation.provider + " " + live.operation.action + ".",
            step,
          );
        });
        reserved = true;
      };
      try {
        result = await providers.dispatch(q.operation, reserve);
        if (!reserved) throw Error("The provider did not reserve the reviewed action.");
        if (!result?.remoteId) throw Error("The provider did not return a receipt.");
      } catch (error) {
        if (!reserved) {
          if (!closed())
            write(conversationId, id, (p) => {
              const s = p.steps.find((s) => s.id === stepId);
              if (s?.preview?.id === q.id) {
                delete s.preview;
                note(p, "preview-invalidated", "Prepare a new preview before submitting.", s);
              }
            });
          throw error;
        }
        status = error.definitelyRejected === true ? "rejected" : "unconfirmed";
      }
      if (closed()) throw Error("Reopen the room to check the delivery receipt.");
      const updated = write(conversationId, id, (p) => {
        const s = p.steps.find((s) => s.id === stepId),
          receipt = s?.delivery;
        if (receipt?.id !== q.id || receipt.status !== "sending")
          throw Error("Check the stored receipt before sending again.");
        Object.assign(receipt, { status, finished: stamp() });
        if (status === "confirmed") {
          receipt.remoteId = String(result.remoteId);
          if (result.url) receipt.url = result.url;
          note(p, "action-confirmed", "Confirmed by " + q.operation.provider + " · " + receipt.remoteId, s);
          finishStep(
            p,
            s,
            q.operation.provider +
              " confirmed " +
              q.operation.action +
              " at " +
              q.operation.targetLabel +
              ". Receipt " +
              receipt.remoteId +
              ".",
          );
        } else {
          fail(
            p,
            s,
            status === "unconfirmed"
              ? "Delivery unconfirmed. Check the destination before taking further action."
              : "The provider rejected this action.",
          );
        }
      });
      wake();
      return updated;
    } finally {
      locks.delete(stepId);
    }
  }
  return rpc;
}
module.exports = { listPlanSources, selectPlanSources, actionDraft, createPlanActions };
