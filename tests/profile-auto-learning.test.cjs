"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUserProfile } = require("../src/user-profile.cjs");
const { createProfileSetup, validLink, APPS_PROMPT } = require("../src/profile-setup.cjs");

const T0 = Date.parse("2026-11-29T10:00:00Z");
function harness(initial = {}) {
  let state = { connections: { records: [] }, conversations: [], ...structuredClone(initial) };
  let clock = T0;
  const calls = [];
  const api = createUserProfile({
    getState: () => structuredClone(state),
    updateState: (fn) => { const next = structuredClone(state); const r = fn(next); state = next; return r; },
    now: () => clock,
    runner: async () => ({ complete: async (messages) => {
      calls.push(messages);
      const refs = [...messages[1].content.matchAll(/"ref":"([^"]+)"/g)].map((m) => m[1]);
      return JSON.stringify({ facts: refs.map((r) => ({ text: "Learned from " + r, confidence: "medium", sourceRefs: [r] })) });
    } }),
  });
  return { api, calls, set clock(v) { clock = v; }, get state() { return state; }, set: (fn) => { const n = structuredClone(state); fn(n); state = n; } };
}
const rec = (id, at, text = "Work notes about release planning for " + id) => ({ id, title: id, kind: "account-read", observedAt: new Date(at).toISOString(), provenance: { provider: "gmail" }, data: { excerpt: text } });

test("automatic mode learns new sources once they settle, newest first, six per refresh", async () => {
  const h = harness({ connections: { records: Array.from({ length: 8 }, (_, i) => rec("r" + i, T0 - 600000 + i * 1000)) } });
  const on = await h.api("configure", { expectedRevision: 0, consent: true, auto: true });
  assert.equal(on.auto, true);
  const first = await h.api("tick", {});
  assert.equal(first.read, 6);
  assert.equal(first.deferred, 2);
  const facts = (await h.api("snapshot")).facts.map((f) => f.text);
  assert.ok(facts.includes("Learned from connection:r7") && !facts.includes("Learned from connection:r0"), "newest first");
  const second = await h.api("tick", {});
  assert.equal(second.read, 2, "the deferred sources come next");
  assert.deepEqual(await h.api("tick", {}), { changed: false });
  // A source that just arrived waits a minute.
  h.set((s) => s.connections.records.push(rec("new", T0 - 10000)));
  assert.deepEqual(await h.api("tick", {}), { changed: false });
  h.clock = T0 + 60000;
  assert.equal((await h.api("tick", {})).read, 1);
  // A manual (forced) refresh does not wait.
  h.set((s) => s.connections.records.push(rec("fresh", T0 + 59000)));
  assert.equal((await h.api("tick", { force: true })).read, 1);
});

test("meeting notes are a learning source, and turning learning off clears it", async () => {
  const h = harness({ meetings: { items: [{ id: "m1", status: "ready", startedAt: new Date(T0 - 900000).toISOString(), notesAt: new Date(T0 - 300000).toISOString(),
    notes: { title: "Release sync", summary: "Agreed to ship 0.19 on Thursday.", topics: [], decisions: ["Ship Thursday"], actionItems: [{ owner: "Sam", task: "Sign installer" }] } }] } });
  const cat = await h.api("catalog");
  assert.equal(cat[0].ref, "meeting:m1");
  assert.equal(cat[0].provider, "meeting");
  const on = await h.api("configure", { expectedRevision: 0, consent: true, auto: true });
  await h.api("tick", {});
  assert.match(h.calls[0][1].content, /Ship Thursday/);
  const off = await h.api("configure", { expectedRevision: (await h.api("snapshot")).revision, consent: false });
  assert.equal(off.auto, false);
  assert.equal(off.facts.length, 0);
  assert.ok(on.revision < off.revision);
});

