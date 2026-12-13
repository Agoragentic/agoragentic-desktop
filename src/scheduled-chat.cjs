"use strict";
const { runAnswer } = require("./chat-schedules.cjs");

// Adapter boundary between the durable chat result and the schedule runner.
// Keep failed, unknown, and approval-waiting tool outcomes visible.
function createScheduledChatSender({ chat, store, usage, notifyConversation = () => {} }) {
  if (typeof chat !== "function" || !store?.getState || !store?.updateState || typeof usage?.run !== "function")
    throw Error("Scheduled chat sender dependencies are unavailable.");
  return (conversationId, text, scheduleId, { runId, slot, signal } = {}) => usage.run("routines", async () => {
    let deferred = false;
    try {
      const response = await chat("send", { id: conversationId, text, scheduled: scheduleId, scheduleRunId: runId, scheduleSlot: slot }, signal);
      const answer = runAnswer(response, scheduleId, runId);
      return answer ? { message: answer, status: answer.tool ? "responded" : "unverified" } : { status: "unverified" };
    } catch (error) {
      deferred = ["RESOURCE_WAIT", "DESKTOP_RESOURCE_RESTART"].includes(error?.code);
      throw error;
    } finally {
      // The notification is advisory. A renderer failure cannot turn a
      // durably recorded result into an unsuccessful schedule attempt.
      if (!deferred) try { notifyConversation(conversationId); } catch {}
    }
  });
}

module.exports = { createScheduledChatSender };
