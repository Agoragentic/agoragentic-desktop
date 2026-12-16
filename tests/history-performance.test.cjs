"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { openStore } = require("../src/store.cjs");
const { createChat } = require("../src/chat.cjs");

function activityHeartbeatPoll() {
  const source = fs.readFileSync(path.join(__dirname, "../ui/app.js"), "utf8");
  const start = source.indexOf("export function startActivityHeartbeatPoll");
  const end = source.indexOf("\nfunction refreshVisibleState", start);
  assert.ok(start >= 0 && end > start, "activity poll helper must remain discoverable in the renderer");
  return vm.runInNewContext(source.slice(start, end).replace("export function", "function") + "\nstartActivityHeartbeatPoll;");
}

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-history-performance-"));
  return directory;
}

test("chat send reads only its selected conversation and routing fields", t => {
  const directory = fixture(t);
  const store = openStore(directory, { persistent: true });
  t.after(() => { try { store.close(); } finally { fs.rmSync(directory, { recursive: true, force: true }); } });
  store.updateState(state => {
    state.conversations.push({ id: "target", title: "Target", updated: new Date().toISOString(), messages: [] });
    state.conversations.push({ id: "other", title: "Other", updated: new Date().toISOString(), messages: Array.from({ length: 10000 }, () => ({ role: "user", content: "synthetic" })) });
  });
  let fullReads = 0, selectedReads = 0;
  const chat = createChat({
    getState: selector => { if (!selector) fullReads++; return store.getState(selector); },
    readState: selector => { selectedReads++; return store.readState(selector); },
    updateState: store.updateState,
    usage: { request() {}, describe() { return "No usage recorded."; } },
  });
  return chat("send", { id: "target", text: "What did you do today?" }).then(result => {
    assert.equal(result.messages.at(-1).kind, "usage-summary");
    assert.equal(fullReads, 0);
    assert.ok(selectedReads >= 1);
  });
});

test("tail reads remain bounded while full reads retain compatibility", t => {
  const directory = fixture(t);
  const store = openStore(directory, { persistent: true });
  t.after(() => { try { store.close(); } finally { fs.rmSync(directory, { recursive: true, force: true }); } });
  store.updateState(state => state.conversations.push({
    id: "history", title: "History", updated: new Date().toISOString(),
    messages: Array.from({ length: 1000 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: String(i) })),
  }));
  const chat = createChat({ getState: store.getState, readState: store.readState, updateState: store.updateState });
  return Promise.all([
    chat("get", { id: "history", tail: 100 }),
    chat("get", { id: "history" }),
  ]).then(([page, full]) => {
    assert.equal(page.messages.length, 100);
    assert.equal(page.totalMessages, 1000);
    assert.equal(page.messageOffset, 900);
    assert.equal(full.messages.length, 1000);
  });
});

test("activity heartbeat polls only visible current chats and stops after detach", async () => {
  const startPoll = activityHeartbeatPoll();
  const thread = { isConnected: true };
  let hidden = false, current = true, scheduled, cancelled = 0, listed = 0;
  const drawn = [];
  startPoll({
    thread,
    isHidden: () => hidden,
    isCurrent: () => current,
    list: async () => { listed++; return { heartbeats: [{ lastTickAt: String(listed) }] }; },
    draw: heartbeats => drawn.push(heartbeats),
    schedule: callback => { scheduled = callback; return "heartbeat"; },
    cancel: id => { assert.equal(id, "heartbeat"); cancelled++; },
  });
  scheduled(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(listed, 1);
  assert.deepEqual(drawn, [[{ lastTickAt: "1" }]]);

  hidden = true; scheduled(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(listed, 1, "hidden chats do not poll");
  hidden = false; current = false; scheduled(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(listed, 2, "the bounded list snapshot still runs for a mounted chat");
  assert.equal(drawn.length, 1, "stale chat snapshots do not redraw another chat");

  thread.isConnected = false; scheduled();
  assert.equal(cancelled, 1, "detached chats stop their timer");
});

test("a heartbeat keeps the newest activity accepted by the thread refresh", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../ui/app.js"), "utf8");
  const start = source.indexOf("refreshRepoThread = async () => {");
  const end = source.indexOf("\n      };", start) + "\n      };".length;
  assert.ok(start >= 0 && end > start);
  const chat = { messages: [], activityTrail: [{ name: "old" }] };
  const watch = { id: "repo-watch", lastSuccessAt: "2026-12-15T12:00:00Z" };
  const watches = [];
  const updated = { messages: [], githubRepo: { watch }, activityTrail: [{ name: "new tool receipt", status: "completed" }] };
  const thread = { isConnected: true, scrollHeight: 0, scrollTop: 0, clientHeight: 0, querySelector: () => null };
  const drawn = [];
  const context = {
    chat, thread, id: "current", activeId: "current", page: "chat", historyWindows: new Map(), sending: new Map(), pending: null,
    api: { chat: async () => updated, scans: async () => ({ heartbeats: [] }) },
    drawActivity: trail => drawn.push(trail), renderedMessages: [],
    updateGithubWatch: value => watches.push(value),
    timelineDelta: () => ({ trim: 0, appendFrom: 0 }), timelineKey: () => "",
    refreshDelegatedSteps() {}, refreshRoomPlans() {}, refreshProjectNotes() {}, refreshCodeEdits() {},
    app: {}, root: { querySelector: () => null },
  };
  const refresh = vm.runInNewContext(source.slice(start, end) + "\nrefreshRepoThread;", context);
  await refresh();
  let tick;
  const stop = activityHeartbeatPoll()({ thread, isHidden: () => false, isCurrent: () => true,
    list: async () => ({ heartbeats: [] }), draw: () => drawn.push(chat.activityTrail),
    schedule: callback => { tick = callback; return 1; }, cancel() {} });
  tick(); await new Promise(resolve => setImmediate(resolve)); stop();
  assert.deepEqual(watches, [watch], "thread refresh forwards the latest watch exactly once");
  assert.equal(drawn.length, 2);
  assert.deepEqual(drawn[0], updated.activityTrail);
  assert.deepEqual(drawn[1], updated.activityTrail, "idle heartbeat must not restore the old tool trail");
});
