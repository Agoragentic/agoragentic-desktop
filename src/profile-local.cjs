"use strict";
const { createUserProfile } = require("./user-profile.cjs");

// Profile learning and proactive triage promise on-device processing.
// General work-model selections must not send their inputs to another destination.
const embedded = (choice) => choice && ["starter", "library"].includes(choice.provider);
function createEmbeddedBackgroundRunner({ store, localRunner }) {
  return async () => {
    const state = store.getState();
    const candidate = state.workModels?.background;
    const choice = embedded(candidate) ? candidate : embedded(state.settings) ? state.settings : { provider: "starter" };
    const backup = embedded(state.workModels?.backup) ? state.workModels.backup : null;
    return { complete: async (messages, signal) => {
      signal?.throwIfAborted();
      try {
        const model = await localRunner(signal, true, choice, "background");
        signal?.throwIfAborted();
        return await model.complete(messages, signal);
      } catch (error) {
        if (signal?.aborted || !backup) throw error;
        const model = await localRunner(signal, true, backup, "background");
        signal?.throwIfAborted();
        return model.complete(messages, signal);
      }
    } };
  };
}
function createLocalProfile({ store, localRunner, readEvidence, allowSource, now }) {
  return createUserProfile({ ...store, readEvidence, allowSource, now, runner: createEmbeddedBackgroundRunner({ store, localRunner }) });
}
module.exports = { createEmbeddedBackgroundRunner, createLocalProfile };
