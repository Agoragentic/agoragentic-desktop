"use strict";

// Adapter boundary between the durable chat result and the schedule runner.
// Keep failed, unknown, and approval-waiting tool outcomes visible.
function createScheduledChatSender({ chat, store, usage, notifyConversation = () => {} }) {
  if (typeof chat !== "function" || !store?.getState || !store?.updateState || typeof usage?.run !== "function")
    throw Error("Scheduled chat sender dependencies are unavailable.");
  return (conversationId, text, scheduleId) => usage.run("routines", async () => {
    const response = await chat("send", { id: conversationId, text, scheduled: scheduleId });
    store.updateState((state) => {
      const conversation = state.conversations?.find((item) => item.id === conversationId);
      const message = conversation && [...conversation.messages].reverse().find((item) => item.role === "user" && item.content === text && !item.kind);
      if (message) { message.kind = "scheduled"; message.scheduleId = scheduleId; }
    });
    notifyConversation(conversationId);
    const answer = response?.messages?.at(-1);
    return answer?.toolReceipts?.length || answer?.tool ? response : { status: "unverified" };
  });
}

module.exports = { createScheduledChatSender };
