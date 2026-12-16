"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { createManagedAccounts } = require("../src/managed-accounts.cjs");
const { createComposio } = require("../src/composio.cjs");
function fixture(alter = () => {}) {
  let state = {},
    link,
    opened;
  const requests = [];
  let provider = "github";
  const io = {
    getState: () => structuredClone(state),
    updateState(fn) {
      const next = structuredClone(state);
      const result = fn(next);
      state = next;
      return result;
    },
    encrypt: (v) => Buffer.from(v).toString("base64"),
    decrypt: (v) => Buffer.from(v, "base64").toString(),
    openExternal: async (url) => {
      opened = url;
    },
    env: {},
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).origin, "https://backend.composio.dev");
      assert.equal(options.headers["x-api-key"], "example-synthetic-project-secret");
      const p = new URL(url).pathname.replace("/api/v3.1", "");
      const b = options.body && JSON.parse(options.body);
      requests.push([options.method, p, b]);
      let data;
      if (p === "/auth_configs" && options.method === "GET")
        data = { items: [] };
      else if (p === "/auth_configs") {
        provider = b.toolkit.slug;
        data = {
          toolkit: { slug: provider },
          auth_config: { id: "ac_fixture", is_composio_managed: true },
        };
      } else if (p.endsWith("/link")) {
        link = b;
        data = {
          connected_account_id: "ca_fixture",
          redirect_url: "https://connect.composio.dev/link/fixture",
          expires_at: new Date(Date.now() + 300000).toISOString(),
        };
      } else if (p.endsWith("/proxy")) {
        assert.equal(b.connected_account_id, "ca_fixture");
        assert.equal(b.method, "GET");
        assert.match(b.endpoint, /api.github.com\/user\/repos/);
        data = {
          status: 200,
          data: [
            { full_name: "demo/project", private: true, secret: "exclude" },
          ],
        };
      } else if (options.method === "GET")
        data = {
          id: "ca_fixture",
          user_id: link.user_id,
          toolkit: { slug: provider },
          auth_config: { id: "ac_fixture" },
          status: "ACTIVE",
        };
      else data = { success: true };
      alter(p, data, options);
      return Response.json(data);
    },
  };
  return {
    io,
    state: () => state,
    link: () => link,
    opened: () => opened,
    requests,
  };
}
test("managed workspace connects, receives real loopback, verifies identity, reads typed GitHub data and revokes", async (t) => {
  // A slow local machine can run the polling interval before the callback.
  // Keep the fake provider pending until the real browser-return handler runs.
  let returned = false;
  const f = fixture((p, data) => {
    if (!returned && data.status === "ACTIVE") data.status = "PENDING";
  });
  f.io.onReturn = () => { returned = true; };
  const m = createManagedAccounts(f.io);
  t.after(() => m.close());
  await m.rpc("configure", { apiKey: "example-synthetic-project-secret" });
  await m.rpc("connect", { provider: "github" });
  assert.match(f.opened(), /^https:\/\/connect.composio.dev/);
  const url = f.link().callback_url;
  assert.equal((await fetch(new URL("/unknown", url))).status, 404);
  assert.equal((await fetch(url)).status, 200);
  await m.rpc("status", { provider: "github" });
  assert.equal(
    (await m.snapshot()).providers.find((p) => p.id === "github").connected,
    true,
  );
  await assert.rejects(m.read("github", true, () => false), /cancelled/);
  assert.equal(f.state().connections?.records?.length || 0, 0);
  const evidence = async () => (await m.snapshot()).providers.find(p => p.id === "github").evidence;
  assert.equal((await evidence()).lastReadAt, null);
  const record = await m.read("github", true);
  assert.deepEqual(await evidence(), { connection: "connected", source: "Composio",
    previousReadAt: null, scope: "Account read", lastReadAt: record.observedAt });
  assert.ok(record.id);
  assert.equal(
    f.state().connections.records[0].data.repositories[0].full_name,
    "demo/project",
  );
  assert.ok(!JSON.stringify(f.state().connections.records).includes("exclude"));
  assert.doesNotMatch(
    JSON.stringify(await m.snapshot()),
    /ca_fixture|ac_fixture|example-synthetic-project-secret/,
  );
  assert.equal(
    f.requests.find(([_, p]) => p.endsWith("/link"))[2].auth_config_id,
    "ac_fixture",
  );
  await m.rpc("disconnect", { provider: "github" });
  const historical = await evidence();
  assert.equal(historical.lastReadAt, null);
  assert.equal(historical.previousReadAt, record.observedAt);
  assert.doesNotMatch(JSON.stringify(await m.snapshot()), /ca_fixture/);
  assert.equal(
    (await m.snapshot()).providers.find((p) => p.id === "github").connected,
    false,
  );
  assert.ok(f.requests.some(([_, p]) => p.endsWith("/revoke")));
});
test("a read on an older connection cannot validate a replacement account", async t => {
  const f = fixture();
  const m = createManagedAccounts(f.io);
  t.after(() => m.close());
  await m.rpc("configure", { apiKey: "example-synthetic-project-secret" });
  await m.rpc("connect", { provider: "github" });
  await m.rpc("status", { provider: "github" });
  const when = "2025-10-09T11:00:00.000Z";
  f.io.updateState(state => {
    state.connections ??= {};
    state.connections.records = [{kind:"account-read",observedAt:when,
      provenance:{type:"managed-account",provider:"github",accountId:"ca_old"}}];
  });
  const snapshot = await m.snapshot();
  const current = snapshot.providers.find(p => p.id === "github");
  assert.equal(current.connected, true);
  assert.equal(current.evidence.lastReadAt, null);
  assert.equal(current.evidence.previousReadAt, null);
  assert.doesNotMatch(JSON.stringify(snapshot), /ca_old|ca_fixture/);
});
test("a revoked read can reconnect without restart and an in-progress login is preserved", async t => {
  let revoked = false;
  const f = fixture((path, row, request) => {
    if (revoked && request.method === "GET" && path === "/connected_accounts/ca_fixture") row.status = "REVOKED";
  });
  const m = createManagedAccounts(f.io);
  t.after(() => m.close());
  await m.rpc("configure", { apiKey: "example-synthetic-project-secret" });
  const connect = () => m.rpc("connect", { provider: "github" });
  await connect();
  await m.rpc("status", { provider: "github" });
  revoked = true;
  await assert.rejects(m.read("github", true));
  assert.equal((await m.snapshot()).providers.find(p => p.id === "github").evidence.connection, "revoked");
  revoked = false;
  await connect();
  await connect();
  assert.equal(f.requests.filter(([method]) => method === "DELETE").length, 1);
  assert.equal(f.requests.filter(([, path]) => path.endsWith("/link")).length, 2);
  const status = await m.rpc("status", { provider: "github" });
  assert.equal(status.providers.find(p => p.id === "github").connected, true);
});

