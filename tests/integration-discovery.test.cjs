"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { searchIntegrations, integrationGuide } = require("../src/integration-discovery.cjs");
const { createEcosystem } = require("../src/ecosystem.cjs");

test("the pinned catalog exposes validated guides for every integration", () => {
  const all = [];
  for (let offset = 0, page; ; offset = page.next) {
    page = searchIntegrations({ offset });
    all.push(...page.entries);
    if (page.next === null) break;
  }
  assert.equal(all.length, 112);
  assert.ok(all.every((row) => row.guideUrl?.startsWith("https://github.com/Agoragentic/agoragentic-integrations/blob/")));
  assert.equal(all.filter((row) => row.guideUrl).length, 112);
  assert.match(integrationGuide("risk-fork").url, /\/risk-fork\/README\.md$/);
  assert.throws(() => integrationGuide("../secret"), /Invalid integration id/);
  assert.throws(() => integrationGuide("missing"), /not found/);
});

test("the host opens only a catalog-pinned integration guide", async () => {
  const opened = [];
  const api = createEcosystem({
    getState: () => ({}), updateState: () => {}, pickFolder: async () => null,
    saveMarkdown: async () => null, openExternal: async (url) => opened.push(url),
  });
  const guide = await api("openIntegrationGuide", { id: "harness-core" });
  assert.equal(opened[0], guide.url);
  assert.match(opened[0], /\/harness-core\/README\.md$/);
  await assert.rejects(api("openIntegrationGuide", { id: "not-real" }), /not found/);
});

test("normal Connectors mounts the directory and keeps Ecosystem controls discoverable", () => {
  const connections = fs.readFileSync(path.join(__dirname, "..", "ui", "connections.js"), "utf8");
  const directory = fs.readFileSync(path.join(__dirname, "..", "ui", "integration-discovery.js"), "utf8");
  assert.match(connections, /integrationDiscovery\(app\)/);
  assert.match(directory, /openIntegrationGuide/);
  assert.match(directory, /risk-fork/);
  assert.match(directory, /micro-ecf/);
  assert.match(directory, /harness-core/);
  assert.match(directory, /premortem-golden-loop/);
});
