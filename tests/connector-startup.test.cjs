"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

test("connector initialization and local status work without opening optional MCP clients", async t => {
  const original = Module._load;
  let imports = 0, effects = 0;
  t.mock.method(Module, "_load", function (name, ...args) {
    if (name.startsWith("@modelcontextprotocol/sdk/")) {
      imports++;
      throw Error("Synthetic missing optional SDK");
    }
    return original.call(this, name, ...args);
  });
  const { createPlatforms } = require("../src/platforms.cjs");
  const { createNotionHosted } = require("../src/notion-hosted.cjs");
  const effect = () => { effects++; throw Error("Unexpected effect"); };
  const deps = { getState: () => ({}), updateState: effect, encrypt: effect, decrypt: effect, fetchImpl: effect, openExternal: effect };
  const notion = createNotionHosted(deps);
  const platforms = createPlatforms(deps);
  assert.equal(notion.status().status, "ready");
  assert.equal((await platforms("snapshot")).servers.length, 0);
  assert.equal(imports, 0);
  await assert.rejects(notion.connect(), /Synthetic missing optional SDK/);
  assert.equal(notion.status().status, "ready");
  await assert.rejects(notion.query("searchNotion"), /Synthetic missing optional SDK/);
  await assert.rejects(platforms("register", { kind: "mcp", name: "Local", url: "http://127.0.0.1:1/" }), /Synthetic missing optional SDK/);
  assert.equal(imports, 3);
  assert.equal(effects, 0);
});
