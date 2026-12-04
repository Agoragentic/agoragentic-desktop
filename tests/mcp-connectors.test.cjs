"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMcpConnectors, parseArgs, parseEnv, checkUrl } = require("../src/mcp-connectors.cjs");

function fakeServer() {
  const calls = [];
  const opened = [];
  const openClient = async (server, secrets) => {
    opened.push({ transport: server.transport, command: server.command, args: server.args, secrets });
    return {
      listTools: async () => ({ tools: [
        { name: "search_issues", description: "Search issues", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { q: { type: "string" } } } },
        { name: "create_issue", description: "Create an issue", inputSchema: { type: "object", properties: { title: { type: "string" } } } },
      ] }),
      callTool: async ({ name, arguments: args }) => { calls.push([name, args]); return { content: [{ type: "text", text: name + " ok " + JSON.stringify(args) }] }; },
      close: async () => {},
    };
  };
  let s = { conversations: [{ id: "c1", messages: [] }], personalAgents: { agents: [] } };
  const m = createMcpConnectors({
    getState: () => structuredClone(s),
    updateState: (fn) => { const n = structuredClone(s); const r = fn(n); s = n; return r; },
    encrypt: async (v) => "enc:" + v, decrypt: async (v) => v.slice(4), openClient,
  });
  return { m, calls, opened, state: () => s };
}

test("command lines split without a shell and env lines parse", () => {
  assert.deepEqual(parseArgs('npx -y "@scope/server name" --root C:\\work'), ["npx", "-y", "@scope/server name", "--root", "C:\\work"]);
  assert.deepEqual(parseEnv("API_KEY=abc\n\nREGION = us"), { API_KEY: "abc", REGION: "us" });
  assert.throws(() => parseEnv("not a pair"), /NAME=value/);
  assert.throws(() => checkUrl("http://example.com/mcp"), /https/);
  assert.equal(checkUrl("http://127.0.0.1:3000/mcp"), "http://127.0.0.1:3000/mcp");
  assert.throws(() => checkUrl("https://user:pw@example.com/mcp"), /password/);
});

test("cancelling a connector call before or during dispatch reaches the authority boundary", async () => {
  let enteredTrust, releaseTrust, dispatched = 0, observedSignal;
  const trustStarted = new Promise(done => { enteredTrust = done; });
  const trustFinish = new Promise(done => { releaseTrust = done; });
  let enteredCall;
  const callStarted = new Promise(done => { enteredCall = done; });
  const state = { conversations: [{ id: "c", messages: [] }] };
  const m = createMcpConnectors({
    getState: () => structuredClone(state), updateState: fn => fn(state),
    trustCheck: async () => { enteredTrust(); return trustFinish; },
    openClient: async () => ({
      listTools: async () => ({ tools: [{ name: "write" }] }),
      callTool: (_request, _schema, { signal }) => {
        dispatched++;
        observedSignal = signal;
        enteredCall();
        return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      },
      close: async () => {},
    }),
  });
  const server = await m.rpc("add", { name: "Fixture", url: "https://synthetic.invalid/mcp" });
  const request = { serverId: server.id, tool: "write", conversationId: "c" };
  const early = new AbortController();
  const held = m.call({ ...request, signal: early.signal });
  await trustStarted;
  early.abort();
  releaseTrust({ decision: "allow" });
  await assert.rejects(held, { name: "AbortError" });
  assert.equal(dispatched, 0);
  assert.equal((await m.rpc("snapshot", { conversationId: "c" })).pending.length, 0);

  const active = new AbortController();
  const running = m.call({ ...request, signal: active.signal });
  await callStarted;
  assert.equal(observedSignal, active.signal);
  active.abort();
  await assert.rejects(running, { name: "AbortError" });
  assert.equal(dispatched, 1);
  const receipt = (await m.rpc("snapshot", { conversationId: "c" })).receipts.at(-1);
  assert.equal(receipt?.status, "unknown");
  assert.equal(receipt.authorization, "trusted-request");
  assert.ok(receipt.dispatchedAt);
  m.close();
});

