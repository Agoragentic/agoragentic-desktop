"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createConnections, GOOGLE_PILOT_MESSAGE } = require("../src/connections.cjs");
const { createSelectedSourceAdapters } = require("../src/selected-source-adapters.cjs");
const { createManagedAccounts } = require("../src/managed-accounts.cjs");
const { createGoogleWorkspaceMcp } = require("../src/google-workspace-mcp.cjs");
const { createGoogleWorkspaceViewer } = require("../src/google-workspace-viewer.cjs");

function stateMemory(initial) {
  let state = structuredClone(initial);
  return {
    getState: () => structuredClone(state),
    updateState(fn) {
      const next = structuredClone(state);
      const result = fn(next);
      state = next;
      return result;
    },
  };
}

function blocked(promise) {
  return assert.rejects(promise, { message: GOOGLE_PILOT_MESSAGE });
}

test("interactive Drive metadata does not open the legacy Connections route or persist results", async t => {
  const old = { id: "historic", provenance: { type: "google-account" }, data: { preserved: true } };
  const store = stateMemory({ accounts: { google: { token: "encrypted" } },
    connectorKeys: { google: "encrypted-manual" }, connections: { records: [old] } });
  const credentialRequests = [], fetches = [], removed = [];
  const connections = createConnections({
    ...store, googleWorkspacePilot: true,
    getCredential: async id => { credentialRequests.push(id); return "synthetic-not-a-real-token"; },
    fetchImpl: async url => {
      fetches.push(url);
      return Response.json([{ full_name: "demo/project" }]);
    },
    clearCredential: async provider => removed.push(provider),
  });

  await blocked(connections("readGmail", { limit: 2, scheduled: true }));
  await blocked(connections("readGoogleDrive", { limit: 2 }));
  const status = await connections("accountStatus", { provider: "google" });
  assert.deepEqual(status, { provider: "google", connected: true, canRead: false, reason: GOOGLE_PILOT_MESSAGE });
  assert.deepEqual(credentialRequests, []);
  assert.deepEqual(fetches, []);
  assert.deepEqual(store.getState().connections.records, [old]);

  const beforeViewer = store.getState(), viewerCalls = [];
  const grant = { accountKey: "synthetic", generation: 1, signal: new AbortController().signal,
    accessToken: "synthetic-viewer-token", scopes: ["https://www.googleapis.com/auth/drive.metadata.readonly"] };
  const acquireGrant = async () => grant;
  const transport = createGoogleWorkspaceMcp({ clientVersion: "0.19.16", acquireGrant, isGrantCurrent: () => true,
    fetchImpl: async (url, request) => {
      viewerCalls.push([new URL(url).pathname, request.method]);
      return Response.json({ files: [{ id: "fixture", name: "TEMPORARY DRIVE RESULT" }] });
    },
  });
  const viewer = createGoogleWorkspaceViewer({ transport, acquireGrant });
  t.after(() => viewer.close());
  const view = await viewer.rpc("start");
  const result = await viewer.rpc("call", { id: view.id, operation: "drive.search", input: { query: "TEMPORARY" } });
  assert.equal(result.data.files[0].name, "TEMPORARY DRIVE RESULT");
  viewer.close();
  assert.deepEqual(viewerCalls, [["/drive/v3/files", "GET"]]);
  await blocked(connections("readGoogleDrive", { limit: 2 }));
  assert.deepEqual(store.getState(), beforeViewer);
  assert.deepEqual(credentialRequests, []);
  assert.deepEqual(fetches, []);

  assert.equal((await connections("readGithub", {})).data.repositories[0].name, "demo/project");
  assert.deepEqual(credentialRequests, ["github"]);
  await connections("disconnectAccount", { provider: "google" });
  assert.deepEqual(removed, ["google"]);
  assert.deepEqual(store.getState().connections.records[0], old);
});

