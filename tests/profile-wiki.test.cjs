"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUserProfile } = require("../src/user-profile.cjs");
const wiki = require("../src/profile-wiki.cjs");

const records = [
  { id: "r1", title: "GitHub work", kind: "account-read", provenance: { provider: "github" }, data: { excerpt: "Maintains Agoragentic Marketplace and Risk Fork." } },
  { id: "r2", title: "Notion notes", kind: "account-read", provenance: { provider: "notion" }, data: { excerpt: "Worked at Vbout 2015-2017 on email campaigns." } },
];
const wikiOut = {
  background: { text: "Builds agent governance tools at Agoragentic.", sourceRefs: ["connection:r1"] },
  timeline: [
    { start: "2015", end: "2017", organization: "Vbout", location: "New York City", role: "Marketing contributor", summary: "Ran email campaigns.", highlights: ["Webinar campaigns"], sourceRefs: ["connection:r2"] },
    { start: "2024", end: "present", organization: "Agoragentic", role: "Founder", summary: "Builds Triptych OS.", sourceRefs: ["connection:r1"] },
    { start: "2020", organization: "Nowhere", role: "Invented", sourceRefs: ["connection:zzz"] },
    { start: "2021", organization: "Leaky", role: "Contact jo@example.com", sourceRefs: ["connection:r1"] },
  ],
  entities: [
    { kind: "project", name: "Risk Fork", summary: "Risk classification for agent actions.", sourceRefs: ["connection:r1"] },
    { kind: "company", name: "Vbout", summary: "Marketing automation company.", sourceRefs: ["connection:r2"] },
    { kind: "person", name: "Jun Makita", summary: "Reviews releases.", sourceRefs: ["connection:r1"] },
    { kind: "planet", name: "Mars", sourceRefs: ["connection:r1"] },
    { kind: "topic", name: "Agent security", summary: "", sourceRefs: [] },
  ],
};
function harness(outputs) {
  let state = { connections: { records } };
  let call = 0;
  const api = createUserProfile({
    getState: () => structuredClone(state),
    updateState: (fn) => { const next = structuredClone(state); fn(next); state = next; },
    runner: async () => ({ complete: async () => { const o = outputs[call++ % outputs.length]; return typeof o === "string" ? o : JSON.stringify(o); } }),
  });
  return { api, get state() { return state; } };
}
const facts = { facts: [{ text: "Leads Agoragentic product work.", confidence: "high", sourceRefs: ["connection:r1"] }] };
const both = ["connection:r1", "connection:r2"];

test("a refresh learns a cited background, timeline and wiki entries", async () => {
  const h = harness([facts, wikiOut]);
  const c = await h.api("configure", { expectedRevision: 0, consent: true, sources: both });
  const p = await h.api("refresh", { expectedRevision: c.revision, sources: both });
  assert.equal(p.background.text, "Builds agent governance tools at Agoragentic.");
  assert.deepEqual(p.timeline.map((t) => t.organization), ["Vbout", "Agoragentic"], "uncited and leaky entries are dropped; sorted by year");
  assert.deepEqual(p.entities.map((e) => e.kind + ":" + e.name).sort(), ["company:Vbout", "person:Jun Makita", "project:Risk Fork"]);
  assert.equal(p.wikiError, null);
});

test("an unreadable wiki pass keeps the facts and explains why", async () => {
  const h = harness([facts, "not json"]);
  const c = await h.api("configure", { expectedRevision: 0, consent: true, sources: ["connection:r1"] });
  const p = await h.api("refresh", { expectedRevision: c.revision, sources: ["connection:r1"] });
  assert.equal(p.facts.length, 1);
  assert.match(p.wikiError, /did not return a readable background/);
});

test("edits survive refreshes and forgotten entries stay forgotten", async () => {
  const h = harness([facts, wikiOut]);
  const c = await h.api("configure", { expectedRevision: 0, consent: true, sources: both });
  let p = await h.api("refresh", { expectedRevision: c.revision, sources: both });
  p = await h.api("editBackground", { expectedRevision: p.revision, text: "Founder of Agoragentic." });
  p = await h.api("editOwner", { expectedRevision: p.revision, name: "Jeremy", organization: "Agoragentic" });
  const vbout = p.timeline.find((t) => t.organization === "Vbout");
  p = await h.api("forgetEntry", { expectedRevision: p.revision, kind: "timeline", id: vbout.id });
  const person = p.entities.find((e) => e.kind === "person");
  p = await h.api("forgetEntry", { expectedRevision: p.revision, kind: "entity", id: person.id });
  const project = p.entities.find((e) => e.kind === "project");
  p = await h.api("editEntry", { expectedRevision: p.revision, kind: "entity", id: project.id, summary: "My risk classifier." });
  p = await h.api("refresh", { expectedRevision: p.revision, sources: both });
  assert.equal(p.background.text, "Founder of Agoragentic.");
  assert.deepEqual(p.owner, { name: "Jeremy", organization: "Agoragentic" });
  assert.equal(p.timeline.some((t) => t.organization === "Vbout"), false);
  assert.equal(p.entities.some((e) => e.kind === "person"), false);
  assert.equal(p.entities.find((e) => e.kind === "project").summary, "My risk classifier.");
  await assert.rejects(h.api("editOwner", { expectedRevision: p.revision, name: "call +1 555 123 4567" }), /contact details/);
});

test("removing a source or turning learning off removes what it taught", async () => {
  const h = harness([facts, wikiOut]);
  const c = await h.api("configure", { expectedRevision: 0, consent: true, sources: both });
  let p = await h.api("refresh", { expectedRevision: c.revision, sources: both });
  p = await h.api("configure", { expectedRevision: p.revision, consent: true, sources: ["connection:r1"] });
  assert.equal(p.timeline.some((t) => t.organization === "Vbout"), false);
  assert.equal(p.entities.some((e) => e.name === "Vbout"), false);
  p = await h.api("configure", { expectedRevision: p.revision, consent: false });
  assert.deepEqual([p.timeline, p.entities, p.background], [[], [], null]);
});

test("the daily report counts only real activity from today", () => {
  const now = new Date(2026, 10, 28, 15, 0);
  const today = new Date(2026, 10, 28, 9, 0).toISOString(), old = new Date(2026, 10, 20).toISOString();
  const r = wiki.dailyReport({
    conversations: [{ title: "Release desk", messages: [{ created: today }, { created: today }, { created: old }] }],
    roomGoals: [{ status: "completed", objective: "Ship notes", completedAt: today }, { status: "awaiting-approval", objective: "Publish" }],
    notes: [{ title: "Pricing", updated: today }, { title: "Old", updated: old }],
    workspace: { tasks: [{ title: "Sign installer", status: "open" }] },
  }, now);
  assert.equal(r.headline, "2 messages across 1 conversation · 2 things finished");
  assert.deepEqual(r.highlights, ["Finished room goal: Ship notes", "Saved note: Pricing"]);
  assert.deepEqual(r.next, ["Approve room goal: Publish", "Task: Sign installer"]);
  assert.equal(wiki.dailyReport({}, now).headline, "A quiet day so far.");
});
