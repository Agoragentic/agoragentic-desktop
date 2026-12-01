"use strict";
// Qualify regression tests by deliberately breaking the sleep/lifecycle/privacy guards.
const fs = require("node:fs"), path = require("node:path"), cp = require("node:child_process"), assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const folder = fs.mkdtempSync(path.join(root, ".smoke-tray-guards-"));
const cases = [
  ["manual-sleep", "desktop-presence", "setAwake(preventSleep || (prefs.keepAwake && active > 0));", "setAwake(prefs.keepAwake && active > 0);"],
  ["live-chat", "desktop-presence", "Math.max(0, Number(additionalWork()) || 0)", "0"],
  ["quit-release", "desktop-presence", "preventSleep = false; setAwake(false); last =", "preventSleep = false; last ="],
  ["log-redaction", "desktop-log", "const safe = {};", "const safe = { ...status };"],
];
const receipts = [];
for (const [id, name, before, after] of cases) {
  const dir = path.join(folder, id);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tests"));
  const source = fs.readFileSync(path.join(root, "src", name + ".cjs"), "utf8");
  assert.equal(source.split(before).length, 2, "guard mutation must match exactly once");
  fs.writeFileSync(path.join(dir, "src", name + ".cjs"), source.replace(before, after));
  fs.copyFileSync(path.join(root, "tests", name + ".test.cjs"), path.join(dir, "tests", name + ".test.cjs"));
  const result = cp.spawnSync(process.execPath, ["--test", path.join(dir, "tests", name + ".test.cjs")], { encoding: "utf8", windowsHide: true });
  fs.writeFileSync(path.join(dir, "test.log"), result.stdout + result.stderr);
  assert.equal(result.status, 1, id + " must fail its behavioral test");
  assert.doesNotMatch(result.stdout + result.stderr, /MODULE_NOT_FOUND|SyntaxError/);
  receipts.push({ id, caught: true });
}
fs.writeFileSync(path.join(folder, "receipt.json"), JSON.stringify(receipts, null, 2));
console.log(JSON.stringify({ ok: true, folder, receipts }, null, 2));
