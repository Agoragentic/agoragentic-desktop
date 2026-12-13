"use strict";
// Call after validating the provider/model and encrypting any changed token.
function saveModelSettings(store, choice, credential) {
  store.updateState((state) => {
    const { runtime, effort, ...preferences } = state.settings;
    require("./local-server-models.cjs").rememberServerModel(state, state.settings);
    state.settings = { ...preferences, ...choice };
    require("./local-server-models.cjs").rememberServerModel(state, state.settings);
    if (credential !== undefined) state.marketCredential = credential;
  });
}
module.exports = { saveModelSettings };
