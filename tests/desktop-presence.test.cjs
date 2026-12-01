"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPresence, activeWork, alerts, preferences } = require("../src/desktop-presence.cjs");

function fakeBlocker() {
  const started = new Set();
  let next = 1;
  return {
    started,
    start: () => { const id = next++; started.add(id); return id; },
    stop: (id) => started.delete(id),
    isStarted: (id) => started.has(id),
  };
}
function harness(initial, { focused = false } = {}) {
  let state = structuredClone(initial);
  let inbox = [];
  const shown = [];
  const blocker = fakeBlocker();
  const changes = [];
  const p = createPresence({
    getState: () => state,
    inbox: () => inbox,
    showNotification: (a) => shown.push(a),
    blocker,
    isFocused: () => focused,
    onChange: (x) => changes.push(x),
  });
  return { p, shown, blocker, changes, set: (fn) => { fn(state); }, setInbox: (rows) => { inbox = rows; } };
}
const base = { conversations: [{ id: "c1", title: "Release desk", messages: [] }], roomGoals: [], primeGoals: [] };

test("manual sleep prevention is session-only and uses the same blocker as running work", () => {
  const h = harness({ ...base, desktopAlerts: { keepAwake: false } });
  h.p.tick();
  h.p.setPreventSleep(true);
  assert.equal(h.p.status().awake, true);
  assert.equal(h.p.status().keepAwake, false);
  assert.equal(h.blocker.started.size, 1);
  h.p.setPreventSleep(true);
  assert.equal(h.blocker.started.size, 1);
  h.set(s => { s.desktopAlerts.keepAwake = true; s.primeGoals.push({ id: "running", status: "running" }); });
  h.p.setPreventSleep(false);
  assert.equal(h.p.status().awake, true);
  h.p.dispose();
  assert.equal(h.blocker.started.size, 0);
  h.p.tick(); h.p.setPreventSleep(true);
  assert.equal(h.blocker.started.size, 0);
  const restarted = harness(base);
  assert.equal(restarted.p.tick().awake, false);
  assert.equal(restarted.p.status().preventSleep, false);
});

test("live chat activity keeps awake; old persisted chat records do not", () => {
  let active = 1;
  const blocker = fakeBlocker();
  const p = createPresence({ getState: () => ({ ...base, conversations: [{ id: "old", inFlight: { text: "interrupted" } }] }),
    additionalWork: () => active, blocker, showNotification() {} });
  assert.equal(p.tick().active, 1);
  assert.equal(blocker.started.size, 1);
  active = 0;
  assert.equal(p.tick().active, 0);
  assert.equal(blocker.started.size, 0);
});

test("attention follows unreviewed work and pending approvals, not old completed goals", () => {
  const h = harness({ ...base, roomGoals: [{ id: "old", status: "completed" }] });
  assert.equal(h.p.tick().attention, 0);
  h.setInbox([{ id: "receipt/1", version: "v1", title: "Result ready" }]);
  assert.equal(h.p.tick().attention, 1);
  h.setInbox([]);
  assert.equal(h.p.tick().attention, 0);
  h.set(s => s.roomGoals.push({ id: "pending", status: "awaiting-approval" }));
  assert.equal(h.p.tick().attention, 1);
});

test("preferences default to on and accept saved booleans only", () => {
  assert.deepEqual(preferences({}), { notify: true, keepAwake: true });
  assert.deepEqual(preferences({ desktopAlerts: { notify: false, keepAwake: "yes" } }), { notify: false, keepAwake: true });
});

