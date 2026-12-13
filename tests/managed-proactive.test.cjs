"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createManagedAccounts } = require("../src/managed-accounts.cjs");
const { candidates, createProactive, readConnected } = require("../src/proactive.cjs");

const USER = "desktop-synthetic-managed-user-123456";
const ACTIVE = (provider, id) => ({
  id, provider, userId: USER, authConfigId: "ac_synthetic", status: "ACTIVE",
});

function fixture({ slack = "good", outlook = "good" } = {}) {
  const state = {
    managedUserId: USER,
    composio: { pending: [], connections: [ACTIVE("slack", "ca_slack"), ACTIVE("outlook", "ca_outlook")] },
    proactive: { enabled: true, providers: ["slack"], revision: 1, seen: [], deferred: [] },
    connections: { records: [] },
  };
  const calls = [];
  const response = (value, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    body: null,
    text: async () => JSON.stringify(value),
  });
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.includes("/connected_accounts/")) {
      const id = decodeURIComponent(url.split("/connected_accounts/")[1].split("?")[0]);
      const row = state.composio.connections.find((x) => x.id === id);
      return response({ id, user_id: USER, toolkit: { slug: row?.provider }, auth_config: { id: "ac_synthetic" }, status: "ACTIVE" });
    }
    if (!url.includes("/tools/execute/proxy")) return response({});
    const body = JSON.parse(options.body);
    const endpoint = body.endpoint;
    if (endpoint === "https://slack.com/api/auth.test") return response({ status: 200, data: { ok: true, user_id: "U_SYNTH" } });
    if (endpoint.startsWith("https://slack.com/api/search.messages")) {
      if (slack === "fail" || (slack === "partial" && new URL(endpoint).searchParams.get("query")==="is:dm")) return response({ status: 200, data: { ok: false, error: "ratelimited" } });
      if (slack === "missing") return response({ status: 200, data: { ok: true, messages: {} } });
      return response({ status: 200, data: { ok: true, messages: { matches: slack === "empty" ? [] : [{ channel: { id: "C1", name: "qa" }, ts: "1700000000.000000", user: "U_OTHER", username: "qa-user", text: "synthetic mention", permalink: "https://slack.example.test/p/1" }] } } });
    }
    if (endpoint.startsWith("https://graph.microsoft.com/v1.0/me/messages")) {
      if (outlook === "missing") return response({ status: 200, data: {} });
      return response({ status: 200, data: { value: outlook === "empty" ? [] : [{ id: "M1", subject: "synthetic Outlook message", receivedDateTime: "2026-12-13T12:00:00Z" }] } });
    }
    return response({});
  };
  const io = {
    getState: () => state,
    updateState: (fn) => fn(state),
    encrypt: async (value) => value,
    decrypt: async (value) => value,
    openExternal: async () => {},
    fetchImpl,
    env: { COMPOSIO_API_KEY: "synthetic-composio-key" },
  };
  const managed = createManagedAccounts(io);
  return { state, calls, managed };
}

function proactiveFixture(options = {}) {
  const h = fixture(options);
  const p = createProactive({
    getState: () => structuredClone(h.state),
    updateState: (fn) => fn(h.state),
    canRead: () => true,
    readApps: (providers, current) => readConnected(h.managed, providers, current),
    runner: async () => ({ complete: async () => JSON.stringify({ items: [{ id: "slack:slack:C1:1700000000.000000", kind: "mention", decision: "silent" }] }) }),
    append: () => "synthetic-chat",
    now: () => new Date("2026-12-13T13:00:00Z"),
  });
  return { ...h, p };
}

test("managed Slack readConnected and proactive triage preserve a good match", async (t) => {
  const h = proactiveFixture();
  t.after(() => h.managed.close());
  const result = await h.p.run({ force: true });
  assert.equal(result.checked, 1);
  assert.equal(h.state.proactive.lastResult.checkedSources[0], "slack");
  assert.equal(h.state.proactive.lastResult.failed.length, 0);
  assert.equal(h.state.proactive.lastResult.silent, 1);
});

test("managed Slack empty and failed lookups remain distinguishable", async (t) => {
  const empty = proactiveFixture({ slack: "empty" });
  t.after(() => empty.managed.close());
  await empty.p.run({ force: true });
  assert.deepEqual(empty.state.proactive.lastResult.failed, []);
  assert.deepEqual(empty.state.proactive.lastResult.checkedSources, ["slack"]);
  assert.equal(empty.state.proactive.lastResult.checked, 0);

  const failed = proactiveFixture({ slack: "fail" });
  t.after(() => failed.managed.close());
  await failed.p.run({ force: true });
  assert.deepEqual(failed.state.proactive.lastResult.failed, ["slack"]);
  assert.deepEqual(failed.state.proactive.lastResult.checkedSources, []);

  const partial = proactiveFixture({ slack: "partial" });
  t.after(() => partial.managed.close());
  await partial.p.run();
  assert.deepEqual(partial.state.proactive.lastResult.failed, ["slack"]);
  assert.deepEqual(partial.state.proactive.seen, []);
  assert.equal(partial.state.proactive.lastResult.checked, 0);
});

test("Slack malformed search responses fail the managed event read", async (t) => {
  const h = fixture({ slack: "missing" });
  t.after(() => h.managed.close());
  const result = await readConnected(h.managed, ["slack"], () => true);
  assert.deepEqual(result.records, []);
  assert.deepEqual(result.failed, ["slack"]);
});

test("managed Outlook good and empty lists are read, while a missing list fails closed", async (t) => {
  const good = fixture({ outlook: "good" });
  t.after(() => good.managed.close());
  const goodResult = await readConnected(good.managed, ["outlook"], () => true);
  assert.equal(goodResult.failed.length, 0);
  assert.match(candidates(goodResult.records)[0].text, /Date: 2026-12-13T12:00:00Z/);
  assert.equal(goodResult.records[0].data.messages[0].receivedDateTime, "2026-12-13T12:00:00Z");

  const empty = fixture({ outlook: "empty" });
  t.after(() => empty.managed.close());
  const emptyResult = await readConnected(empty.managed, ["outlook"], () => true);
  assert.deepEqual(emptyResult.records[0].data.messages, []);

  const malformed = fixture({ outlook: "missing" });
  t.after(() => malformed.managed.close());
  const malformedResult = await readConnected(malformed.managed, ["outlook"], () => true);
  assert.deepEqual(malformedResult.records, []);
  assert.deepEqual(malformedResult.failed, ["outlook"]);
});

test("opt-out prevents managed reads and model triage", async (t) => {
  const h = proactiveFixture();
  t.after(() => h.managed.close());
  h.state.proactive.enabled = false;
  const result = await h.p.run();
  assert.equal(result.skipped, "off");
  assert.equal(h.calls.length, 0);
  assert.equal(h.state.proactive.seen.length, 0);
});
