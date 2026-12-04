"use strict";
const { randomUUID } = require("node:crypto");

// Interactive, read-only views are deliberately outside workspace persistence.
const READS = new Set(["gmail.search", "gmail.thread", "drive.search", "calendar.list"]);
function createGoogleWorkspaceViewer({ transport, acquireGrant, onClosed = () => {}, now = Date.now }) {
  let active = null;
  function close() {
    const old = active;
    if (!old) return;
    active = null;
    old.grant.signal.removeEventListener("abort", old.close);
    old.task.close();
    onClosed({ id: old.id });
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
      const startRevision = ++revision;
      try {
        const grant = await acquireGrant();
        if (startRevision !== revision || grant.signal.aborted) throw Error("Google connection changed. Open a new view.");
        const id = randomUUID(), task = transport.createTask({ id, signal: grant.signal });
        active = { id, task, grant, close };
        grant.signal.addEventListener("abort", close, { once: true });
        task.signal.addEventListener("abort", () => { if (active?.id === id) close(); }, { once: true });
        return { id, expiresAt: new Date(now() + 5 * 60_000).toISOString(),
          driveReadAccess: Array.isArray(grant.scopes) && grant.scopes.includes("https://www.googleapis.com/auth/drive.readonly") };
      } finally { starting = false; }
    }
    if (action === "close") {
      if (active?.id === input.id) { revision++; close(); }
      return true;
    }
    const view = get(input.id);
    let result;
    if (action === "call") {
      if (!READS.has(input.operation)) throw Error("This Google view supports read-only requests.");
      let args = input.input || {};
      if (input.operation === "drive.search") {
        if (typeof args.query !== "string" || !args.query.trim() || args.query.length > 500 || /[\x00-\x1f\x7f]/.test(args.query))
          throw Error("Enter a Drive file title of up to 500 characters.");
        // This viewer accepts a title, not provider query syntax. Quote it as a
        // literal so a title cannot add fullText or other search clauses.
        args = { ...args, query: "title contains '" + args.query.trim().replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'" };
      }
      result = await view.task.call(input.operation, args);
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
