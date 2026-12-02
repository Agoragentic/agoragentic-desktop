"use strict";

// The renderer cannot assert a successful test. Only the main-process reply test
// creates this proof, which is matched to the still-installed model on finish.
function activateTestedModel(state, proof) {
  if (proof.provider !== "library") return null;
  const item = state.modelLibrary?.models?.[proof.libraryId];
  if (!item || !proof.sha256 || item.sha256 !== proof.sha256 || item.path !== proof.path ||
      !Number.isFinite(Date.parse(proof.verifiedAt)) || !Number.isFinite(proof.replyMs) || proof.replyMs < 0)
    throw Error("The model changed after its test. Test it again before using it.");
  const receipt = { id: item.id, sha256: item.sha256, testedAt: proof.verifiedAt, replyMs: proof.replyMs,
    backend: proof.backend || "local", check: "real-reply" };
  item.testReceipt = receipt;
  state.workRouting = { enabled: true, model: { provider: "library", model: item.id }, verified: receipt };
  return receipt;
}
module.exports = { activateTestedModel };