test("disconnected history stays bound to this Desktop managed user", async t => {
  const f = fixture();
  const m = createManagedAccounts(f.io);
  t.after(() => m.close());
  await m.rpc("configure", { apiKey: "example-synthetic-project-secret" });
  await m.rpc("connect", { provider: "github" });
  await m.rpc("status", { provider: "github" });
  const record = await m.read("github", true);
  f.io.updateState(state => {
    state.connections.records.push({ kind: "account-read", observedAt: new Date(Date.parse(record.observedAt) - 60000).toISOString(),
      provenance: { type: "managed-account", provider: "github", accountId: "ca_other", managedUserId: "desktop-other" } });
  });
  await m.rpc("disconnect", { provider: "github" });
  const evidence = (await m.snapshot()).providers.find(p => p.id === "github").evidence;
  assert.equal(evidence.lastReadAt, null);
  assert.equal(evidence.previousReadAt, record.observedAt);
  f.io.updateState(state => {
    state.connections.records = state.connections.records.filter(r => r.provenance?.managedUserId === "desktop-other");
    assert.equal(state.connections.records.length, 1);
  });
  const other = (await m.snapshot()).providers.find(p => p.id === "github");
  assert.equal(other.evidence.previousReadAt, null);
});
test("wrong upstream owner prevents activation and reading, cancellation retires upstream link", async (t) => {
  const f = fixture((p, data) => {
      if (p === "/connected_accounts/ca_fixture") data.user_id = "wrong-owner";
    }),
    m = createManagedAccounts(f.io);
  t.after(() => m.close());
  await m.rpc("configure", { apiKey: "example-synthetic-project-secret" });
  await m.rpc("connect", { provider: "github" });
  await m.rpc("status", { provider: "github" });
  const row = (await m.snapshot()).providers.find((p) => p.id === "github");
  assert.equal(row.connected, false);
  assert.match(row.error, /identity/);
  await assert.rejects(() => m.read("github", true), /Reconnect/);
  await m.rpc("cancel", { provider: "github" });
  assert.ok(f.requests.some(([method]) => method === "DELETE"));
});
test("rejects malicious redirects, expired link or missing real account identifier", async () => {
  for (const change of [
    (d) => {
      d.redirect_url = "https://connect.composio.dev.invalid/";
    },
    (d) => {
      d.expires_at = "2000-01-01T00:00:00Z";
    },
    (d) => {
      delete d.connected_account_id;
    },
  ]) {
    const f = fixture((p, d) => {
        if (p.endsWith("/link")) change(d);
      }),
      api = createComposio(f.io);
    await api("configure", { apiKey: "example-synthetic-project-secret" });
    await assert.rejects(
      () =>
        api("connect", {
          provider: "github",
          userId: "desktop-aaaaa-aaaaa-aaaaa-aaaaa",
        }),
      /invalid or expired/,
    );
    assert.equal(f.opened(), undefined);
  }
});
