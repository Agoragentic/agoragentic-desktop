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
