"use strict";
const crypto = require("node:crypto");
const { sha256Ref } = require("./risk-fork/canonical.mjs");
function endpoint(value) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  )
    throw Error("Use a credential-free HTTPS endpoint or local HTTP URL.");
  return url;
}
async function boundedResponse(response) {
  if (!response.body) return response;
  const reader = response.body.getReader();
  let size = 0;
  return new Response(
    new ReadableStream({
      async pull(controller) {
        try {
          const packet = await reader.read();
          if (packet.done) {
            controller.close();
            return;
          }
          size += packet.value.byteLength;
          if (size > 262144) {
            await reader.cancel();
            controller.error(Error("Platform response exceeds 256 KiB."));
            return;
          }
          controller.enqueue(packet.value);
        } catch (e) {
          controller.error(e);
        }
      },
      cancel() {
        return reader.cancel();
      },
    }),
    {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    },
  );
}
const stamp = () => new Date().toISOString();
function createPlatforms({
  getState,
  updateState,
  encrypt,
  decrypt,
  fetchImpl = fetch,
  saveMarkdown,
  openMcp,
}) {
  const rows = () => getState().platforms?.servers || [];
  const find = (id) => {
    const row = rows().find((s) => s.id === id);
    if (!row) throw Error("Unknown platform.");
    return row;
  };
  const edit = (fn) =>
    updateState((s) => {
      s.platforms ??= { servers: [] };
      return fn(s.platforms.servers);
    });
  const change = (id, fn) =>
    edit((rows) => {
      const s = rows.find((x) => x.id === id);
      if (!s) throw Error("Unknown platform.");
      return fn(s);
    });
  const visible = ({ token, sessionId, attestation, ...row }) => row;
  async function access(server, input, options = {}, signal) {
    const url = endpoint(server.url),
      target = new URL(
        typeof input === "string" || input instanceof URL ? input : input.url,
      );
    if (target.origin !== url.origin || target.username || target.password)
      throw Error("Platform origin changed.");
    const headers = new Headers(options.headers);
    if (server.token)
      headers.set("Authorization", "Bearer " + (await decrypt(server.token)));
    const signals = [options.signal, signal, AbortSignal.timeout(16000)].filter(
      Boolean,
    );
    const response = await fetchImpl(target, {
      ...options,
      headers,
      redirect: "error",
      signal: AbortSignal.any(signals),
    });
    return boundedResponse(response);
  }
  async function mcp(server, action, signal) {
    if (openMcp) return openMcp(server, action, signal);
    const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
    const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
    const client = new Client({
      name: "agoragentic-desktop",
      version: "0.3.0",
    });
    const transport = new StreamableHTTPClientTransport(endpoint(server.url), {
      fetch: (url, opts) => access(server, url, opts, signal),
    });
    try {
      await client.connect(transport);
      return await action(client);
    } finally {
      await client.close().catch(() => {});
    }
  }
  async function discover(server, signal) {
    if (server.kind === "mcp")
      return mcp(
        server,
        async (client) => {
          const caps = client.getServerCapabilities() || {};
          const tools = caps.tools
            ? (await client.listTools()).tools
                .slice(0, 50)
                .map((t) => ({
                  name: t.name.slice(0, 120),
                  description: String(t.description || "").slice(0, 300),
                  schemaHash: sha256Ref(t.inputSchema),
                  readOnly: t.annotations?.readOnlyHint === true,
                }))
            : [];
          const resources = caps.resources
            ? (await client.listResources()).resources
                .filter((r) => r.uri && r.uri.length <= 1500)
                .slice(0, 50)
                .map((r) => ({
                  uri: r.uri,
                  name: String(r.name || r.uri).slice(0, 200),
                  mimeType: String(r.mimeType || "").slice(0, 120),
                }))
            : [];
          return { tools, resources };
        },
        signal,
      );
    const response = await access(
      server,
      new URL("/.well-known/agent-card.json", server.url),
      {},
      signal,
    );
    if (!response.ok)
      throw Error("Agent card unavailable (" + response.status + ").");
    const card = await response.json(),
      base = endpoint(server.url);
    const options = card.supportedInterfaces || [
      {
        url: card.url || base.href,
        protocolBinding: card.preferredTransport || "JSONRPC",
        protocolVersion: card.protocolVersion || "0.3",
      },
    ];
    const channel = options.find((o) => {
      try {
        return (
          endpoint(o.url).origin === base.origin &&
          ["JSONRPC", "JSON-RPC", "HTTP+JSON", "REST"].includes(
            String(o.protocolBinding).toUpperCase(),
          ) &&
          !o.tenant
        );
      } catch {
        return false;
      }
    });
    return {
      skills: (card.skills || [])
        .slice(0, 50)
        .map((s) => ({
          id: String(s.id).slice(0, 120),
          name: String(s.name).slice(0, 200),
        })),
      channel: channel
        ? {
            url: endpoint(channel.url).href,
            binding: channel.protocolBinding,
            version: channel.protocolVersion || card.protocolVersion || "1.0",
          }
        : null,
    };
  }
  async function refresh(id) {
    const row = find(id),
      fields = await discover(row);
    change(id, (s) => Object.assign(s, fields, { lastSeen: stamp() }));
    return visible(find(id));
  }
  async function run(id, grantId, signal) {
    const row = find(id),
      grant = row.grants?.find((g) => g.id === grantId);
    if (!grant) throw Error("Unknown grant.");
    if (!grant.uri)
      throw Error(
        "Risk Fork requires trusted execution for external tools. Select a published text resource to read.",
      );
    return mcp(
      row,
      async (client) => {
        const list = await client.listResources();
        const resource = list.resources.find((r) => r.uri === grant.uri);
        if (
          !resource ||
          sha256Ref({
            uri: resource.uri,
            mimeType: resource.mimeType || "",
          }) !== grant.fingerprint
        )
          throw Error("Resource changed. Refresh and grant it again.");
        if (!find(id).grants.some((g) => g.id === grantId))
          throw Error("Grant revoked.");
        const response = await client.readResource({ uri: grant.uri });
        const content = response.contents
          .filter((c) => c.uri === grant.uri && typeof c.text === "string")
          .slice(0, 2)
          .map((c) => c.text.slice(0, 4000))
          .join("\n")
          .trim();
        if (!content) throw Error("The resource returned no text.");
        if (!find(id).grants.some((g) => g.id === grantId))
          throw Error("Grant revoked.");
        return {
          id: grantId,
          serverId: id,
          title: resource.name,
          status: "ok",
          result: content.slice(0, 6000),
          at: stamp(),
        };
      },
      signal,
    );
  }
  const rpc = async (action, p = {}) => {
    if (action === "snapshot") return { servers: rows().map(visible) };
    if (action === "register") {
      if (!["mcp", "a2a"].includes(p.kind) || !String(p.name || "").trim())
        throw Error("Choose a platform type and name.");
      if (rows().length >= 32)
        throw Error("The workspace supports 32 platforms.");
      const row = {
        id: crypto.randomUUID(),
        kind: p.kind,
        name: String(p.name).trim().slice(0, 120),
        url: endpoint(p.url).href,
        tools: [],
        resources: [],
        grants: [],
        skills: [],
      };
      if (p.token) {
        if (
          typeof p.token !== "string" ||
          p.token.length > 8192 ||
          /\s/.test(p.token)
        )
          throw Error("Invalid access token.");
        row.token = await encrypt(p.token);
      }
      Object.assign(row, await discover(row), { lastSeen: stamp() });
      edit((rows) => rows.push(row));
      return visible(row);
    }
    const server = find(p.id);
    if (action === "refresh") return refresh(server.id);
    if (action === "forget") {
      edit((rows) =>
        rows.splice(
          rows.findIndex((s) => s.id === p.id),
          1,
        ),
      );
      return true;
    }
    if (action === "grant") {
      const res = server.resources?.find((r) => r.uri === p.uri);
      if (!res) throw Error("Select a published MCP resource.");
      return change(p.id, (s) => {
        s.grants ??= [];
        const prior = s.grants.find((g) => g.uri === res.uri);
        if (prior) return prior;
        if (s.grants.length >= 12)
          throw Error("At most twelve resource grants per server.");
        const grant = {
          id: crypto.randomUUID(),
          uri: res.uri,
          label: res.name,
          fingerprint: sha256Ref({
            uri: res.uri,
            mimeType: res.mimeType || "",
          }),
        };
        s.grants.push(grant);
        return grant;
      });
    }
    if (action === "revoke") {
      change(p.id, (s) => {
        s.grants = s.grants.filter((g) => g.id !== p.grantId);
      });
      return true;
    }
    if (action === "run") return run(p.id, p.grantId);
    if (action === "readTask") {
      if (server.kind !== "a2a" || !server.channel)
        throw Error(
          "This agent did not advertise a supported same-origin interface.",
        );
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(p.taskId || ""))
        throw Error("Enter a valid task ID.");
      const ch = server.channel,
        rest = ["HTTP+JSON", "REST"].includes(ch.binding.toUpperCase()),
        url = rest
          ? ch.url.replace(/\/$/, "") + "/tasks/" + encodeURIComponent(p.taskId)
          : ch.url;
      const options = {
        method: rest ? "GET" : "POST",
        headers: {
          "Content-Type": "application/json",
          "A2A-Version": ch.version,
        },
      };
      if (!rest)
        options.body = JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: ch.version.startsWith("0.") ? "tasks/get" : "GetTask",
          params: { id: p.taskId, historyLength: 0 },
        });
      const response = await access(server, url, options);
      if (!response.ok)
        throw Error("Task lookup failed (" + response.status + ").");
      const data = await response.json(),
        task = rest ? data : data.result;
      if (!task || task.id !== p.taskId)
        throw Error("Agent returned an unexpected task.");
      return { id: task.id, state: task.status?.state, at: stamp() };
    }
    if (action === "handoff")
      return saveMarkdown(
        "Agent handoff.md",
        String(p.text || "").slice(0, 50000),
      );
    throw Error("Unknown platform action.");
  };
  rpc.runScheduled = async (signal) => {
    const results = [];
    for (const s of rows())
      for (const g of s.grants || []) {
        if (results.length >= 3) return results;
        signal.throwIfAborted();
        try {
          results.push(await run(s.id, g.id, signal));
        } catch (e) {
          results.push({ id: g.id, status: "failed", error: e.message });
        }
      }
    return results;
  };
  return rpc;
}
module.exports = { createPlatforms };
