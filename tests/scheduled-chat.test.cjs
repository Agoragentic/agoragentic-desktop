"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { createScheduledChatSender } = require("../src/scheduled-chat.cjs");
const { createChatSchedules } = require("../src/chat-schedules.cjs");

test("scheduled sender persists exact assistant receipts and restart does not replay the next slot", async (t) => {
  const cases = [
    ["unknown", "unconfirmed", [{ status: "unknown", name: "write" }]],
    ["failed", "failed", [{ status: "failed", name: "read" }]],
    ["approval", "waiting-approval", [{ status: "awaiting-approval", name: "send" }]],
    ["plain", "unverified", []],
    ["error", "failed", null],
  ];
  for (const [mode, expected, receipts] of cases) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-scheduled-route-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const store = openStore(dir);
    store.updateState((state) => state.conversations.push({ id: "chat", title: "Checks", messages: [] }));
    let calls = 0;
    const chat = async (_action, input) => {
      calls++;
      if (mode === "error") throw Error("synthetic executor failed");
      store.updateState((state) => {
        const conversation = state.conversations[0], at = new Date().toISOString();
        const stamp = { scheduleId: input.scheduled, scheduleRunId: input.scheduleRunId };
        conversation.messages.push({ role: "user", content: input.text, created: at, kind: "scheduled", ...stamp });
        conversation.messages.push({ role: "assistant", content: mode === "plain" ? "Observed." : "Outcome recorded.", created: at, ...stamp, ...(receipts.length ? { toolReceipts: receipts } : {}) });
      });
      return store.getState().conversations[0];
    };
    const usage = { run: async (_kind, fn) => fn() };
    const sender = createScheduledChatSender({ chat, store, usage });
    const schedule = createChatSchedules({ ...store, send: sender, now: () => Date.parse("2026-12-03T12:00:00Z") });
    const saved = await schedule.rpc("create", { conversationId: "chat", prompt: "check status", kind: "interval", intervalMinutes: 30 });
    await schedule.rpc("runNow", { id: saved.id });
    assert.equal(store.getState().chatSchedules[0].lastRun.result, expected, mode);
    const last = store.getState().conversations[0].messages.at(-1);
    if (receipts) {
      assert.deepEqual(last.toolReceipts || [], receipts, mode);
      assert.equal(store.getState().conversations[0].messages.at(-2).kind, "scheduled", mode);
    } else {
      assert.equal(store.getState().conversations[0].messages.length, 0, mode);
    }
    const reopened = openStore(dir);
    const restarted = createChatSchedules({ ...reopened, send: sender, now: () => Date.parse("2026-12-03T12:00:00Z") });
    assert.deepEqual(await restarted.tick(), [], mode);
    assert.equal(calls, 1, mode);
  }
});