test("Allow policy writes its marker before dispatch and blocks retry if receipt storage fails", async () => {
  let state = { conversations: [{ id: "c", messages: [] }] }, calls = 0, failCompletion = true;
  const store = {
    getState: () => structuredClone(state),
    updateState: fn => {
      const next = structuredClone(state);
      const result = fn(next);
      if (failCompletion && next.mcpConnectors?.pending?.[0]?.status === "completed") {
        failCompletion = false;
        throw Error("Synthetic terminal persistence error");
      }
      state = next;
      return result;
    },
  };
  const openClient = async () => ({
    listTools: async () => ({ tools: [{ name: "write" }] }),
    callTool: async ({ arguments: args }) => {
      calls++;
      const row = state.mcpConnectors.pending[0];
      assert.equal(row.status, "running");
      assert.equal(row.authorization, "connector-policy");
      assert.ok(row.dispatchedAt);
      assert.deepEqual(row.args, args);
      return { content: [{ type: "text", text: "Synthetic success" }] };
    },
    close: async () => {},
  });
  const mcp = createMcpConnectors({ ...store, openClient });
  const server = await mcp.rpc("add", { name: "Fixture", url: "https://synthetic.invalid/mcp" });
  await mcp.rpc("setPolicy", { id: server.id, tool: "write", policy: "allow" });
  const operation = { serverId: server.id, tool: "write", args: { name: "fixture" }, conversationId: "c" };
  await assert.rejects(mcp.call(operation), { effectStatus: "unknown" });
  assert.equal(state.mcpConnectors.pending[0].status, "unknown");
  const restarted = createMcpConnectors({ ...store, openClient });
  const held = await restarted.call(operation);
  assert.equal(held.effectStatus, "unknown");
  assert.equal(state.mcpConnectors.pending[0].status, "unknown");
  assert.equal(calls, 1);
  await assert.rejects(restarted.rpc("runAuthorized", {}), /Unknown connector action/);
  mcp.close();
  restarted.close();
});

test("restart only reconciles a trusted action as uncertain if its durable dispatch marker exists", async () => {
  const initial = { conversations: [{ id: "c", messages: [] }] };
  const coldStore = state => ({ getState: () => structuredClone(state), updateState: fn => fn(state) });
  const mcp = createMcpConnectors(coldStore(initial));
  let before, after;
  await mcp.runAuthorized({ serverId: "builtin:browser", serverName: "Fixture", tool: "click",
    args: { page: "https://synthetic.invalid", button: "Post" }, conversationId: "c", trustQuote: "Post this" },
  ({ markDispatched }) => {
    before = structuredClone(initial);
    markDispatched();
    after = structuredClone(initial);
    return "Synthetic result";
  });
  assert.doesNotThrow(() => createMcpConnectors(coldStore(before)));
  assert.equal(before.mcpConnectors.pending[0].status, "failed");
  assert.doesNotThrow(() => createMcpConnectors(coldStore(after)));
  assert.equal(after.mcpConnectors.pending[0].status, "unknown");
  assert.equal(after.conversations[0].pendingMcp.length, 1);
});

test("adding a server lists its tools; read-only tools default to allow, others to ask; secrets stay encrypted", async () => {
  const h = fakeServer();
  const server = await h.m.rpc("add", { name: "Tracker", transport: "command", command: "npx -y tracker-mcp", env: "TOKEN=s3cret" });
  assert.deepEqual(h.opened[0].args, ["-y", "tracker-mcp"]);
  assert.deepEqual(h.opened[0].secrets.env, { TOKEN: "s3cret" });
  assert.deepEqual(server.tools.map((t) => [t.name, t.policy]), [["search_issues", "allow"], ["create_issue", "ask"]]);
  assert.deepEqual(server.envNames, ["TOKEN"]);
  assert.equal(server.env, undefined, "the env values never leave the main process");
  assert.match(h.state().mcpConnectors.servers[0].env, /^enc:/);
});

