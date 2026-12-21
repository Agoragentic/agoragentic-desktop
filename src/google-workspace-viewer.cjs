"use strict";
const { randomUUID } = require("node:crypto");

const { googleServicesForScopes } = require("./account-oauth.cjs");

// Interactive, read-only views are deliberately outside workspace persistence.
const READS = new Map([
  ["gmail.search", "gmail"], ["gmail.thread", "gmail"],
  ["drive.search", "googledrive"], ["calendar.list", "googlecalendar"],
]);
function createGoogleWorkspaceViewer({ transport, acquireGrant, screenPrivacy, onClosed = () => {}, now = Date.now }) {
  let active = null;
  function close() {
    const old = active;
    if (!old) return;
    active = null;
    old.grant.signal.removeEventListener("abort", old.close);
    old.task.close();
    // Only a live UI can still display old pixels. It acknowledges removal
    // after repaint via rpc("close"). A headless view needs no such wait.
    const awaitingPaint = onClosed({ id: old.id });
    if (awaitingPaint !== true) screenPrivacy?.clearView(old.id);
  }
  function get(id) {
    if (!active || active.id !== id || active.task.signal.aborted) throw Error("This Google view has closed. Open a new view to continue.");
    return active;
  }
  let starting = false, revision = 0;
  async function rpc(action, input = {}) {
    if (action === "start") {
      if (starting) throw Error("A Google view is opening.");
      starting = true;
      close();
      const startRevision = ++revision, id = randomUUID();
      try {
        if (screenPrivacy) await screenPrivacy.openView(id);
        if (startRevision !== revision) throw Error("Google view closed while opening.");
        const grant = await acquireGrant();
        if (startRevision !== revision || grant.signal.aborted) throw Error("Google connection changed. Open a new view.");
        const googleServices = Object.freeze(googleServicesForScopes(grant.scopes));
        if (!googleServices.length) throw Error("Connect a Google service to use this viewer.");
        const task = transport.createTask({ id, signal: grant.signal });
        active = { id, task, grant, close, googleServices };
        grant.signal.addEventListener("abort", close, { once: true });
        task.signal.addEventListener("abort", () => { if (active?.id === id) close(); }, { once: true });
        return { id, googleServices, expiresAt: new Date(now() + 5 * 60_000).toISOString() };
      } catch (error) {
        screenPrivacy?.clearView(id);
        throw error;
      } finally { starting = false; }
    }
    if (action === "close") {
      if (active?.id === input.id) { revision++; close(); }
      // Host expiry/revocation does not prove the renderer has cleared its pixels.
      screenPrivacy?.clearView(input.id);
      return true;
    }
    const view = get(input.id);
    let result;
    if (action === "call") {
      if (!READS.has(input.operation)) throw Error("This Google view supports read-only requests.");
      if (!view.googleServices.includes(READS.get(input.operation))) throw Error("Connect this Google service before requesting access.");
      result = await view.task.call(input.operation, input.input || {});
    } else if (action === "decide") {
      result = await view.task.decide(input.approvalId, input.choice);
    } else throw Error("Unknown Google view action.");
    // A closed modal or changed connection may race a successful provider reply.
    get(view.id);
    return result;
  }
  return { rpc, close() { revision++; close(); } };
}
module.exports = { createGoogleWorkspaceViewer };
