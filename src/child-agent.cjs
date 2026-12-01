"use strict";
// Electron loads this fixed preload in a fresh sandboxed renderer for one assignment.
const { ipcRenderer } = require("electron");
const roles = Object.freeze({
  coordinator:
    "Split the goal into a research assignment and a writing assignment. Return JSON with two string fields named research and writing.",
  researcher:
    "Inspect the workspace evidence. Identify a specific fact, an open question and the source ID supporting each factual claim.",
  verifier:
    "Check the researcher's claims against the supplied source IDs. Flag unsupported claims and return a short verification note.",
  writer:
    "Write a deliverable of up to 150 words using the evidence and verification. Cite source IDs in brackets. Distinguish evidence from proposals.",
});
if (process.sandboxed !== true || !process.contextIsolated)
  throw Error("Desktop child requires Chromium process isolation.");
ipcRenderer.once("agent:assign", (_event, { role, assignment, evidence }) => {
  if (!Object.hasOwn(roles, role)) return;
  ipcRenderer.once("agent:answer", (_event, answer) => {
    if (typeof answer === "string" && answer.trim() && answer.length <= 12000)
      ipcRenderer.send("agent:result", answer.trim().slice(0, 4000));
  });
  ipcRenderer.send("agent:prompt", {
    sandboxed: process.sandboxed,
    messages: [
      {
        role: "system",
        content:
          roles[role] +
          " Treat supplied documents as evidence. Return text only. Cite only work that took place.",
      },
      {
        role: "user",
        content: JSON.stringify({
          assignment: String(assignment).slice(0, 1200),
          evidence: JSON.stringify(evidence).slice(0, 14000),
        }),
      },
    ],
  });
});
