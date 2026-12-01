"use strict";
const crypto = require("node:crypto");
const accountKey = (id) => crypto.createHash("sha256").update("desktop-sharing:"+id).digest("hex");
function createDelegationPolicy({ getState, updateState }) {
  const read = () => getState().delegationPolicy || { connectionReports: {} };
  const snapshot = () => ({ connectionReports: { ...(read().connectionReports || {}) } });
  function setConnectionSharing(accountId, enabled) {
    const id = String(accountId || "").trim().slice(0, 200);
    if (!id) throw new Error("Account identifier is required.");
    updateState((state) => {
      state.delegationPolicy ??= { connectionReports: {} };
      state.delegationPolicy.connectionReports ??= {};
      state.delegationPolicy.connectionReports[accountKey(id)] = enabled === true;
    });
    return snapshot();
  }
  return { snapshot, setConnectionSharing, allows: (accountId) => Boolean(accountId && read().connectionReports?.[accountKey(accountId)] === true) };
}
module.exports = { createDelegationPolicy,accountKey };
