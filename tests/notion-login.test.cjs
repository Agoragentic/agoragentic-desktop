"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createNotionHosted } = require("../src/notion-hosted.cjs");
function fixture() {
  let state = {},
    opened = [];
  const json = (v) =>
    new Response(JSON.stringify(v), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  const fetchImpl = async (input) => {
    const u = new URL(
      typeof input === "string" ? input : input?.url || input?.href,
    );
    if (u.pathname.includes("oauth-protected-resource"))
      return json({ authorization_servers: ["https://mcp.notion.com"] });
    if (u.pathname.includes("oauth-authorization-server"))
      return json({
        issuer: "https://mcp.notion.com",
        authorization_endpoint: "https://mcp.notion.com/authorize",
        token_endpoint: "https://mcp.notion.com/token",
        registration_endpoint: "https://mcp.notion.com/register",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"],
        code_challenge_methods_supported: ["S256"],
      });
    if (u.pathname === "/register")
      return json({
        client_id: "client_1",
        redirect_uris: ["http://127.0.0.1"],
        token_endpoint_auth_method: "none",
      });
    if (u.pathname === "/token")
      return json({
        access_token: "access_live",
        refresh_token: "refresh_live",
        expires_in: 3600,
        token_type: "bearer",
      });
    throw Error("unexpected fixture URL " + u.href);
  };
  return {
    getState: () => state,
    updateState: (f) => {
      const n = structuredClone(state);
      f(n);
      state = n;
    },
    encrypt: (v) => "enc:" + v,
    decrypt: (v) => v.slice(4),
    openExternal: async (u) => opened.push(u),
    fetchImpl,
    opened,
    state: () => state,
  };
}
async function waitFor(fn) {
  for (let i = 0; i < 100; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw Error("fixture timeout");
}
test("Notion DCR login binds localhost callback state and stores encrypted tokens", async () => {
  const h = fixture();
  const notion = createNotionHosted(h);
  const starting = notion.connect();
  await waitFor(() => h.opened.length);
  await starting;
  const auth = new URL(h.opened[0]);
  const redirect = new URL(auth.searchParams.get("redirect_uri"));
  const wrong = await fetch(
    `http://127.0.0.1:${redirect.port}/notion/callback?state=wrong&code=bad`,
  );
  assert.equal(wrong.status, 400);
  const correct = await fetch(
    `http://127.0.0.1:${redirect.port}/notion/callback?state=${encodeURIComponent(auth.searchParams.get("state"))}&code=code_1`,
  );
  assert.equal(correct.status, 200);
  assert.match(h.state().notionHosted, /^enc:/);
  assert.match(h.state().notionHosted, /access_live/);
  assert.equal(notion.status().connected, true);
  notion.close();
});
test("Notion login uses loopback callback and stale sessions fail", async () => {
  const h = fixture();
  const notion = createNotionHosted(h);
  const p = notion.connect();
  await waitFor(() => h.opened.length);
  await p;
  const auth = new URL(h.opened[0]);
  const redirect = new URL(auth.searchParams.get("redirect_uri"));
  assert.equal(redirect.hostname, "127.0.0.1");
  notion.cancel();
  await assert.rejects(() =>
    fetch(
      `${redirect.origin}${redirect.pathname}?state=${auth.searchParams.get("state")}&code=late`,
    ),
  );
  notion.close();
});
