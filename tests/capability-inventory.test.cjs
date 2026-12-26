"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { capabilityCatalog } = require("../src/capability-catalog.cjs");
const { buildInventory } = require("../scripts/generate-capability-inventory.cjs");
const { TOOL_CATALOG } = require("../src/assistant-tools.cjs");
const { BUILTIN, DEFAULT_TOOLS } = require("../src/personal-agents.cjs");
const { PROVIDERS } = require("../src/providers.cjs");
const { RUNTIMES } = require("../src/subscription-runtimes.cjs");
const { CATALOG: MANAGED } = require("../src/composio.cjs");

const root = path.resolve(__dirname, "..");

test("the checked-in inventory exactly reproduces its catalog and bound source hashes", () => {
  const result = spawnSync(process.execPath, ["scripts/generate-capability-inventory.cjs", "--check"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const built = buildInventory();
  const committed = require("../src/capability-inventory.json");
  assert.deepEqual(built, committed);
  assert.ok(Object.values(built.bindings).every(hash => /^[a-f0-9]{64}$/.test(hash)));
});

test("the inventory covers executable registries and labels discovery and authorization-only routes accurately", () => {
  const { entries, catalog } = buildInventory();
  const byId = new Map(entries.map(row => [row.id, row]));
  const toolIds = new Set([...TOOL_CATALOG.map(tool => tool.name), ...Object.keys(BUILTIN)]);
  assert.deepEqual(new Set(entries.filter(row => row.category === "tool").map(row => row.id.slice(5))), toolIds);
  assert.deepEqual(entries.filter(row => row.defaultState === "agent-default").map(row => row.id), DEFAULT_TOOLS.map(id => "tool:" + id).sort());
  for (const id of Object.keys(PROVIDERS)) assert.equal(byId.get("provider:" + id).defaultState, "requires-setup");
  for (const id of Object.keys(RUNTIMES)) assert.equal(byId.get("runtime:subscription-" + id).action, "inference");
  for (const [id, connector] of Object.entries(MANAGED)) {
    const row = byId.get("connector:managed-" + id);
    assert.ok(row, id);
    if (connector.authorizationOnly) {
      assert.equal(row.availability, "authorization-only");
      assert.equal(row.action, "connect-only");
    }
  }
  for (const id of ["gmail", "googledrive", "googlecalendar", "googlemeet"]) {
    assert.equal(byId.get("connector:managed-" + id).availability, "disabled");
  }
  assert.equal(byId.get("connector:viewer-drive").action, "read");
  assert.equal(byId.get("connector:viewer-drive").live.status, "historical-observation");
  const reader = byId.get("runtime:obscura");
  assert.equal(reader.availability, "optional");
  assert.equal(reader.defaultState, "off");
  assert.equal(reader.action, "read");
  assert.ok(reader.sources.includes("src/obscura.cjs"));
  assert.ok(reader.tests.includes("tests/obscura.test.cjs"));
  assert.equal(byId.get("gateway:remote-ssh").defaultState, "off");
  assert.equal(byId.get("gateway:remote-ssh").live.status, "not-assessed");
  assert.equal(byId.get("integration:backup").live.status, "not-assessed");
  const emissary = byId.get("integration:onef916-emissary");
  assert.equal(emissary.action, "read");
  assert.equal(emissary.defaultState, "built-in");
  assert.equal(emissary.live.status, "not-assessed");
  assert.match(emissary.authentication, /Search terms go to 1f916\.ai/);
  assert.match(emissary.detail, /read-only\. Desktop saves evidence, drafts and reviews locally/);
  assert.match(emissary.detail, /No monitoring, posting, voting or sending/);
  assert.deepEqual(emissary.tests, ["tests/onef916-emissary.test.cjs", "tests/onef916-reader.test.cjs"]);
  assert.equal(byId.get("integration:directory").action, "none");
  assert.equal(catalog.upstream.executable, false);
  assert.equal(catalog.upstream.count, require("../src/upstream-integrations.json").entries.length);
  const claimedCount = fs.readFileSync(path.join(root, "README.md"), "utf8").match(/search the (\d+) entries in the bundled Agoragentic catalog/);
  if (claimedCount) assert.equal(Number(claimedCount[1]), catalog.upstream.count);
  assert.ok(entries.every(row => row.testRun === "not-run"));
});

test("generation rejects fabricated sources, tests, default claims and live results", () => {
  function change(id, patch) {
    const input = capabilityCatalog();
    Object.assign(input.entries.find(row => row.id === id), patch);
    return () => buildInventory(root, input);
  }
  assert.throws(change("provider:openai", { sources: ["src/nonexistent-provider.cjs"] }), /Missing or non-regular inventory binding/);
  assert.throws(change("provider:openai", { sources: ["src/../package.json"] }), /Invalid inventory binding/);
  assert.throws(change("provider:openai", { tests: ["tests/nonexistent-provider.test.cjs"] }), /Missing or non-regular inventory binding/);
  assert.throws(change("provider:openai", { defaultState: "built-in" }), /Invalid default state/);
  assert.throws(change("tool:browser.use", { defaultState: "agent-default" }), /Invalid default state/);
  assert.throws(change("tool:wallet.pay", { defaultState: "built-in" }), /Invalid default state/);
  assert.throws(change("connector:managed-fal_ai", { action: "read" }), /Invalid action/);
  assert.throws(change("connector:viewer-drive", { action: "reviewed-write" }), /Invalid action/);
  assert.throws(change("provider:openai", { live: { status: "passed", reference: "docs/CONNECTORS.md", scope: "invented" } }), /Invalid historical live evidence/);
  assert.throws(change("provider:openai", { live: { status: "historical-observation", reference: "docs/nonexistent.md", scope: "invented" } }), /Missing or non-regular inventory binding/);
});

test("editing a bound implementation changes its recorded hash", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "capability-inventory-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const current = buildInventory();
  for (const relative of Object.keys(current.bindings)) {
    const file = path.join(directory, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(path.join(root, relative), file);
  }
  assert.deepEqual(buildInventory(directory), current);
  fs.appendFileSync(path.join(directory, "src/providers.cjs"), "\n// Synthetic source change\n");
  const changed = buildInventory(directory);
  assert.notEqual(changed.bindings["src/providers.cjs"], current.bindings["src/providers.cjs"]);
  assert.deepEqual(changed.entries, current.entries);
});

test("the Settings inventory filters its static data and exposes limits and evidence", async () => {
  const inventory = buildInventory();
  const source = fs.readFileSync(path.join(root, "ui/capability-inventory.js")).toString("base64");
  const { mountCapabilityInventory } = await import("data:text/javascript;base64," + source);
  const element = tag => ({
    tag, children: [], attrs: {}, value: "",
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(key, value) { this.attrs[key] = value; },
  });
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  const words = node => flatten(node).map(child => child.textContent || "").join(" ");
  const old = global.document;
  global.document = { createElement: element };
  let calls = 0;
  try {
    const host = element("main");
    await mountCapabilityInventory(host, { async settings(action) {
      assert.equal(action, "capabilityInventory");
      calls++;
      return inventory;
    } });
    const search = flatten(host).find(node => node.attrs["aria-label"] === "Search capabilities");
    const category = flatten(host).find(node => node.attrs["aria-label"] === "Capability category");
    search.value = "google drive";
    search.oninput();
    assert.match(words(host), /Google Drive · read-only viewer.*Pilot · Read/);
    assert.match(words(host), /Prior live observation recorded/);
    assert.match(words(host), /Final packaged and Mac real-account reads were not qualified/);
    assert.match(words(host), /Test files are present. Generation does not run them/);
    assert.match(words(host), /tests\/google-workspace-mcp.test.cjs/);
    category.value = "gateway";
    category.onchange();
    assert.match(words(host), /No capabilities match/);
    search.value = "workspace";
    search.oninput();
    assert.match(words(host), /Remote workspace · SSH/);
    assert.match(words(host), /Live qualification not assessed/);
    assert.equal(calls, 1);
  } finally { global.document = old; }
});
