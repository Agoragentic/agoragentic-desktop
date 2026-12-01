"use strict";

// Context sent to the hosted live-voice provider. Private memory is never
// eligible for this context, including user turns derived from that memory.
function voiceConversationContext(conversation, agentSystem = "") {
  const lines = [agentSystem || "You are the voice assistant in Agoragentic Desktop."];
  if (conversation && !conversation.roomId && !conversation.agentInbox) {
    const recent = (conversation.messages || []).filter((m) =>
      (m.role === "user" || m.role === "assistant") &&
      !m.privateWork && !m.privateMemory && !m.source && !m.profileUsed &&
      typeof m.content === "string",
    ).slice(-6);
    if (recent.length)
      lines.push("The conversation so far (most recent last):\n" + recent.map((m) =>
        (m.role === "user" ? "User: " : "You: ") + m.content.replace(/\s+/g, " ").slice(0, 400),
      ).join("\n"));
  }
  return lines.join("\n");
}

module.exports = { voiceConversationContext };
