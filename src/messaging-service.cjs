"use strict";
const { PROVIDERS } = require("./providers.cjs");
const { createMessagingGateways } = require("./messaging-gateways.cjs");
const { createMessagingReplies, syncMessagingReceipts, resolveMessagingModel, validateReplyModel } = require("./messaging-replies.cjs");

function createMessagingService({ getState, readState = pick => pick(getState()), updateState, encrypt, decrypt, localRunner, providers, notify = () => {}, adapters, now }) {
  const store = { getState, readState, updateState }, sync = () => syncMessagingReceipts({ ...store, notify });
  const reply = createMessagingReplies({ ...store, notify,
    runnerFor: async (signal, selected, _admissionKind = "background", options = {}) => {
      const model = validateReplyModel(selected);
      if (Object.hasOwn(PROVIDERS, model.provider)) return { model:model.model,
        complete:(messages, completionSignal = signal) => providers.complete({ provider:model.provider, model:model.model, messages, signal:completionSignal }) };
      // forAgent=false: direct completion only, no Prime/Pi tools or routing.
      // Explicit model + resourceFallback=false: no silent provider/model move.
      return localRunner(signal, false, model, "background", options);
    },
  });
  const gateways = createMessagingGateways({ ...store, getState:() => ({messagingGateways:readState(s=>s.messagingGateways)}), encrypt, decrypt, adapters, now, send:reply, onLedgerChange:sync });
  async function rpc(action, input = {}) {
    if (!["snapshot","enable","stop","reconcile","poll","tick"].includes(action)) throw Error("Unknown messaging action.");
    if (action === "snapshot") {
      const snapshot = await gateways.rpc(action, input), agentModels = {};
      const state=readState(s=>({personalAgents:s.personalAgents,settings:s.settings,modelLibrary:s.modelLibrary}));
      for (const agent of state.personalAgents?.agents || []) {
        try { agentModels[agent.id] = { model:resolveMessagingModel(state, agent.id) }; }
        catch (error) { agentModels[agent.id] = { error:error.message }; }
      }
      return { ...snapshot, agentModels };
    }
    if (action === "enable") {
      const model = resolveMessagingModel(readState(s=>({personalAgents:s.personalAgents,settings:s.settings,modelLibrary:s.modelLibrary})), input.agentId);
      if (JSON.stringify(input.replyModel) !== JSON.stringify(model)) throw Error("The reply model changed. Refresh and confirm its destination before enabling.");
      input = { ...input, replyModel:model };
    }
    try { return await gateways.rpc(action, input); }
    finally { sync(); }
  }
  return { rpc, start:async () => { await gateways.rpc("recover"); sync(); }, close:() => gateways.close() };
}
module.exports = { createMessagingService };
