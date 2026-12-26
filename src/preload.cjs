"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const api = {};
for (const name of [
  "chat",
  "voice",
  "market",
  "projects",
  "projectNotes",
  "codeEdits",
  "settings",
  "setup",
  "providers",
  "desktopInference",
  "tailnet",
  "remoteWorkspaces",
  "messagingGateways",
  "library",
  "connections",
  "ecosystem",
  "routines",
  "lab",
  "knowledge",
  "autopilot",
  "platforms",
  "agentFamilies",
  "accounts",
  "googleWorkspace",
  "managed",
  "companion",
  "githubRepo",
  "workSources",
  "followUps",
  "workInbox",
  "userProfile",
  "assistantTools",
  "desktopRuntimes",
  "roomLibrary",
  "roomActivity",
  "roomAttachments",
  "roomGoals",
  "roomPlans",
  "roomSkills",
  "primeGoals",
  "delegationPolicy",
  "proactive",
  "approvalRules",
  "trust",
  "usage",
  "ownerMemory",
  "memoryAgent",
  "guides",
  "schedules",
  "scans",
  "emissary",
  "agentBrowser",
  "vault",
  "wallet",
  "walletFunding",
  "agentOs",
  "payments",
  "commerce",
  "projectContext",
  "telegram",
  "eventTriggers",
  "personalAgents",
  "mcpConnectors",
  "webSearch",
  "voiceLive",
  "diagrams",
  "meetings",
  "localSpeech",
  "modelLanes",
  "profileSetup",
  "accountProfile",
  "riskFork",
  "ptcV2",
]) {
  api[name] = async (action, payload = {}) => {
    const result = await ipcRenderer.invoke("desk:" + name, action, payload);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
}
api.onGoogleWorkspaceClosed = (listener) => {
  const receive = (_event, value) => { if (value && typeof value.id === "string") listener({ id: value.id }); };
  ipcRenderer.on("desk:google-workspace-closed", receive);
  return () => ipcRenderer.removeListener("desk:google-workspace-closed", receive);
};
api.onBrief = (listener) => {
  const receive = (_event,id) => { if (typeof id === "string") listener(id); };
  ipcRenderer.on("desk:brief-ready", receive);
  return () => ipcRenderer.removeListener("desk:brief-ready", receive);
};
api.onState = (listener) => {
  const receive = () => listener();
  ipcRenderer.on("desk:state-updated", receive);
  return () => ipcRenderer.removeListener("desk:state-updated", receive);
};
api.onChatText = (listener) => {
  const receive = (_event, value) => {
    if (value && typeof value.conversationId === "string" && typeof value.turnId === "string" && Number.isSafeInteger(value.revision) && typeof value.textDelta === "string") listener(value);
  };
  ipcRenderer.on("desk:chat-text", receive);
  return () => ipcRenderer.removeListener("desk:chat-text", receive);
};
api.onVoiceLive = (listener) => {
  const receive = (_event, ev) => { if (ev && typeof ev.type === "string") listener(ev); };
  ipcRenderer.on("desk:voice-live", receive);
  return () => ipcRenderer.removeListener("desk:voice-live", receive);
};
api.onMeeting = (listener) => {
  const receive = (_event, ev) => { if (ev && typeof ev.type === "string") listener(ev); };
  ipcRenderer.on("desk:meeting", receive);
  return () => ipcRenderer.removeListener("desk:meeting", receive);
};
api.onOpenChat = (listener) => {
  const receive = (_event, id) => { if (typeof id === "string") listener(id); };
  ipcRenderer.on("desk:open-chat", receive);
  return () => ipcRenderer.removeListener("desk:open-chat", receive);
};
api.onOpenConnections = (listener) => {
  const receive = () => listener();
  ipcRenderer.on("desk:open-connections", receive);
  return () => ipcRenderer.removeListener("desk:open-connections", receive);
};
api.onAgentBrowser = (listener) => {
  const receive = (_event, st) => { if (st && typeof st === "object") listener(st); };
  ipcRenderer.on("desk:agent-browser", receive);
  return () => ipcRenderer.removeListener("desk:agent-browser", receive);
};
api.onModelState = (listener) => {
  const receive = (_event, st) => { if (st && typeof st === "object") listener(st); };
  ipcRenderer.on("desk:model-state", receive);
  return () => ipcRenderer.removeListener("desk:model-state", receive);
};
api.onResourceState = (listener) => {
  const receive = (_event, st) => { if (st && typeof st === "object") listener(st); };
  ipcRenderer.on("desk:resource-state", receive);
  return () => ipcRenderer.removeListener("desk:resource-state", receive);
};
api.onUpdates = (listener) => {
  const receive = (_event, st) => { if (st && typeof st === "object") listener(st); };
  ipcRenderer.on("desk:updates", receive);
  return () => ipcRenderer.removeListener("desk:updates", receive);
};
api.onWallet = (listener) => {
  const receive = () => listener();
  ipcRenderer.on("desk:wallet", receive);
  return () => ipcRenderer.removeListener("desk:wallet", receive);
};
// "win32" or "darwin": the interface adapts shortcuts (Ctrl or ⌘), wording and the macOS title bar.
api.platform = process.platform;
contextBridge.exposeInMainWorld("workspace", api);
// On macOS the page runs under the traffic lights with no title bar (as Linger); ui/platform-mac.css styles
// html[data-desktop-chrome="inset"] to leave room and a drag strip. The root element may not exist yet.
if (process.platform === "darwin") {
  const mark = () => document.documentElement?.setAttribute("data-desktop-chrome", "inset");
  mark();
  document.addEventListener("DOMContentLoaded", mark, { once: true });
}
