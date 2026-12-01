"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  http = require("node:http");
const { createPlatforms } = require("../src/platforms.cjs");
function store(extras = {}) {
  let state = {};
  return createPlatforms({
    getState: () => structuredClone(state),
    updateState: (fn) => fn(state),
    encrypt: (x) => "encrypted-" + x,
    decrypt: (x) => x.slice(10),
    ...extras,
  });
}
test("real MCP SDK negotiates a session, grants only listed resources, reads selected data and detects drift", async (t) => {
  const uri = "memo://sales/week",
    requests = [];
  let mime = "text/plain";
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const q = JSON.parse(raw);
    requests.push(q.method);
    assert.equal(req.headers.authorization, "Bearer example");
    const result = {
      initialize: {
        protocolVersion: "2025-11-25",
        capabilities: { resources: {}, tools: {} },
        serverInfo: { name: "fixture", version: "1" },
      },
      "tools/list": {
        tools: [{ name: "lookup", inputSchema: { type: "object" } }],
      },
      "resources/list": {
        resources: [{ uri, mimeType: mime, name: "Weekly note" }],
      },
      "resources/read": {
        contents: [{ uri, text: "Proof from the test server." }],
      },
    };
    if (q.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ jsonrpc: "2.0", id: q.id, result: result[q.method] }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const api = store(),
    s = await api("register", {
      kind: "mcp",
      name: "Notes",
      url: "http://127.0.0.1:" + server.address().port,
      token: "example",
    });
  assert.ok(!JSON.stringify(s).includes("encrypted-"));
  assert.equal(s.tools[0].name, "lookup");
  await assert.rejects(
    () => api("grant", { id: s.id, tool: "lookup" }),
    /resource/,
  );
  const g = await api("grant", { id: s.id, uri });
  assert.equal(
    (await api.runScheduled(new AbortController().signal))[0].result,
    "Proof from the test server.",
  );
  mime = "text/html";
  await assert.rejects(
    () => api("run", { id: s.id, grantId: g.id }),
    /changed/,
  );
  assert.equal(requests.filter((m) => m === "resources/read").length, 1);
  assert.equal(await api("revoke", { id: s.id, grantId: g.id }), true);
  assert.equal(
    (await api.runScheduled(new AbortController().signal)).length,
    0,
  );
});
test("A2A task lookup uses the advertised same-origin interface and checks the response ID", async () => {
  const calls = [];
  const api = store({
    fetchImpl: async (url, opts) => {
      calls.push({ url: String(url), opts });
      return Response.json(
        calls.length === 1
          ? {
              skills: [{ name: "Writing", id: "write" }],
              supportedInterfaces: [
                {
                  url: "https://example.org/rpc",
                  protocolBinding: "JSONRPC",
                  protocolVersion: "1.0",
                },
              ],
            }
          : { result: { id: "task-1", status: { state: "completed" } } },
      );
    },
  });
  const row = await api("register", {
    kind: "a2a",
    name: "Agent",
    url: "https://example.org",
  });
  assert.equal(row.skills.length, 1);
  assert.equal(
    (await api("readTask", { id: row.id, taskId: "task-1" })).state,
    "completed",
  );
  assert.equal(JSON.parse(calls[1].opts.body).method, "GetTask");
  await assert.rejects(
    () =>
      api("register", {
        kind: "mcp",
        name: "Unsafe",
        url: "http://example.org",
      }),
    /HTTPS/,
  );
  await assert.rejects(
    () => api("readTask", { id: row.id, taskId: ".." }),
    /valid task ID/,
  );
});
