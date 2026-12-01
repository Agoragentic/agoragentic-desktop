"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDelegationPolicy } = require("../src/delegation-policy.cjs");

test("connection reports are personal-only until explicitly enabled", () => {
  let state = {};
  const policy = createDelegationPolicy({
    getState: () => structuredClone(state),
    updateState: (fn) => {
      const next = structuredClone(state);
      fn(next);
      state = next;
    },
  });
  assert.equal(policy.allows("acct-1"), false);
  policy.setConnectionSharing("acct-1", true);
  assert.equal(policy.allows("acct-1"), true);
  assert.equal(policy.allows("acct-2"), false);
  policy.setConnectionSharing("acct-1", false);
  assert.equal(policy.allows("acct-1"), false);
});