test("startup does not replay old alerts; new and changed ones notify once", () => {
  const h = harness({ ...base, roomGoals: [{ id: "g1", conversationId: "c1", objective: "Old", status: "completed", updatedAt: "1" }] });
  assert.deepEqual(h.p.tick().sent, []);
  h.set((s) => s.roomGoals.push({ id: "g2", conversationId: "c1", objective: "Ship notes", status: "awaiting-approval", updatedAt: "2" }));
  assert.deepEqual(h.p.tick().sent, ["room-goal/g2"]);
  assert.equal(h.shown[0].title, "Room goal needs approval");
  assert.equal(h.shown[0].body, "Release desk · Ship notes");
  assert.equal(h.shown[0].conversationId, "c1");
  assert.deepEqual(h.p.tick().sent, []);
  h.set((s) => { s.roomGoals[1].status = "completed"; s.roomGoals[1].updatedAt = "3"; });
  assert.deepEqual(h.p.tick().sent, ["room-goal/g2"]);
  assert.equal(h.shown.at(-1).title, "Room goal finished");
});

test("work inbox items notify, and nothing is shown while the window is focused or notifications are off", () => {
  const h = harness(base, { focused: true });
  h.p.tick();
  h.setInbox([{ id: "goal/x", version: "v1", title: "Goal result ready", detail: "Brief", conversationId: "c1" }]);
  assert.deepEqual(h.p.tick().sent, []);
  const off = harness({ ...base, desktopAlerts: { notify: false } });
  off.p.tick();
  off.setInbox([{ id: "goal/y", version: "v1", title: "Goal result ready" }]);
  assert.deepEqual(off.p.tick().sent, []);
  const on = harness(base);
  on.p.tick();
  on.setInbox([{ id: "goal/z", version: "v1", title: "Goal result ready", detail: "Brief" }]);
  assert.deepEqual(on.p.tick().sent, ["goal/z"]);
});

test("the PC stays awake only while work runs and the setting is on", () => {
  const h = harness(base);
  assert.equal(h.p.tick().awake, false);
  h.set((s) => s.primeGoals.push({ id: "p1", status: "running" }));
  let r = h.p.tick();
  assert.equal(r.active, 1);
  assert.equal(r.awake, true);
  assert.equal(h.blocker.started.size, 1);
  h.set((s) => { s.desktopAlerts = { keepAwake: false }; });
  assert.equal(h.p.tick().awake, false);
  assert.equal(h.blocker.started.size, 0);
  h.set((s) => { s.desktopAlerts = { keepAwake: true }; s.primeGoals[0].status = "complete"; });
  r = h.p.tick();
  assert.equal(r.active, 0);
  assert.equal(r.awake, false);
  h.set((s) => s.primeGoals.push({ id: "p2", status: "running" }));
  h.p.tick();
  h.p.dispose();
  assert.equal(h.blocker.started.size, 0);
  assert.ok(h.changes.length >= 3);
});

test("an enabled schedule between runs is idle, but an executing receipt is active", () => {
  const h = harness({ ...base, autopilot: { running: true, current: null, receipts: [] } });
  assert.equal(h.p.tick().active, 0);
  assert.equal(h.p.status().awake, false);
  h.set(s => { s.autopilot.current = "run"; s.autopilot.receipts.push({ id: "run", status: "running" }); });
  assert.equal(h.p.tick().active, 1);
  h.set(s => { s.autopilot.receipts[0].status = "completed"; });
  assert.equal(h.p.tick().active, 0);
  assert.equal(h.p.status().awake, false);
});

test("active work and alerts cover plans, delegated steps and code edits", () => {
  const state = {
    conversations: [{ id: "c", title: "Room", messages: [
      { kind: "room-plan", plan: { id: "pl", status: "approved", steps: [{ id: "s1", status: "running" }, { id: "s2", status: "completed" }] } },
      { kind: "room-plan", plan: { id: "pp", status: "proposed", objective: "Plan it", createdAt: "t", steps: [] } },
      { kind: "delegated-step", step: { id: "d1", stage: "sending" } },
      { kind: "room-code-edit", codeEdit: { id: "e1", status: "testing" } },
      { kind: "room-code-edit", codeEdit: { id: "e2", status: "passed" } },
    ] }],
    autopilot: { running: true, current: "run", receipts: [{ id: "run", status: "running" }] },
  };
  assert.deepEqual(activeWork(state).map((w) => w.id), ["s1", "d1", "e1", "autopilot"]);
  assert.deepEqual(alerts(state).map((a) => a.id), ["room-plan/pp"]);
});