test("links and files added during setup wait for consent", async () => {
  const h = harness();
  const added = await h.api("addSource", { kind: "link", title: "My site", text: "Portfolio of shipped desktop apps and agent tooling projects." });
  assert.equal(added.needsConsent, true);
  assert.match(added.ref, /^connection:/);
  assert.equal(h.state.connections.records[0].provenance.provider, "link");
});

function setupHarness({ connected = [], profile } = {}) {
  let state = { setupComplete: true, conversations: [{ id: "prime-chat", messages: [] }], connections: { records: [] } };
  const posted = [], reads = [], profileCalls = [];
  const updateState = (fn) => { const n = structuredClone(state); const r = fn(n); state = n; return r; };
  const setup = createProfileSetup({
    getState: () => structuredClone(state), updateState,
    openPrime: async () => ({ id: "prime", name: "Prime", conversationId: "prime-chat" }),
    connectedApps: async () => connected,
    readApp: async (id) => { reads.push(id); },
    fetchPage: async (url) => ({ url, title: "Sam's site", text: "Sam builds local-first agent software and ships desktop releases." }),
    userProfile: profile || (async (a, p) => { profileCalls.push([a, p]); if (a === "addSource") return { ref: "connection:x" + profileCalls.length, title: p.title, needsConsent: true }; if (a === "snapshot") return { revision: 0 }; if (a === "configure") return { revision: 1, auto: p.auto }; if (a === "refresh") return { revision: 2, background: { text: "x" }, facts: [1, 2], entities: [1], timeline: [] }; }),
    notify: (id) => posted.push(id),
  });
  return { setup, reads, profileCalls, get state() { return state; }, messages: () => state.conversations[0].messages };
}

test("Prime opens with Linger's apps card, then the sources card, then builds the profile", async () => {
  const h = setupHarness({ connected: [{ id: "gmail", label: "Gmail" }] });
  assert.equal(await h.setup.ensure(), true);
  assert.equal(await h.setup.ensure(), false, "posted once");
  assert.equal(h.messages()[0].content, APPS_PROMPT);
  assert.equal(h.messages()[0].setup, "apps");
  await h.setup.rpc("apps", { decision: "done" });
  assert.equal(h.messages()[0].setupResult, "Connected");
  assert.equal(h.messages()[1].content, "Got it.");
  assert.equal(h.messages()[2].setup, "sources");
  await assert.rejects(h.setup.rpc("addLink", { url: "javascript:alert(1)" }), /web address/);
  const st = await h.setup.rpc("addLink", { url: "https://sam.example.com" });
  assert.equal(st.links[0].title, "Sam's site");
  assert.equal(h.profileCalls[0][1].learn, false);
  await h.setup.rpc("sources", { decision: "done" });
  assert.equal(h.messages()[2].setupResult, "That's all");
  assert.match(h.messages()[3].content, /starting your profile from Gmail and your link/);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.reads, ["gmail"]);
  assert.deepEqual(h.profileCalls.slice(1).map((c) => c[0]), ["snapshot", "configure", "refresh"]);
  assert.equal(h.profileCalls[2][1].auto, true);
  assert.equal(h.messages().at(-1).kind, "profile-ready");
  assert.match(h.messages().at(-1).content, /2 facts.*1 wiki page/);
});

test("sharing nothing ends setup without learning", async () => {
  const h = setupHarness();
  await h.setup.ensure();
  await h.setup.rpc("apps", { decision: "skipped" });
  assert.equal(h.messages()[1].content, "No problem.");
  await h.setup.rpc("sources", { decision: "skipped" });
  assert.match(h.messages().at(-1).content, /get to know you as we talk/);
  assert.equal(h.profileCalls.length, 0);
  await assert.rejects(h.setup.rpc("apps", { decision: "done" }), /already answered/);
});

test("link validation", () => {
  assert.equal(validLink("https://a.example/x"), true);
  assert.equal(validLink("ftp://a.example"), false);
  assert.equal(validLink("https://a b"), false);
});