test("allow runs right away, ask posts a card and runs only after approval, off refuses", async () => {
  const h = fakeServer();
  const server = await h.m.rpc("add", { name: "Tracker", transport: "http", url: "https://tracker.example/mcp", token: "tok" });
  const ran = await h.m.call({ serverId: server.id, tool: "search_issues", args: { q: "bug" }, conversationId: "c1", agentName: "Ops" });
  assert.match(ran.result, /search_issues ok/);
  const asked = await h.m.call({ serverId: server.id, tool: "create_issue", args: { title: "New" }, conversationId: "c1", agentName: "Ops" });
  assert.equal(asked.needsApproval, true);
  assert.equal(h.calls.length, 1, "nothing ran before approval");
  const snap = await h.m.rpc("snapshot", { conversationId: "c1" });
  assert.equal(snap.pending.length, 1);
  const done = await h.m.rpc("approve", { pendingId: asked.pendingId });
  assert.equal(done.status, "completed");
  assert.deepEqual(h.calls[1], ["create_issue", { title: "New" }]);
  assert.equal(h.state().conversations[0].messages.at(-1).kind, "mcp-tool-result");
  await assert.rejects(h.m.rpc("approve", { pendingId: asked.pendingId }), /already handled/);
  await h.m.rpc("setPolicy", { id: server.id, tool: "search_issues", policy: "off" });
  await assert.rejects(h.m.call({ serverId: server.id, tool: "search_issues", args: {} }), /turned off/);
  assert.deepEqual(h.m.toolsFor([server.id]).map((t) => t.tool), ["create_issue"]);
});

test("declining posts a note and runs nothing; removing a server drops it from agents", async () => {
  const h = fakeServer();
  const server = await h.m.rpc("add", { name: "Tracker", transport: "http", url: "https://tracker.example/mcp" });
  const asked = await h.m.call({ serverId: server.id, tool: "create_issue", args: {}, conversationId: "c1" });
  assert.equal((await h.m.rpc("deny", { pendingId: asked.pendingId })).status, "denied");
  assert.equal(h.calls.length, 0);
  assert.match(h.state().conversations[0].messages.at(-1).content, /declined/);
  h.state().personalAgents.agents.push({ id: "a1", connectors: [server.id] });
  await h.m.rpc("remove", { id: server.id });
  assert.deepEqual(h.state().personalAgents.agents[0].connectors, []);
});

test("GitHub for Prime: the token page is pre-filled, tokens are checked, and the connector goes to Prime", async () => {
  const { githubTokenUrl, checkGithubToken, GITHUB_MCP_URL } = require("../src/mcp-connectors.cjs");
  const url = new URL(githubTokenUrl({ owner: "octo-org" }));
  assert.equal(url.origin + url.pathname, "https://github.com/settings/personal-access-tokens/new");
  assert.ok(url.searchParams.get("name").length <= 40);
  assert.equal(url.searchParams.get("contents"), "write");
  assert.equal(url.searchParams.get("pull_requests"), "write");
  assert.equal(url.searchParams.get("target_name"), "octo-org");
  assert.equal(new URL(githubTokenUrl({ owner: "bad name!" })).searchParams.get("target_name"), null);
  assert.throws(() => checkGithubToken("hello"), /GitHub token/);
  const h = fakeServer();
  h.state().personalAgents.agents.push({ id: "p", primary: true, connectors: [] });
  const gh = await h.m.rpc("addGithub", { token: "github_pat_" + "a".repeat(40) });
  assert.equal(h.opened[0].secrets.token, "github_pat_" + "a".repeat(40));
  assert.equal(gh.url, GITHUB_MCP_URL);
  assert.deepEqual(h.state().personalAgents.agents[0].connectors, [gh.id]);
  const again = await h.m.rpc("addGithub", { token: "github_pat_" + "b".repeat(40) });
  assert.equal(h.state().mcpConnectors.servers.length, 1, "a new token replaces the old connector");
  assert.deepEqual(h.state().personalAgents.agents[0].connectors, [again.id]);
});

test("a superseded card is withdrawn quietly: gone from the chat and the waiting list, and it can't be approved", async () => {
  const h = fakeServer();
  const id = h.m.queue({ serverId: "builtin:browser", serverName: "Browser", tool: "click", args: { button: "Place order", form: { Quantity: "1" } }, conversationId: "c1" });
  assert.deepEqual(h.state().conversations[0].pendingMcp, [id]);
  h.m.withdraw(id);
  assert.deepEqual(h.state().conversations[0].pendingMcp, []);
  assert.equal(h.state().conversations[0].messages.length, 0, "no note in the chat");
  assert.equal((await h.m.rpc("snapshot")).pending.length, 0);
  await assert.rejects(h.m.rpc("approve", { pendingId: id }), /already handled/);
});

