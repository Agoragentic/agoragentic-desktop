"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUserProfile } = require("../src/user-profile.cjs");

test("Add to your profile stores a pasted AI summary as a source and learns from it when learning is on", async () => {
  let s = { connections: { records: [] }, composio: { connections: [] } };
  const calls = [];
  const rpc = createUserProfile({
    getState: () => structuredClone(s), updateState: (fn) => { const n = structuredClone(s); const r = fn(n); s = n; return r; },
    runner: async () => ({ complete: async (messages) => { calls.push(messages[1].content); return calls.length === 1 ? '{"facts":[{"text":"Builds desktop agent software","confidence":"medium","sourceRefs":["' + JSON.parse(messages[1].content.slice(messages[1].content.indexOf("["))).at?.(0)?.ref + '"]}]}' : "{}"; } }),
  });
  await assert.rejects(rpc("addSource", { kind: "ai", text: "too short" }), /too short/);
  const first = await rpc("addSource", { kind: "ai", text: "The user is a founder building Agoragentic, an AI agent marketplace and desktop app." });
  assert.equal(first.needsConsent, true, "nothing is learned until profile learning is on");
  assert.equal(s.connections.records[0].provenance.provider, "ai-summary");
  assert.equal(s.connections.records[0].title, "Summary from another AI");
  const catalog = await rpc("catalog");
  assert.equal(catalog.length, 1);
  assert.equal(catalog[0].ref, first.ref);
});
