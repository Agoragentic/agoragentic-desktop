"use strict";

// Filter the connection fields only. Never rewrite user-authored messages,
// active credentials in the live store or an existing backup.
const googleProviders = new Set(["google", "gmail", "googledrive", "googlecalendar", "googlemeet"]);
function googleRecord(row) {
  return [row?.provenance?.provider, row?.provider].some(p => googleProviders.has(String(p).toLowerCase())) ||
    [row?.provenance?.type, row?.type].some(t => String(t).toLowerCase() === "google-account");
}
function sanitizeWorkspaceForBackup(input) {
  let result = input;
  function replace(key, value) {
    if (result === input) result = { ...input };
    result[key] = value;
  }
  for (const field of ["accounts", "connectorKeys", "providerKeys"]) {
    const values = input[field];
    if (!values || typeof values !== "object") continue;
    const removed = Object.keys(values).filter(k => googleProviders.has(k.toLowerCase()));
    if (removed.length) {
      const copy = { ...values };
      for (const k of removed) delete copy[k];
      replace(field, copy);
    }
  }
  const records = input.connections?.records;
  if (Array.isArray(records) && records.some(googleRecord))
    replace("connections", { ...input.connections, records: records.filter(row => !googleRecord(row)) });
  return result;
}
module.exports = { sanitizeWorkspaceForBackup };