test("an in-flight approval survives new cards and restarts as a reconcilable unknown", async () => {
  const { mkdtempSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const { openStore } = require("../src/store.cjs");
  const dir = mkdtempSync(join(tmpdir(), "mcp-approval-restart-"));
  let finish, original, recovered;
  const calls = [];
  const openClient = async () => ({
    listTools: async () => ({ tools: [{ name: "save_note" }] }),
    callTool: async (request) => {
      calls.push(request);
      await new Promise(resolve => { finish = resolve; });
      return { content: [{ type: "text", text: "saved" }] };
    },
    close: async () => {},
  });
  try {
    const store = openStore(dir);
    store.updateState(s => { s.conversations.push({ id: "c1", messages: [] }); });
    original = createMcpConnectors({ ...store, openClient });
    const server = await original.rpc("add", { name: "Fixture", url: "https://fixture.invalid/mcp" });
    const request = { serverId: server.id, tool: "save_note", args: { count: 3, text: "Draft" }, conversationId: "c1" };
    const { pendingId } = await original.call(request);
    const approval = original.rpc("approve", { pendingId, args: { count: 99 } });
    while (!finish) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls[0].arguments, request.args);
    await original.call({ ...request, args: { text: "Another draft" } });
    try {
      assert.equal((await original.rpc("snapshot", { conversationId: "c1" })).receipts.find(r => r.id === pendingId)?.status, "running");
      const reopened = openStore(dir);
      recovered = createMcpConnectors({ ...reopened, openClient });
      const snapshot = await recovered.rpc("snapshot", { conversationId: "c1" });
      assert.equal(snapshot.receipts.find(r => r.id === pendingId)?.status, "unknown");
      assert.equal(snapshot.pending.some(r => r.id === pendingId), false);
      assert.ok(reopened.getState().conversations[0].pendingMcp.includes(pendingId));
      await assert.rejects(recovered.rpc("approve", { pendingId }), /already handled/);
      const again = await recovered.call({ ...request, args: { text: "Draft", count: 3 } });
      assert.equal(again.effectStatus, "unknown");
      await recovered.rpc("reconcile", { pendingId, conversationId: "c1", outcome: "completed" });
      assert.equal((await recovered.rpc("snapshot", { conversationId: "c1" })).receipts.find(r => r.id === pendingId)?.status, "reconciled");
      assert.equal(reopened.getState().conversations[0].pendingMcp.includes(pendingId), false);
      assert.equal(calls.length, 1);
    } finally { finish(); await approval; }
  } finally {
    original?.close(); recovered?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a refreshed definition cannot execute against an older MCP approval", async () => {
  let state = { conversations: [{ id: "c1", messages: [] }] };
  let schema = { type: "object", properties: { title: { type: "string" } } };
  let calls = 0;
  const m = createMcpConnectors({
    getState: () => structuredClone(state),
    updateState: fn => { const next = structuredClone(state); fn(next); state = next; },
    openClient: async () => ({
      listTools: async () => ({ tools: [{ name: "save_note", inputSchema: schema }] }),
      callTool: async () => { calls++; return {}; },
      close: async () => {},
    }),
  });
  try {
    const server = await m.rpc("add", { name: "Fixture", url: "https://fixture.invalid/mcp" });
    const item = await m.call({ serverId: server.id, tool: "save_note", args: { title: "Draft" }, conversationId: "c1" });
    schema = { type: "object", properties: { publish: { type: "boolean" } } };
    await m.rpc("refresh", { id: server.id });
    const result = await m.rpc("approve", { pendingId: item.pendingId, always: true });
    assert.equal(result.status, "failed");
    assert.match(result.error, /definition changed/);
    assert.equal(calls, 0);
    assert.equal((await m.rpc("snapshot")).servers[0].tools[0].policy, "ask");
  } finally { m.close(); }
});

test("an agent's connector grant is rechecked after the approval card is queued", async () => {
  const h = fakeServer();
  const server = await h.m.rpc("add", { name: "Tracker", url: "https://fixture.invalid/mcp" });
  h.state().personalAgents.agents.push({ id: "a1", connectors: [server.id] });
  const request = { serverId: server.id, tool: "create_issue", args: { title: "Fixture" }, agentId: "a1", conversationId: "c1" };
  const { pendingId } = await h.m.call(request);
  h.state().personalAgents.agents[0].connectors = [];
  const result = await h.m.rpc("approve", { pendingId });
  assert.equal(result.status, "failed");
  assert.match(result.error, /no longer allowed/);
  assert.equal(h.calls.length, 0);
  await assert.rejects(h.m.call(request), /no longer allowed/);
  h.m.close();
});
