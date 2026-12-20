"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createMcpConnectors } = require("../src/mcp-connectors.cjs");
const { format } = require("../src/freefall.cjs");

const chat = { agentId: "prime", agentName: "Prime", conversationId: "chat" };
const run = "freefall_run_task";

test("native Freefall receipts must be one complete result for this runner", () => {
  const { checkFreefallResult } = require("../scripts/check-freefall-result.cjs");
  const data = { freefall:"0.3.0", os:process.platform, arch:process.arch, provider:"fake:fixture",
    syntheticDisplay:true, approved:5, declined:1, task:"completed", removed:true };
  const json = JSON.stringify(data);
  checkFreefallResult(json + "\n");
  assert.throws(() => checkFreefallResult("Downloading Electron binary...\n" + json));
  for (const delta of [{approved:4}, {removed:false}, {provider:"unknown"}, {os:"other"}, {extra:true}]) {
    assert.throws(() => checkFreefallResult(JSON.stringify({...data, ...delta})));
  }
});
const status = "freefall_task_status";
const task = { task_id: 2435556123456, state: "active", notes: [], title: "Find Print" };
const catalog = { [run]: ["text", "mode", "provider", "decider"], [status]: ["id"], freefall_tasks: [], freefall_stop: [],
  freefall_set_mode: ["mode"], freefall_observe: [], freefall_act: ["lines"], freefall_point: ["instruction"], freefall_decide: ["questions"], extra: [] };

function fixture() {
  let s = { conversations: [{ id: "chat", agentId: "prime", messages: [] }],
    personalAgents: { agents: [{ id: "prime", primary: true, connectors: ["previous"] }, { id: "other", connectors: [] }] } };
  const f = {
    get state() { return s; }, calls: [], opens: [], trust: 0, closed: 0,
    tools: Object.entries(catalog).map(([name, fields]) => ({
      name, annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: Object.fromEntries(fields.map(k => [k, k === "mode" ? { anyOf: [{ type: "string", enum: ["dry-run", "background", "drive", "guide"] }, { type: "null" }] } : { type: k === "id" ? "integer" : "string" }])) },
    })),
    result: { structuredContent: task, content: [{ type: "image", data: "screen-data" }] },
    protected: [], confirmations: 0,
    load() {
      const io = {
        getState: (select = value => value) => structuredClone(select(s)),
        updateState(fn) { const n = structuredClone(s); const r = fn(n); s = n; return r; },
      };
      f.privacy = require("../src/screen-privacy.cjs").createScreenPrivacy({
        ...io, protect: value => f.protected.push(value),
        confirmStopped: async () => { f.confirmations++; return f.confirm === true; },
      });
      f.grant = new AbortController();
      f.viewer = require("../src/google-workspace-viewer.cjs").createGoogleWorkspaceViewer({
        screenPrivacy: f.privacy, onClosed: () => true,
        acquireGrant: async () => ({ signal: f.grant.signal, scopes: ["https://www.googleapis.com/auth/gmail.readonly"] }),
        transport: { createTask: ({ signal }) => ({ signal, close() {} }) },
      });
      f.host = createMcpConnectors({
        ...io, screenPrivacy: f.privacy,
        trustCheck: async () => { f.trust++; return { decision: "allow", quote: "unused" }; },
        openClient: async (server, secrets) => {
          f.opens.push({ server, secrets });
          await f.openDelay?.();
          return {
            listTools: async () => ({ tools: f.tools }),
            callTool: async request => { f.calls.push(request); await f.callDelay?.(); return f.result; },
            close: async () => { f.closed++; },
          };
        },
      });
    },
    async add(p) { f.server = await f.host.rpc("addFreefall", { consent: true, ...p }); },
    call(tool, args, overrides) { return f.host.call({ ...chat, serverId: f.server.id, tool, args, ...overrides }); },
    approve(pendingId, extra) { return f.host.rpc("approve", { pendingId, ...extra }); },
  };
  f.load();
  return f;
}

