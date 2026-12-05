"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { capabilityCatalog } = require("../src/capability-catalog.cjs");

const root = path.resolve(__dirname, "..");
const output = "src/capability-inventory.json";
const defaultsByAvailability = {
  "built-in": new Set(["built-in", "host-gated", "agent-default", "off"]),
  optional: new Set(["requires-setup", "off"]),
  pilot: new Set(["requires-setup"]),
  "authorization-only": new Set(["requires-setup"]),
  disabled: new Set(["blocked"]),
  "discovery-only": new Set(["catalog-only"]),
};
const actions = new Set(["read", "inference", "local-write", "reviewed-write", "reviewed-spend", "delegation", "approval-dependent", "automatic-reply", "connect-only", "none"]);
const categories = new Set(["tool", "connector", "provider", "runtime", "gateway", "integration"]);

function readBoundSource(directory, relative) {
  if (typeof relative !== "string" || !/^(?:src|tests|scripts|docs)\/[A-Za-z0-9._/-]+\.(?:cjs|mjs|js|json|md)$/.test(relative) ||
      relative.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Invalid inventory binding: " + relative);
  }
  const file = path.join(directory, relative);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error("Missing or non-regular inventory binding: " + relative);
  const contained = path.relative(directory, fs.realpathSync(file));
  if (contained === ".." || contained.startsWith(".." + path.sep) || path.isAbsolute(contained)) {
    throw new Error("Inventory binding resolves outside the source tree: " + relative);
  }
  return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

function validateEntry(row, personalTools, agentDefaults) {
  if (typeof row.id !== "string" || !/^[a-z][a-z-]+:[a-z0-9][a-z0-9._-]*$/.test(row.id) ||
      !categories.has(row.category) || !row.id.startsWith(row.category + ":") ||
      ![row.label, row.authentication, row.detail].every(value => typeof value === "string" && value.trim())) {
    throw new Error("Invalid capability entry: " + row.id);
  }
  const tool = row.id.slice(5);
  const expectedToolDefault = agentDefaults.has(tool) ? "agent-default" : personalTools.has(tool) ? "off" : "host-gated";
  if (!Object.hasOwn(defaultsByAvailability, row.availability) ||
      !defaultsByAvailability[row.availability].has(row.defaultState) ||
      (row.category === "tool" ? row.defaultState !== expectedToolDefault : row.defaultState === "agent-default")) {
    throw new Error("Invalid default state for capability: " + row.id);
  }
  if (!actions.has(row.action) ||
      (row.action === "none") !== ["disabled", "discovery-only"].includes(row.availability) ||
      (row.action === "connect-only") !== (row.availability === "authorization-only") ||
      (row.action === "automatic-reply" && (row.category !== "gateway" || row.availability !== "optional" || row.defaultState !== "off")) ||
      (row.availability === "pilot" && row.action !== "read")) {
    throw new Error("Invalid action for capability: " + row.id);
  }
  if (!Array.isArray(row.sources) || !row.sources.length || row.sources.some(file => typeof file !== "string" || !file.startsWith("src/")) ||
      !Array.isArray(row.tests) || row.tests.some(file => typeof file !== "string" || !/^tests\/.+\.test\.cjs$/.test(file))) {
    throw new Error("Invalid source or test bindings for capability: " + row.id);
  }
  if (row.live && (row.live.status !== "historical-observation" || typeof row.live.reference !== "string" ||
      !row.live.reference.startsWith("docs/") || typeof row.live.scope !== "string" || !row.live.scope.trim())) {
    throw new Error("Invalid historical live evidence for capability: " + row.id);
  }
}

function buildInventory(directory = root, { entries, catalog } = capabilityCatalog()) {
  const canonicalRoot = fs.realpathSync(directory);
  const personalTools = new Set(catalog.personalToolIds);
  const agentDefaults = new Set(catalog.agentDefaultToolIds);
  const seen = new Set();
  const paths = new Set(["scripts/generate-capability-inventory.cjs", "src/capability-catalog.cjs"]);
  const rows = entries.map(row => {
    validateEntry(row, personalTools, agentDefaults);
    if (seen.has(row.id)) throw new Error("Duplicate capability: " + row.id);
    seen.add(row.id);
    for (const file of [...row.sources, ...row.tests]) paths.add(file);
    if (row.live) paths.add(row.live.reference);
    return {
      id: row.id, label: row.label, category: row.category, availability: row.availability,
      defaultState: row.defaultState, action: row.action, authentication: row.authentication, detail: row.detail,
      sources: [...new Set(row.sources)].sort(), tests: [...new Set(row.tests)].sort(),
      testsPresent: row.tests.length > 0, testRun: "not-run",
      live: row.live ? { status: row.live.status, reference: row.live.reference, scope: row.live.scope } : { status: "not-assessed" },
    };
  });
  rows.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const bindings = Object.fromEntries([...paths].sort().map(file => [
    file, createHash("sha256").update(readBoundSource(canonicalRoot, file)).digest("hex"),
  ]));
  return { schema: "agoragentic.desktop.capability-inventory.v1", catalog, entries: rows, bindings };
}

function main(args) {
  if (args.length && (args.length !== 1 || args[0] !== "--check")) throw new Error("Usage: generate-capability-inventory.cjs [--check]");
  const file = path.join(root, output);
  const text = JSON.stringify(buildInventory(), null, 2) + "\n";
  if (args[0] === "--check") {
    const existing = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    if (existing !== text) throw new Error("Desktop capability inventory drift. Regenerate with node scripts/generate-capability-inventory.cjs.");
  } else {
    fs.writeFileSync(file, text);
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { buildInventory };
