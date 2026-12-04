"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createChat } = require("../src/chat.cjs");
const { createChatSchedules } = require("../src/chat-schedules.cjs");
const { createScheduledChatSender } = require("../src/scheduled-chat.cjs");
const { createGithubRepoWatch } = require("../src/github-repo-watch.cjs");
const { createTrustCheck } = require("../src/trust-check.cjs");
const { projectWorkOverview } = require("../src/work-overview.cjs");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

global.fetch = () => { throw Error("Unexpected network request"); };
const request = { conversationId: "c", prompt: "check again", kind: "interval", intervalMinutes: 30 };
function fixture() {
  const state = { settings: { provider: "starter" }, conversations: [{ id: "c", messages: [] }] };
  const io = { getState: () => structuredClone(state), updateState: fn => fn(state) };
  const account = { id: 1, login: "fixture" }, repo = { id: 2, fullName: "fixture/repo" };
  let inspections = 0, rooms = 0;
  const github = createGithubRepoWatch({ ...io, source: {
    status: async () => ({ account }), list: async () => ({ account, repositories: [repo], hasMore: false }),
    inspect: async () => { inspections++; return { account, repository: repo, findings: [], summary: "Fixture result", limitations: [] }; },
  } });
  const chat = createChat({ ...io, handleRepoMessage: github.handleMessage, roomSend: async () => { rooms++; throw Error("Unexpected room dispatch"); } });
  const send = createScheduledChatSender({ chat, store: io, usage: { run: (_kind, fn) => fn() } });
  return { state, io, github, chat, send, repo, inspections: () => inspections, rooms: () => rooms };
}

test("a chat scheduled before repository selection pauses without producing owner evidence", async () => {
  const f = fixture(), schedules = createChatSchedules({ ...f.io, send: f.send });
  const saved = await schedules.rpc("create", request);
  await f.github.rpc("list");
  await f.github.rpc("select", { conversationId: "c", repoId: f.repo.id, fullName: f.repo.fullName });
  assert.equal((await schedules.rpc("runNow", { id: saved.id })).result, "unsupported");
  const row = f.state.chatSchedules[0];
  assert.equal(row.enabled, false); assert.match(row.pauseReason, /Watch this/);
  assert.equal(f.inspections(), 1); // Only the owner's repository selection read.
  assert.equal(f.state.conversations[0].messages.filter(m => m.role === "user").length, 0);
  assert.deepEqual(createTrustCheck(f.io).ownerMessages("c"), []);
  assert.equal(projectWorkOverview(f.state).groups.find(group => group.id === "attention").rows[0].status, "Schedule needs setup");
  const restart = createChatSchedules({ ...f.io, send: f.send });
  assert.deepEqual(await restart.tick(), []);
  assert.equal((await restart.rpc("runNow", { id: saved.id })).result, "paused");
  await assert.rejects(restart.rpc("create", request), /Watch this/);
  await f.chat("send", { id: "c", text: "watch this" });
  assert.equal(f.state.conversations[0].githubRepo.watch.enabled, true);
  assert.equal(createTrustCheck(f.io).ownerMessages("c")[0].text, "watch this");
});

test("room association after scheduling is checked again at actual chat dispatch", async () => {
  const f = fixture(), schedules = createChatSchedules({ ...f.io, send: f.send });
  const saved = await schedules.rpc("create", request);
  f.state.conversations[0].roomId = "room";
  assert.equal((await schedules.rpc("runNow", { id: saved.id })).result, "unsupported");
  assert.equal(f.rooms(), 0); assert.deepEqual(f.state.conversations[0].messages, []);
  assert.match(f.state.chatSchedules[0].pauseReason, /scheduled skills/);
  await assert.rejects(schedules.rpc("create", request), /scheduled skills/);
});

test("external approval receipts pause the schedule both immediately and on crash recovery", async () => {
  for (const response of [{ status: "approval_required" }, { effectStatus: "awaiting-external-approval" },
    { status: "approval_required", toolReceipts: [{ status: "completed", name: "read" }] },
    { toolReceipts: [{ status: "awaiting-external-approval" }] }]) {
    const f = fixture(), schedules = createChatSchedules({ ...f.io, send: async () => response });
    const saved = await schedules.rpc("create", request);
    assert.equal((await schedules.rpc("runNow", { id: saved.id })).result, "waiting-approval");
    assert.equal(f.state.chatSchedules[0].enabled, false);
  }
  const f = fixture();
  f.state.chatSchedules = [{ id: "s", conversationId: "c", enabled: true, next: Date.now(), kind: "interval", intervalMinutes: 30,
    lastRun: { result: "running", runId: "run", at: new Date().toISOString() } }];
  f.state.conversations[0].messages.push({ role: "assistant", content: "Pending", scheduleId: "s", scheduleRunId: "run",
    toolReceipts: [{ status: "awaiting-external-approval" }] });
  const restarted = createChatSchedules({ ...f.io, send: async () => assert.fail("Repeated an external approval") });
  assert.equal(restarted.responseOutcome({ status: "approval_required", toolReceipts: [{ status: "unknown" }] }), "unconfirmed");
  assert.equal(f.state.chatSchedules[0].lastRun.result, "waiting-approval");
  assert.equal(f.state.chatSchedules[0].enabled, false);
  assert.deepEqual(await restarted.tick(), []);
});

test("main's actual repository and selected-source callbacks retain the caller signal", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/main.cjs"), "utf8");
  const binding = source.match(/^\s*handleRepoMessage:(.+),$/m);
  assert.ok(binding, "main binding must be inspected if its layout changes");
  const observed = [], controller = new AbortController();
  const call = vm.runInNewContext("(" + binding[1] + ")", {
    githubRepo: { handleMessage: async (_id, _text, options) => { observed.push(options.signal); return null; } },
    workSources: { handleMessage: async (_id, _text, options) => { observed.push(options.signal); return "source result"; } },
  });
  assert.equal(await call("c", "question", { signal: controller.signal }), "source result");
  assert.deepEqual(observed, [controller.signal, controller.signal]);
});