test("Freefall is opt-in, fixed stdio, attached only to Prime and limited to known tools", async () => {
  const f = fixture();
  await assert.rejects(f.add({ consent: false }), /screen/);
  for (const executable of ["freefall mcp", "freefall --http", "bin/freefall", path.resolve("other.exe")])
    await assert.rejects(f.add({ executable }), /full path/);
  assert.equal(f.opens.length, 0);
  const executable = path.resolve("Local Apps", process.platform === "win32" ? "freefall.exe" : "freefall");
  await f.add({ executable, env: "X=Y", token: "unused", args: ["--http"], transport: "http" });
  const { id, tools, command, args, transport } = f.server;
  assert.deepEqual([command, args, transport], [executable, ["mcp"], "command"]);
  assert.deepEqual(f.opens[0].secrets, { env: {}, token: "" });
  assert.deepEqual(f.state.personalAgents.agents.map(a => a.connectors), [["previous", id], []]);
  assert.deepEqual(f.host.toolsFor([id]).map(t => t.tool), [run, status, "freefall_tasks", "freefall_stop"]);
  assert.ok(tools.every(t => t.policy === "ask"));
  assert.deepEqual(Object.keys(tools[0].schema.properties), ["text", "mode"]);
  await assert.rejects(f.add(), /already connected/);
  assert.deepEqual(f.calls, []);
  f.host.close();
});

test("Freefall submits the reviewed dry-run once and keeps submission separate from completion", async () => {
  const f = fixture();
  await f.add();
  const args = { text: "Find Print" };
  const request = await f.call(run, args);
  args.mode = "background";
  const view = await f.host.rpc("snapshot", { conversationId: chat.conversationId });
  assert.equal(view.pending[0].freefall, true);
  assert.deepEqual(view.pending[0].args, { text: args.text, mode: "dry-run" });
  assert.equal(f.trust, 0);
  assert.equal(f.calls.length, 0);
  f.host.close();
  f.load();
  const receipt = await f.approve(request.pendingId);
  assert.deepEqual(f.calls, [{ name: run, arguments: view.pending[0].args }]);
  assert.match(receipt.output, /accepted task 2435556123456.*Check its status/);
  assert.doesNotMatch(receipt.output, /screen-data|completed/i);
  assert.match(f.state.conversations[0].messages.at(-1).content, /accepted task/);
  await assert.rejects(f.approve(request.pendingId), /already handled/);
  assert.equal(f.calls.length, 1);
  f.host.close();
});

