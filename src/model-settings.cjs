"use strict";
// Call after validating the provider/model and encrypting any changed token.
function saveModelSettings(store, choice, credential) {
  store.updateState((state) => {
    const { runtime, effort, ...preferences } = state.settings;
    state.settings = { ...preferences, ...choice };
    if (credential !== undefined) state.marketCredential = credential;
  });
}
module.exports = { saveModelSettings };
