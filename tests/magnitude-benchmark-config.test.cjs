"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const workflow = fs.readFileSync(path.join(root, ".github/workflows/magnitude-benchmark.yml"), "utf8");
const benchmark = fs.readFileSync(path.join(root, "scripts/benchmark-magnitude.cjs"), "utf8");
const windows = fs.readFileSync(path.join(root, "scripts/benchmark-magnitude-windows.ps1"), "utf8");

test("native benchmark covers hosted Windows and macOS jobs", () => {
  assert.match(workflow, /runs-on:\s*macos-15/);
  assert.match(workflow, /runs-on:\s*windows-2022/);
  assert.match(workflow, /scripts\/benchmark-magnitude-windows\.ps1/);
  assert.match(workflow, /name:\s*magnitude-mac/);
  assert.match(workflow, /name:\s*magnitude-windows/);
});

test("Windows benchmark pins the same model and Magnitude release", () => {
  const runtime = fs.readFileSync(path.join(root, "src/magnitude-runtime.cjs"), "utf8");
  assert.match(runtime, /0\.3\.29/);
  assert.match(windows, /bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517/);
  assert.match(runtime, /5d0e97f4f5d84a8446fdb19e9e74db0899b579e6da10dac297fb72e996884ba3/);
  assert.match(windows, /cc1e850be7b46be0e1e425c7c6df7eb2608970748862fd120611a1cd263e9d94/);
  assert.match(windows, /win-cpu-x64/);
});

test("benchmark records the real manager decision and protects Game Mode", () => {
  assert.match(benchmark, /require\("\.\.\/src\/inference-manager\.cjs"\)/);
  assert.match(benchmark, /mode: "gaming", game: true/);
  assert.match(benchmark, /assert\.equal\(gaming\.engine, "desktop"/);
  assert.match(benchmark, /report\.routing/);
});
