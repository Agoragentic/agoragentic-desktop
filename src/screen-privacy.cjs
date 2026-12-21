"use strict";
const { randomUUID } = require("node:crypto");

// One coordinator for the main process. A shared session may continue after
// callTool returns, its client closes or Desktop restarts. Store only IDs.
function createScreenPrivacy({ getState, updateState, protect, confirmStopped }) {
  const views = new Set();
  const submitting = new Set();
  const read = () => getState(s => s.freefallScreenTasks);
  const blocked = "Close the Google Workspace viewer before starting Freefall.";
  const checking = "Wait for Freefall to finish, then check its task status before opening Google Workspace.";

  // Only earlier builds lack this field. An empty list means the recorded
  // tasks were reconciled, even if their old receipts are still present.
  // Earlier builds did not track completion. Do not infer it from successful
  // submission receipts or from removing a connector.
  const previous = getState(s => s.mcpConnectors?.pending || []);
  if (read() === undefined && previous.some(p => p.tool === "freefall_run_task" &&
      ["running", "unknown", "completed"].includes(p.status))) {
    updateState(s => { s.freefallScreenTasks ??= [{ key: randomUUID() }]; });
  }

  function clearView(id) {
    if (views.delete(id) && !views.size) protect(false);
  }
  async function openView(id) {
    if (submitting.size) throw Error(checking);
    views.add(id); // reserve before any dialog or grant lookup
    try {
      const pending = read() || [];
      if (pending.length) {
        const connected = getState(s => s.mcpConnectors?.servers || []);
        if (pending.some(p => p.taskId && connected.some(c => c.id === p.serverId && c.status === "connected")))
          throw Error(checking);
        // No automatic unlock for an interrupted submission or lost session.
        // Only the main window's owner can confirm an independent check.
        if (!(await confirmStopped()) || !views.has(id)) throw Error(checking);
        const keys = new Set(pending.map(p => p.key));
        updateState(s => { s.freefallScreenTasks = s.freefallScreenTasks.filter(p => !keys.has(p.key)); });
      }
      if (!views.has(id) || submitting.size || read()?.length) throw Error(checking);
      protect(true);
    } catch (e) { clearView(id); throw e; }
  }

  const captures = name => name.startsWith("freefall_") &&
    !["freefall_stop", "freefall_task_status", "freefall_tasks"].includes(name);
  function checkTool(name) {
    if (views.size && captures(name)) throw Error(blocked);
  }
  function begin(serverId, name) {
    checkTool(name);
    if (!captures(name)) return;
    const key = randomUUID();
    // Commit before calling the tool. A failure leaves an uncertain task,
    // never a window in which a lost acknowledgement authorizes a capture.
    updateState(s => {
      const pending = s.freefallScreenTasks ??= [];
      if (pending.length >= 64) throw Error(checking);
      pending.push({ key, serverId });
    });
    submitting.add(key);
    return key;
  }

  function observe(serverId, key, tasks) {
    // Only validated, matching preset results can establish completion.
    // A stop request, missing list entry or mismatched status proves nothing.
    if (!read()?.length) return;
    updateState(s => {
      const pending = s.freefallScreenTasks || [];
      if (key) {
        const current = pending.find(p => p.key === key && p.serverId === serverId);
        if (current) current.taskId = tasks[0].task_id;
      }
      s.freefallScreenTasks = pending.filter(p => p.serverId !== serverId ||
        !tasks.some(t => p.taskId === t.task_id && (t.state === "done" || t.state === "stopped")));
    });
  }

  return { openView, clearView, checkTool, begin, observe,
    finish: key => submitting.delete(key),
    rendererGone() { for (const id of views) clearView(id); },
  };
}
module.exports = { createScreenPrivacy };