test("selected Gmail denies list/read/target/write/connect before provider selection or credential lookup", async () => {
  const providerCalls = [], localCalls = [];
  const managed = {
    snapshot: async () => {
      localCalls.push("managed-snapshot");
      return { configured: true, providers: [{ id: "gmail", connected: true, status: "connected", sharingRef: "legacy-key" }] };
    },
    rpc: async (...args) => { providerCalls.push(args); },
    selectedSource: async (...args) => { providerCalls.push(args); },
  };
  const adapters = createSelectedSourceAdapters({
    googleWorkspacePilot: true, managed,
    nativeAccounts: {
      token: async () => { providerCalls.push("native-token"); },
      rpc: async (action) => { localCalls.push(action); return { connected: true }; },
    },
    getCredential: async () => { providerCalls.push("manual-token"); },
    fetchImpl: async () => { providerCalls.push("direct-rest"); },
    notion: {
      status: () => ({ connected: true }),
      selectionKey: () => "notion-workspace",
      selected: async operation => {
        providerCalls.push(operation);
        return { items: [{ id: "notion-page", title: "Fixture page" }] };
      },
    },
  });
  for (const operation of ["list", "read", "target", "write", "connect"])
    await blocked(adapters[operation]("gmail", { id: "mail", accountKey: "legacy-key" }));
  assert.deepEqual(localCalls, []);
  assert.deepEqual(providerCalls, []);
  const status = await adapters.status("gmail");
  assert.equal(status.connected, true);
  assert.equal(status.canRead, false);
  assert.equal(status.accountKey, null);
  assert.equal(status.authMessage, GOOGLE_PILOT_MESSAGE);
  assert.deepEqual(providerCalls, []);
  assert.deepEqual(localCalls, ["managed-snapshot", "status"]);

  const notion = await adapters.list("notion");
  assert.equal(notion.items[0].title, "Fixture page");
  assert.ok(providerCalls.includes("list"));
});

test("managed provider blocks all Google content and new connections while metadata and revocation still work", async t => {
  const account = "desktop-fixture-workspace-0001";
  const historic = { id: "historic-google", provenance: { provider: "gmail", accountId: "ca_gmail" }, data: { preserved: true } };
  const active = provider => ({
    id: "ca_" + provider, provider, status: "ACTIVE", userId: account, authConfigId: "ac_" + provider,
  });
  const store = stateMemory({
    managedUserId: account,
    composio: { apiKey: "example-encrypted-project", connections: ["gmail", "googledrive", "googlecalendar", "googlemeet", "github"].map(active),
      pending: [{ ...active("gmail"), id: "ca_pending", status: "INITIATED" }] },
    connections: { records: [historic] },
  });
  const network = [], credentials = [];
  const managed = createManagedAccounts({
    ...store, googleWorkspacePilot: true, env: {},
    decrypt: async value => { credentials.push(value); return "synthetic-project-key"; },
    openExternal: async () => assert.fail("unexpected consent URL"),
    fetchImpl: async (url, request) => {
      network.push([new URL(url).pathname, request.method]);
      if (url.endsWith("/ca_github"))
        return Response.json({ id: "ca_github", toolkit: { slug: "github" },
          auth_config: { id: "ac_github" }, user_id: account, status: "ACTIVE" });
      if (url.endsWith("/proxy"))
        return Response.json({ status: 200, data: [{ full_name: "fixture/repo" }] });
      if (url.endsWith("/ca_gmail/revoke")) return Response.json({});
      assert.fail("Unexpected broker request: " + url);
    },
  });
  t.after(managed.close);
  for (const provider of ["gmail", "googledrive", "googlecalendar", "googlemeet"]) {
    await blocked(managed.rpc("read", { provider }));
    await blocked(managed.rpc("connect", { provider }));
    await blocked(managed.read(provider, false));
    await blocked(managed.read(provider, true));
    await blocked(managed.events(provider));
    await blocked(managed.selectedSource(provider, "list", {}));
    await blocked(managed.selectedSource(provider, "write", {}));
    await blocked(managed.profileEvidence({ provider, accountId: "ca_" + provider, ref: "connection:historic-google" }));
    const row = (await managed.rpc("status", { provider })).providers.find(item => item.id === provider);
    assert.equal(row.connected, true);
    assert.equal(row.canRead, false);
    assert.equal(row.error, GOOGLE_PILOT_MESSAGE);
  }
  assert.deepEqual(credentials, []);
  assert.deepEqual(network, []);
  assert.deepEqual(store.getState().connections.records, [historic]);
  assert.equal(store.getState().composio.pending.length, 1);

  const repo = await managed.read("github", true);
  assert.equal(repo.data.repositories[0].full_name, "fixture/repo");
  const result = await managed.rpc("disconnect", { provider: "gmail" });
  assert.equal(result.providers.find(item => item.id === "gmail").connected, false);
  assert.ok(network.some(([url, method]) => method === "POST" && url.endsWith("/ca_gmail/revoke")));
  assert.deepEqual(store.getState().connections.records[0], historic);
});
