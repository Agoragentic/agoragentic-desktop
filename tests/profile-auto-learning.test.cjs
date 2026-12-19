"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUserProfile, allowGooglePilotProfileSource } = require("../src/user-profile.cjs");
const { createProfileSetup, profileSetupConnectedApps, validLink, APPS_PROMPT } = require("../src/profile-setup.cjs");

const T0 = Date.parse("2026-11-29T10:00:00Z");
function harness(initial = {}, options = {}) {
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
    ...options,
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

test("pilot blocks historical Google records and facts from profile learning and chat context", async () => {
  const from = (id, provenance) => ({ ...rec(id, T0 - 600000, `private-canary-${id}`), provenance });
  const records = [
    from("manual", { type: "google-account" }),
    from("gmail", { type: "managed-account", provider: "gmail", accountId: "mail-account" }),
    from("calendar", { type: "managed-account", provider: "googlecalendar", accountId: "calendar-account" }),
    from("drive", { type: "managed-account", provider: "googledrive", accountId: "drive-account" }),
    from("local", { type: "user-provided", provider: "link" }),
  ];
  const approvedSources = records.map(record => ({
    ref: `connection:${record.id}`, provider: record.provenance.provider || record.kind, accountId: record.provenance.accountId,
  }));
  const h = harness({
    connections: { records },
    composio: { connections: approvedSources.filter(source => source.accountId).map(source => ({ id: source.accountId, provider: source.provider, status: "ACTIVE" })) },
    userProfile: { revision: 1, consent: true, auto: true, approvedSources, facts: records.map(record => ({ text: `old-fact-${record.id}`, sourceRefs: [`connection:${record.id}`] })) },
  }, {
    allowSource: allowGooglePilotProfileSource,
    readEvidence: async () => assert.fail("No provider evidence call should occur"),
  });
  assert.deepEqual((await h.api("catalog")).map(source => source.ref), ["connection:local"]);
  assert.deepEqual((await h.api("snapshot")).approvedSources.map(source => source.ref), ["connection:local"]);
  assert.match(await h.api("context"), /^old-fact-local \[connection:local\]$/);
  await assert.rejects(h.api("refresh", { expectedRevision: 1, sources: ["connection:manual"] }), /selected record is unavailable/);
  await assert.rejects(h.api("configure", { expectedRevision: 1, consent: true, sources: ["connection:gmail"] }), /selected record is unavailable/);
  const done = await h.api("tick", {});
  assert.equal(done.read, 1);
  assert.equal(h.calls.length, 2, "facts and wiki runs complete");
  for (const messages of h.calls) {
    assert.match(messages[1].content, /private-canary-local/);
    assert.doesNotMatch(messages[1].content, /private-canary-(manual|gmail|calendar|drive)/);
  }
  assert.deepEqual(h.state.connections.records, records, "saved source records remain available outside profile learning");
});

function setupHarness({ connected = [], profile, googleWorkspacePilot } = {}) {
  let state = { setupComplete: true, conversations: [{ id: "prime-chat", messages: [] }], connections: { records: [] } };
  const posted = [], reads = [], profileCalls = [];
  const updateState = (fn) => { const n = structuredClone(state); const r = fn(n); state = n; return r; };
  const setup = createProfileSetup({
    getState: () => structuredClone(state), updateState,
    openPrime: async () => ({ id: "prime", name: "Prime", conversationId: "prime-chat" }),
    connectedApps: async () => connected,
    googleWorkspacePilot,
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

test("Google-only setup acknowledges connection without enabling profile learning", async () => {
  const h = setupHarness({ connected: [{ id: "gmail", label: "Gmail" }, { id: "googlecalendar", label: "Google Calendar" }], googleWorkspacePilot: true });
  await h.setup.ensure();
  assert.match(h.messages()[0].content, /Google Workspace is available for read-only viewing/);
  const status = await h.setup.status();
  assert.deepEqual(status.viewerOnlyApps, ["gmail", "googlecalendar"]);
  assert.deepEqual(status.connected.map(app => [app.id, app.canLearn]), [["gmail", false], ["googlecalendar", false]]);
  await h.setup.rpc("apps", { decision: "done" });
  assert.equal(h.messages()[0].setupResult, "Connected");
  await h.setup.rpc("sources", { decision: "done" });
  assert.equal(h.state.profileSetup.stage, "done");
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.profileCalls, []);
  assert.doesNotMatch(h.messages().at(-1).content, /starting your profile/);
});

test("setup counts only its choices and requires a native Google grant for viewer readiness", async () => {
  const providers = ["slack", "figma", "gmail", "googlecalendar"].map(id => ({ id, label: id, connected: true, canRead: true }));
  const connected = profileSetupConnectedApps({ providers }, { google: { connected: false, status: "ready" } });
  assert.deepEqual(connected, [], "unrelated and legacy links do not complete this card");
  const h = setupHarness({ connected, googleWorkspacePilot: true });
  await h.setup.ensure();
  assert.deepEqual((await h.setup.status()).connected, []);
  await h.setup.rpc("apps", { decision: "done" });
  assert.equal(h.messages()[0].setupResult, "Skip for now");
  const active = profileSetupConnectedApps({ providers: [...providers, { id: "outlook", label: "Outlook", connected: true }] }, {
    google: { status: "connected", googleServices: ["gmail", "googlecalendar"] }, github: { connected: true },
  });
  assert.deepEqual(active.map(({ id, canLearn }) => [id, canLearn]), [
    ["outlook", true], ["gmail", false], ["googlecalendar", false], ["github", false],
  ]);
});

test("mixed setup learns only from eligible connected accounts", async () => {
  const h = setupHarness({
    connected: [{ id: "gmail", label: "Gmail" }, { id: "github", label: "GitHub", canLearn: false }, { id: "outlook", label: "Outlook", canLearn: true }],
    googleWorkspacePilot: true,
  });
  await h.setup.ensure();
  await h.setup.rpc("apps", { decision: "done" });
  await h.setup.rpc("sources", { decision: "done" });
  assert.deepEqual(h.reads, ["outlook"]);
  assert.match(h.messages()[3].content, /starting your profile from Outlook\./);
});

test("link validation", () => {
  assert.equal(validLink("https://a.example/x"), true);
  assert.equal(validLink("ftp://a.example"), false);
  assert.equal(validLink("https://a b"), false);
});
