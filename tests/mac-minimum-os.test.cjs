const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const repo = path.join(__dirname, "..");
const helper = "scripts/mac-minimum-os.sh";
const bash = process.platform === "win32"
  ? (process.env.AG_GIT_BASH || "C:/Program Files/Git/bin/bash.exe")
  : "/bin/bash";

function fixture(fakeOtool, binaryName = "sample.bin") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ag-mac-minos-"));
  const bin = path.join(dir, binaryName);
  const tools = path.join(dir, "bin");
  fs.mkdirSync(tools);
  fs.writeFileSync(bin, "synthetic Mach-O\n");
  fs.writeFileSync(path.join(tools, "otool"), `#!/usr/bin/env bash\n${fakeOtool}\n`);
  fs.chmodSync(path.join(tools, "otool"), 0o755);
  return { dir, bin, tools };
}

test("reads minos while consuming long otool output", () => {
  const f = fixture("printf '%s\\n' 'Load command 1' '      cmd LC_BUILD_VERSION' '      minos 12.3 sdk 14.0' $(seq 1 20000)");
  try {
    const result = execFileSync(bash, [helper, f.bin], { cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${f.tools}${path.delimiter}${process.env.PATH}` } });
    assert.equal(result.trim(), "12.3");
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("passes -m before -l for a parenthesized Electron helper path", () => {
  const f = fixture("test \"$1\" = -m && test \"$2\" = -l || exit 12; printf '%s\\n' 'cmd LC_BUILD_VERSION' 'minos 13.0 sdk 14.0'", "Electron Helper (Renderer)");
  try {
    const result = execFileSync(bash, [helper, f.bin], { cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${f.tools}${path.delimiter}${process.env.PATH}` } });
    assert.equal(result.trim(), "13.0");
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("keeps the highest version when multiple build commands are present", () => {
  const f = fixture("printf '%s\\n' 'cmd LC_BUILD_VERSION' 'minos 12.3 sdk 14.0' 'cmd LC_BUILD_VERSION' 'minos 14.1 sdk 15.0' 'cmd LC_BUILD_VERSION' 'minos 13.5 sdk 15.0'");
  try {
    const result = execFileSync(bash, [helper, f.bin], { cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${f.tools}${path.delimiter}${process.env.PATH}` } });
    assert.equal(result.trim(), "14.1");
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("returns no version for a Mach-O without LC_BUILD_VERSION", () => {
  const f = fixture("printf '%s\\n' 'Load command 0' '      cmd LC_UUID' '      uuid deadbeef'");
  try {
    const result = spawnSync(bash, [helper, f.bin], { cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${f.tools}${path.delimiter}${process.env.PATH}` } });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("fails closed when otool fails", () => {
  const f = fixture("echo 'synthetic otool failure' >&2; exit 7");
  try {
    const result = spawnSync(bash, [helper, f.bin], { cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${f.tools}${path.delimiter}${process.env.PATH}` } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Could not inspect Mach-O load commands.*otool exit 7/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("caps otool failure diagnostics while retaining the exit code", () => {
  const f = fixture("printf '%10000s' x >&2; exit 9");
  try {
    const result = spawnSync(bash, [helper, f.bin], { cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${f.tools}${path.delimiter}${process.env.PATH}` } });
    assert.equal(result.status, 9);
    assert.match(result.stderr, /otool exit 9/);
    assert.ok(result.stderr.length < 4300, `diagnostic exceeded cap: ${result.stderr.length}`);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("the old early-exit pipeline is killed by long producer output", () => {
  const f = fixture("printf '%s\\n' 'Load command 1' '      cmd LC_BUILD_VERSION' '      minos 12.3 sdk 14.0' $(seq 1 200000)");
  const baseline = 'set -euo pipefail; otool -l "$1" 2>/dev/null | cat >/dev/null';
  const old = 'set -euo pipefail; v="$(otool -l "$1" 2>/dev/null | awk \'/LC_BUILD_VERSION/{b=1} b && /minos/{print $2; exit}\')"; test "$v" = 12.3';
  try {
    const baselineResult = spawnSync(bash, ["-c", baseline, "baseline", f.bin], { encoding: "utf8", env: { ...process.env, PATH: `${f.tools}${path.delimiter}${process.env.PATH}` } });
    assert.equal(baselineResult.status, 0, baselineResult.stderr);
    const result = spawnSync(bash, ["-c", old, "old-pipeline", f.bin], { encoding: "utf8", env: { ...process.env, PATH: `${f.tools}${path.delimiter}${process.env.PATH}` } });
    assert.notEqual(result.status, 0);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
