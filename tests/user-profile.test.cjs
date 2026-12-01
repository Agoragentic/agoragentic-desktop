"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUserProfile } = require("../src/user-profile.cjs");

function harness(initial = {}, output = { facts: [{ text: "Prefers concise project updates.", confidence: "high", sourceRefs: ["connection:r1"] }] }) {
  let state = { connections: { records: [] }, ...structuredClone(initial) };
  const calls = [];
  const api = createUserProfile({
    getState: () => structuredClone(state),
    updateState: (fn) => { const next = structuredClone(state); fn(next); state = next; },
    runner: async () => ({ complete: async (messages) => { calls.push(messages); return JSON.stringify(output); } }),
  });
  return { api, calls, get state() { return state; } };
}
const record = { id: "r1", title: "GitHub updates", kind: "account-read", observedAt: "2026-01-01", provenance: { provider: "github" }, data: { excerpt: "Project updates and release planning." } };

test("requires consent and preserves source attribution", async () => {
  const h = harness({ connections: { records: [record] } });
  await assert.rejects(h.api("refresh", { expectedRevision: 0, sources: ["connection:r1"] }), /Enable profile learning/);
  const configured = await h.api("configure", { expectedRevision: 0, consent: true, sources: ["connection:r1"] });
  const out = await h.api("refresh", { expectedRevision: configured.revision, sources: ["connection:r1"] });
  assert.equal(out.status, "ready");
  assert.equal(out.facts[0].sourceRefs[0], "connection:r1");
  assert.equal(h.calls.length, 2, "one pass for facts, one for background, timeline and wiki");
  assert.match(h.calls[1][0].content, /"timeline"/);
  assert.match(h.calls[0][1].content, /Approved sources/);
});

test("rejects stale writes and supports correction and forgetting", async () => {
  const h = harness({ connections: { records: [record] } });
  const c = await h.api("configure", { expectedRevision: 0, consent: true });
  const out = await h.api("refresh", { expectedRevision: c.revision, sources: ["connection:r1"] });
  await assert.rejects(h.api("correct", { expectedRevision: c.revision, factId: out.facts[0].id, text: "Wrong" }), /Profile changed/);
  const fixed = await h.api("correct", { expectedRevision: out.revision, factId: out.facts[0].id, text: "Prefers brief updates." });
  assert.equal(fixed.facts[0].corrected, true);
  const forgotten = await h.api("forget", { expectedRevision: fixed.revision, factId: fixed.facts[0].id });
  assert.equal(forgotten.facts.length, 0);
});

test("does not accept model facts without approved references", async () => {
  const h = harness({ connections: { records: [record] }, userProfile: { revision: 0, consent: true } }, { facts: [{ text: "Unsupported", confidence: "high", sourceRefs: ["connection:other"] }] });
  const out = await h.api("refresh", { expectedRevision: 0, sources: ["connection:r1"] });
  assert.equal(out.facts.length, 0);
});

test("uses richer evidence transiently without persisting it", async () => {
  let seen = "";
  let state = { composio:{connections:[{provider:"github",id:"acct-1",status:"ACTIVE"}]},connections: { records: [{ ...record, provenance: { provider: "github", accountId: "acct-1" } }] } };
  const api = createUserProfile({
    getState: () => structuredClone(state),
    updateState: (fn) => { const next = structuredClone(state); fn(next); state = next; },
    runner: async () => ({ complete: async (messages) => { seen = messages[1].content; return JSON.stringify({ facts: [{ text: "Owns releases.", confidence: "high", sourceRefs: ["connection:r1"] }] }); } }),
    readEvidence: async (source) => "Private raw evidence for " + source.accountId,
  });
  const c = await api("configure", { expectedRevision: 0, consent: true });
  await api("refresh", { expectedRevision: c.revision, sources: ["connection:r1"] });
  assert.match(seen, /Private raw evidence/);
  assert.doesNotMatch(JSON.stringify(state), /Private raw evidence/);
});

