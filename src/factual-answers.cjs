"use strict";

// Only a closed status vocabulary permits case changes or one final period.
// Names, field values and source identifiers otherwise require exact text.
const status = /^(?:not )?(?:approved|rejected|paid|unpaid|valid|invalid|blocked|unblocked|open|closed|pending|unknown)\.?$/i;
function matches(output, expected) {
  if (status.test(expected) && status.test(output))
    return output.replace(/\.$/, "").toLowerCase() === expected.replace(/\.$/, "").toLowerCase();
  return output === expected;
}

// Room drafts can mix prose and labeled facts. Check the explicit fields
// against the approved draft. Do not infer ground truth from arbitrary prose.
const labels = new Map([
  ["owner", "owner"], ["assignee", "owner"],
  ["due", "due"], ["due date", "due"], ["deadline", "due"],
  ["status", "status"], ["payment", "payment"], ["paid", "payment"],
  ["settlement", "payment"], ["approval", "approval"], ["decision", "approval"],
  ["validity", "validity"], ["form status", "validity"],
  ["citation", "citation"], ["source", "citation"], ["sources", "citation"], ["evidence", "citation"],
]);
function parse(text) {
  if (typeof text !== "string" || !text.trim()) return { error: "empty" };
  const values = new Map();
  let prose = false;
  for (const line of text.split(/[\r\n\u2028\u2029]/u)) {
    const content = line.trim().replace(/^[-*•]\s+/u, "");
    if (!content) continue;
    const pair = /^(?:\*\*)?([a-z ]{1,32}?)(?:\*\*)?\s*:(?:\*\*)?\s*(.*)$/i.exec(content);
    let key = pair && labels.get(pair[1].trim().toLowerCase());
    let value = content;
    if (key) value = pair[2].trim();
    else if (status.test(content)) key = "status";
    else if (/^[A-Z]\d+$/.test(content)) key = "citation";
    else if (/^owner$/i.test(content)) key = "owner";
    else {
      prose = true;
      continue;
    }
    if (!value) return { error: "missing_" + key };
    if (values.has(key)) return { error: "duplicate_" + key };
    values.set(key, value);
  }
  return { values, prose };
}

function checkCriticalFacts(answer, approved) {
  const reference = parse(approved), actual = parse(answer);
  const fail = reason => ({ pass: false, reason });
  if (reference.error || actual.error) return fail(reference.error || actual.error);
  for (const [key, expected] of reference.values) {
    if (!actual.values.has(key)) return fail("missing_" + key);
    const value = actual.values.get(key);
    const exact = key === "owner" || key === "due" || key === "citation";
    if (exact ? value !== expected : !matches(value, expected)) return fail("mismatch_" + key);
  }
  for (const key of actual.values.keys()) {
    if (!reference.values.has(key)) return fail("unexpected_" + key);
  }
  if (!reference.prose && actual.prose) return fail("unexpected_text");
  return { pass: true, reason: null };
}

module.exports = { matches, checkCriticalFacts };
