"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pickSeed, usedSeeds, indexOf, PORTRAIT_COUNT } = require("../src/portrait-library.cjs");

test("the portrait library has 100 named portraits in one sheet", async () => {
  const { PORTRAIT_NAMES } = await import("../ui/agent-portraits-100.js");
  assert.equal(PORTRAIT_NAMES.length, 100);
  assert.equal(new Set(PORTRAIT_NAMES).size, 100);
  assert.equal(PORTRAIT_NAMES[0], "River otter");
  const sheet = fs.readFileSync(path.join(__dirname, "..", "ui", "agent-portraits-100.webp"));
  assert.equal(sheet.toString("ascii", 0, 4), "RIFF");
  assert.equal(sheet.toString("ascii", 8, 12), "WEBP");
  assert.ok(sheet.length < 2 * 1024 * 1024, "small enough to ship");
});

test("seeds map to portraits, and New look always changes the portrait", async () => {
  globalThis.crypto ??= require("node:crypto").webcrypto;
  const { portraitIndex, nextSeed, avatarSpecies } = await import("../ui/avatar-gen.js");
  assert.equal(portraitIndex(1), 0);
  assert.equal(portraitIndex(100), 99);
  assert.equal(portraitIndex(101), 0, "older large seeds still land on a portrait");
  assert.equal(avatarSpecies(2), "Peregrine falcon");
  for (let s = 1; s <= 300; s++) assert.notEqual(portraitIndex(nextSeed(s)), portraitIndex(s));
});

test("new agents get a portrait nobody has yet, while any are left", () => {
  assert.equal(PORTRAIT_COUNT, 100);
  const used = Array.from({ length: 99 }, (_, i) => i + 1);
  assert.equal(pickSeed(used), 100, "the one unused portrait");
  const taken = new Set();
  for (let i = 0; i < 100; i++) { const s = pickSeed([...taken]); assert.ok(!taken.has(s)); taken.add(s); }
  assert.ok(pickSeed([...taken]) >= 1, "with all used, any portrait");
  assert.equal(indexOf(250), 49);
  assert.deepEqual(usedSeeds({ personalAgents: { agents: [{ avatarSeed: 3 }] }, workspace: { agents: [{ avatarSeed: 7 }, {}] } }), [3, 7, undefined]);
});
