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
    load() {
      f.host = createMcpConnectors({
        getState: () => structuredClone(s),
        updateState(fn) { const n = structuredClone(s); const r = fn(n); s = n; return r; },
        trustCheck: async () => { f.trust++; return { decision: "allow", quote: "unused" }; },
        openClient: async (server, secrets) => {
          f.opens.push({ server, secrets });
          return {
            listTools: async () => ({ tools: f.tools }),
            callTool: async request => { f.calls.push(request); return f.result; },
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