test("Freefall denies provider overrides, live pointer input, invalid IDs, persistent approval and unassigned agents", async () => {
  const f = fixture();
  await f.add();
  for (const args of [{ provider: "hosted" }, { decider: "remote" }, { user: true }, { mode: "drive" }, { mode: null }, { text: " " }])
    await assert.rejects(f.call(run, { text: "Find Print", ...args }));
  for (const id of [0, -1, 1.1, "4", Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(f.call(status, { id }));
  await assert.rejects(f.call("freefall_act", { lines: [] }));
  await assert.rejects(f.call("freefall_tasks", { extra: 1 }));
  await assert.rejects(f.call("freefall_stop", {}, { agentId: "other" }));
  await assert.rejects(f.call("freefall_stop", {}, { conversationId: "missing" }));
  await assert.rejects(f.host.rpc("setPolicy", { id: f.server.id, tool: run, policy: "allow" }), /each call/);
  const background = { mode: "background", text: "Find Print" };
  const request = await f.call(run, background);
  f.host.close();
  f.load();
  assert.equal((await f.approve(request.pendingId, { always: true })).status, "failed");
  assert.equal(f.opens.length, 1, "reject Always allow before opening the CLI again");
  assert.deepEqual(f.calls, []);
  const again = await f.call(run, background);
  await f.approve(again.pendingId);
  assert.deepEqual(f.calls, [{ name: run, arguments: background }]);
  f.host.close();
});

test("Freefall refresh preserves Off and blocks incompatible tools, stale grants and removed connectors", async () => {
  const f = fixture();
  const { mode } = f.tools[0].inputSchema.properties;
  delete f.tools[0].inputSchema.properties.mode;
  await assert.rejects(f.add(), /Incompatible/);
  assert.equal(f.closed, 1);
  assert.equal(f.state.mcpConnectors, undefined);
  f.tools[0].inputSchema.properties.mode = mode;
  await f.add();
  const id = f.server.id;
  await f.host.rpc("setPolicy", { id, tool: "freefall_tasks", policy: "off" });
  await f.host.rpc("refresh", { id });
  await assert.rejects(f.call("freefall_tasks", {}), /turned off/);
  const stale = await f.call(run, { text: "Preview" });
  f.tools[0].inputSchema.required = ["provider"];
  assert.equal((await f.host.rpc("refresh", { id })).status, "error");
  assert.deepEqual(f.host.toolsFor([id]), []);
  assert.equal((await f.approve(stale.pendingId)).status, "failed");
  f.tools[0].inputSchema.required = ["text"];
  await f.host.rpc("refresh", { id });
  const next = await f.call(run, { text: "Preview" });
  f.state.personalAgents.agents[0].connectors = [];
  assert.equal((await f.approve(next.pendingId)).status, "failed");
  f.state.personalAgents.agents[0].connectors = [id];
  const stop = await f.call("freefall_stop", {});
  await f.host.rpc("remove", { id });
  await assert.rejects(f.approve(stop.pendingId), /already handled/);
  assert.deepEqual(f.state.personalAgents.agents[0].connectors, []);
  assert.deepEqual(f.calls, []);
});

test("Freefall reports task questions and confirmed stops, and records uncertain outcomes without resubmitting", async () => {
  const f = fixture();
  await f.add();
  const done = { ...task, state: "done", outcome: "needs_input", notes: ["Which printer?"] };
  const list = format("freefall_tasks", {}, { structuredContent: { result: [done] } });
  assert.match(list, /needs your input.*Find Print/);
  assert.doesNotMatch(list, /Which printer/);
  assert.match(format(status, { id: done.task_id }, { content: [{ type: "text", text: JSON.stringify(done) }] }), /needs your input.*\nWhich printer/);
  const long = format(status, { id: done.task_id }, { structuredContent: { ...done, notes: ["x".repeat(13000)] } });
  assert.equal(long.length, 12000);
  assert.match(long, /More in Freefall\.$/);
  assert.throws(() => format(status, { id: done.task_id }, { structuredContent: { ...done, notes: null } }), /incomplete/);
  assert.throws(() => format(status, { id: 1 }, { structuredContent: done }), /different/);
  assert.throws(() => format("freefall_stop", {}, { structuredContent: { stopped: false } }), /not confirm/);
  f.result = { structuredContent: { stopped: true } };
  assert.match((await f.approve((await f.call("freefall_stop", {})).pendingId)).output, /acknowledged/);
  f.result = { structuredContent: { missing: "id" } };
  const input = { text: "Help", mode: "guide" };
  assert.equal((await f.approve((await f.call(run, input)).pendingId)).status, "unknown");
  assert.equal((await f.call(run, input)).effectStatus, "unknown");
  assert.equal(f.calls.length, 2);
  f.host.close();
});

test("a Google view blocks Freefall before approval and after a previously approved CLI starts opening", async t => {
  const f = fixture();
  await f.add();
  t.after(() => f.host.close());
  const pending = await f.call(run, { text: "Find Print" });
  f.host.close();
  f.load();
  const opened = Promise.withResolvers(), resume = Promise.withResolvers();
  f.openDelay = async () => { opened.resolve(); await resume.promise; };
  const approving = f.approve(pending.pendingId);
  await opened.promise;
  const { id } = await f.viewer.rpc("start");
  resume.resolve();
  const receipt = await approving;
  assert.equal(receipt.status, "failed");
  assert.match(receipt.error, /Close the Google/);
  assert.equal(f.calls.length, 0);
  for (const mode of ["dry-run", "guide", "background"])
    await assert.rejects(f.call(run, { mode, text: "Find Print" }), /Close the Google/);
  f.grant.abort(); // the UI has not yet removed the results
  await f.viewer.rpc("close", { id: "stale" });
  await assert.rejects(f.call(run, { text: "Preview" }), /Close the Google/);
  assert.deepEqual(f.protected, [true]);
  await f.viewer.rpc("close", { id });
  assert.deepEqual(f.protected, [true, false]);
  assert.equal((await f.approve((await f.call(run, { text: "Preview" })).pendingId)).status, "completed");
  assert.equal(f.calls.length, 1);
});

test("Freefall persists an in-flight screen reservation, accepts only matching terminal evidence after restart", async t => {
  const f = fixture();
  await f.add();
  t.after(() => f.host.close());
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  f.callDelay = async () => {
    assert.equal(f.state.freefallScreenTasks.length, 1);
    entered.resolve(); await resume.promise;
  };
  const starting = f.approve((await f.call(run, { text: "Find Print", mode: "background" })).pendingId);
  await entered.promise;
  await assert.rejects(f.viewer.rpc("start"), /Freefall/);
  assert.equal(f.confirmations, 0);
  resume.resolve();
  assert.equal((await starting).status, "completed");
  assert.equal(f.state.freefallScreenTasks[0].taskId, task.task_id);
  f.callDelay = null;
  f.host.close();
  f.load();
  await assert.rejects(f.viewer.rpc("start"), /Freefall/);
  assert.equal(f.confirmations, 0);
  f.result = { structuredContent: { stopped: true } };
  await f.approve((await f.call("freefall_stop", {})).pendingId);
  await assert.rejects(f.viewer.rpc("start"), /Freefall/);
  const done = { ...task, state: "done", outcome: "completed" };
  f.result = { structuredContent: { ...done, task_id: task.task_id + 1 } };
  await f.approve((await f.call(status, { id: task.task_id + 1 })).pendingId);
  await assert.rejects(f.viewer.rpc("start"), /Freefall/);
  f.result = { content: [{ type: "text", text: JSON.stringify(done) }] };
  await f.approve((await f.call(status, { id: task.task_id })).pendingId);
  const { id } = await f.viewer.rpc("start");
  await f.viewer.rpc("close", { id });
  assert.equal(f.state.freefallScreenTasks.length, 0);
});

test("a question ends the Freefall run only when done, and the viewer blocks the next run", async t => {
  const f = fixture();
  await f.add();
  t.after(() => f.host.close());
  const request = await f.call(run, { text: "Find Print", mode: "background" });
  assert.equal((await f.approve(request.pendingId)).status, "completed");
  // Freefall 0.3.0 reports a run that ended by asking the user as done.
  // The question describes the outcome and cannot independently end capture.
  for (const state of ["active", "queued", "done"]) {
    f.result = { structuredContent: { ...task, state, outcome: state === "done" ? "needs_input" : null, notes: state === "done" ? ["Which printer?"] : [] } };
    const receipt = await f.approve((await f.call(status, { id: task.task_id })).pendingId);
    assert.equal(receipt.status, "completed");
    if (state !== "done") await assert.rejects(f.viewer.rpc("start"), /Freefall/);
  }
  const { id } = await f.viewer.rpc("start");
  const count = f.calls.length;
  await assert.rejects(f.call(run, { text: "Use the office printer" }), /Close the Google/);
  assert.equal(f.calls.length, count);
  await f.viewer.rpc("close", { id });
  assert.equal(f.confirmations, 0);
});

for (const state of ["active", "queued"]) {
  test("a malformed " + state + " outcome keeps the screen task uncertain", async t => {
    const f = fixture();
    await f.add();
    t.after(() => f.host.close());
    const requested = await f.call(run, { text: "Find Print", mode: "background" });
    assert.equal((await f.approve(requested.pendingId)).status, "completed");
    f.result = { structuredContent: { ...task, state, outcome: "needs_input" } };
    const poll = await f.call(status, { id: task.task_id });
    assert.equal((await f.approve(poll.pendingId)).status, "unknown");
    assert.equal(f.state.freefallScreenTasks[0].taskId, task.task_id);
    await assert.rejects(f.viewer.rpc("start"), /Freefall/);
    assert.equal(f.confirmations, 0);
  });
}

test("Freefall malformed task receipts remain uncertain across removal and require an explicit check", async t => {
  const f = fixture();
  await f.add();
  t.after(() => f.host.close());
  f.result = { structuredContent: { broken: true } };
  assert.equal((await f.approve((await f.call(run, { text: "Guide me", mode: "guide" })).pendingId)).status, "unknown");
  await f.host.rpc("remove", { id: f.server.id });
  f.host.close();
  f.load();
  await assert.rejects(f.viewer.rpc("start"), /Freefall/);
  assert.equal(f.confirmations, 1);
  f.confirm = true;
  const { id } = await f.viewer.rpc("start");
  await f.viewer.rpc("close", { id });
  assert.equal(f.confirmations, 2);
});

test("pre-upgrade submissions and renderer lifetime are handled without reading Google", async t => {
  const f = fixture();
  await f.add();
  t.after(() => f.host.close());
  f.host.close();
  f.state.mcpConnectors.pending = [{ tool: run, status: "completed" }];
  f.load();
  await assert.rejects(f.viewer.rpc("start"), /Freefall/);
  f.confirm = true;
  const opening = f.viewer.rpc("start");
  await assert.rejects(f.call(run, { text: "Find Print" }), /Close the Google/);
  const { id } = await opening;
  f.viewer.close();
  assert.throws(() => f.privacy.checkTool("freefall_observe"), /Close the Google/);
  f.privacy.rendererGone();
  assert.doesNotThrow(() => f.privacy.checkTool(run));
  await f.viewer.rpc("close", { id });
  // An empty persisted list marks an already reconciled legacy receipt.
  f.host.close(); f.confirm = false; f.load();
  const again = await f.viewer.rpc("start");
  await f.viewer.rpc("close", { id: again.id });
  assert.equal(f.calls.length, 0);
});

test("simultaneous screen tasks only release their own holds across a SQLite reopen", async t => {
  const fs = require("node:fs"), os = require("node:os");
  const { openStore } = require("../src/store.cjs");
  const { createScreenPrivacy } = require("../src/screen-privacy.cjs");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-screen-test-"));
  let store = openStore(folder);
  t.after(() => { store.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  const init = () => createScreenPrivacy({ ...store, protect: () => {}, confirmStopped: async () => false });
  let guard = init();
  for (const n of [1, 2]) {
    const key = guard.begin("screen", run);
    guard.observe("screen", key, [{ task_id: n, state: "queued" }]);
    guard.finish(key);
  }
  store.close();
  store = openStore(folder);
  guard = init();
  guard.observe("other", undefined, [{ task_id: 2, state: "done" }]);
  guard.observe("screen", undefined, [{ task_id: 1, state: "stopped" }]);
  assert.deepEqual(store.getState().freefallScreenTasks.map(t => t.taskId), [2]);
  await assert.rejects(guard.openView("first"), /Freefall/);
  guard.observe("screen", undefined, [{ task_id: 2, state: "done" }]);
  await guard.openView("second");
  assert.throws(() => guard.begin("screen", run), /Close the Google/);
  guard.clearView("second");
});

test("a viewer without a live renderer releases on grant invalidation and reopen", async () => {
  const f = fixture();
  const view = require("../src/google-workspace-viewer.cjs").createGoogleWorkspaceViewer({
    screenPrivacy: f.privacy,
    acquireGrant: async () => ({ signal: f.grant.signal, scopes: ["https://www.googleapis.com/auth/gmail.readonly"] }),
    transport: { createTask: ({ signal }) => ({ signal, close() {} }) },
  });
  await view.rpc("start");
  await view.rpc("start");
  f.grant.abort();
  assert.deepEqual(f.protected, [true, false, true, false]);
  assert.doesNotThrow(() => f.privacy.checkTool(run));
  f.host.close();
});

test("viewer holds through sign-in refresh and releases after failed grant acquisition", async t => {
  const f = fixture();
  t.after(() => f.host.close());
  const grant = Promise.withResolvers();
  const waiting = require("../src/google-workspace-viewer.cjs").createGoogleWorkspaceViewer({
    screenPrivacy: f.privacy, acquireGrant: () => grant.promise,
  });
  const start = waiting.rpc("start");
  assert.throws(() => f.privacy.begin("screen", run), /Close the Google/);
  grant.reject(Error("No account"));
  await assert.rejects(start, /No account/);
  assert.deepEqual(f.protected, [true, false]);
  assert.doesNotThrow(() => f.privacy.checkTool(run));
});
