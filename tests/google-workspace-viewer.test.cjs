"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createGoogleWorkspaceViewer } = require("../src/google-workspace-viewer.cjs");

function harness({ read = async () => ({ kind: "complete", data: { files: [] } }), acquire } = {}) {
  const grant = new AbortController(), closed = [], calls = [], tasks = [];
  const viewer = createGoogleWorkspaceViewer({
    acquireGrant: acquire || (async () => ({ signal: grant.signal })), onClosed: x => closed.push(x),
    transport: { createTask({ signal }) {
      const ctl = new AbortController();
      const task = { signal: AbortSignal.any([ctl.signal, signal]), close: () => ctl.abort(),
        call: async (...args) => { calls.push(args); return read(); }, decide: async () => ({ kind: "denied" }) };
      tasks.push(task); return task;
    } },
  });
  return { viewer, grant, closed, calls, tasks };
}

test("viewer allows only interactive reads and closes the previous view", async () => {
  const h = harness();
  const first = await h.viewer.rpc("start");
  await assert.rejects(h.viewer.rpc("call", { id: first.id, operation: "gmail.reply", input: {} }), /read-only/);
  assert.equal(h.calls.length, 0);
  const next = await h.viewer.rpc("start");
  assert.ok(h.tasks[0].signal.aborted);
  await assert.rejects(h.viewer.rpc("call", { id: first.id, operation: "drive.search" }), /closed/);
  assert.deepEqual(await h.viewer.rpc("call", { id: next.id, operation: "drive.search", input: { query: "report" } }), { kind: "complete", data: { files: [] } });
  h.viewer.close();
  assert.deepEqual(h.closed.map(x => x.id), [first.id, next.id]);
});

test("disconnect and expiry clear the view and reject a late provider reply", async () => {
  let resolve;
  const h = harness({ read: () => new Promise(done => { resolve = done; }) });
  const view = await h.viewer.rpc("start");
  const reading = h.viewer.rpc("call", { id: view.id, operation: "gmail.search", input: { query: "in:inbox" } });
  h.grant.abort();
  resolve({ kind: "complete", data: { private: "must not publish" } });
  await assert.rejects(reading, /closed/);
  assert.deepEqual(h.closed, [{ id: view.id }]);
  const expiring = harness();
  const second = await expiring.viewer.rpc("start");
  expiring.tasks[0].close();
  assert.deepEqual(expiring.closed, [{ id: second.id }]);
  await assert.rejects(expiring.viewer.rpc("decide", { id: second.id, choice: "allow" }), /closed/);
});

test("closing while token acquisition is pending cannot recreate a view", async () => {
  let resolve;
  const h = harness({ acquire: () => new Promise(done => { resolve = done; }) });
  const pending = h.viewer.rpc("start");
  h.viewer.close();
  resolve({ signal: new AbortController().signal });
  await assert.rejects(pending, /connection changed/);
  assert.equal(h.tasks.length, 0);
});

test("Drive viewer sends literal title queries and preserves page binding", async () => {
  const h = harness({ acquire: async () => ({ signal: new AbortController().signal,
    scopes: ["https://www.googleapis.com/auth/drive.readonly"] }) });
  const view = await h.viewer.rpc("start");
  assert.equal(view.driveReadAccess, true);
  await h.viewer.rpc("call", { id: view.id, operation: "drive.search", input: { query: "  Team's \\ roadmap  ", page: "bound-cursor" } });
  assert.deepEqual(h.calls[0], ["drive.search", { query: "title contains 'Team\\'s \\\\ roadmap'", page: "bound-cursor" }]);
  await h.viewer.rpc("call", { id: view.id, operation: "drive.search", input: { query: "x' or fullText contains 'private" } });
  assert.equal(h.calls[1][1].query, "title contains 'x\\' or fullText contains \\'private'");
  for (const query of ["", "  ", "a".repeat(501), "line\nline", null])
    await assert.rejects(h.viewer.rpc("call", { id: view.id, operation: "drive.search", input: { query } }), /file title/);
  assert.equal(h.calls.length, 2);
  h.viewer.close();
});
