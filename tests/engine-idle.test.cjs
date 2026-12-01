"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createEngine } = require("../src/engine.cjs");

test("unloadIfIdle does nothing with no model loaded and respects Always (0)", () => {
  const e = createEngine("nowhere");
  assert.equal(e.unloadIfIdle(1), false);
  e.touch();
  assert.equal(e.unloadIfIdle(0), false);
});
