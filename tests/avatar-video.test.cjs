"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ui = path.join(__dirname, "..", "ui");
const manifest = JSON.parse(fs.readFileSync(path.join(ui, "avatar-loops-manifest.json"), "utf8"));
test("the checked-in roster manifest covers every packaged idle/working MP4", () => {
  assert.deepEqual(manifest.rosterIds, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100]);
  for (const id of manifest.rosterIds) for (const state of manifest.variants) {
    const name = `avatar-loop-${String(id).padStart(3, "0")}-${state}.mp4`;
    const file = path.join(ui, name), bytes = fs.readFileSync(file);
    assert.equal(bytes.toString("ascii", 4, 8), "ftyp", `${name} is not an MP4 container`);
    assert.equal(bytes.length, manifest.assets[name].bytes);
    assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), manifest.assets[name].sha256);
  }
});

test("the workspace protocol exposes same-origin MP4 media without remote sources", () => {
  const main = fs.readFileSync(path.join(__dirname, "..", "src", "main.cjs"), "utf8");
  const index = fs.readFileSync(path.join(ui, "index.html"), "utf8");
  assert.match(main, /stream:\s*true/); assert.match(main, /"\.mp4":"video\/mp4"/);
  assert.match(index, /media-src 'self' blob:/); assert.match(main, /assets\.has\(name\)/);
});
