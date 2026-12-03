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

test("workflow resolves the installed Electron executable instead of assuming a helper bundle path", () => {
  const workflow = fs.readFileSync(path.join(repo, ".github", "workflows", "desktop-release.yml"), "utf8").replace(/\r\n/g, "\n");
  const preflight = workflow.slice(workflow.indexOf("- name: Preflight Electron Mach-O minimum OS"));
  const bootstrapOffset = preflight.indexOf(`node -e 'require("electron")'`);
  const captureOffset = preflight.indexOf(`ELECTRON_BIN="$(node -p 'require("electron")')"`);
  assert.ok(bootstrapOffset >= 0 && captureOffset > bootstrapOffset);
  assert.ok(workflow.includes(`ELECTRON_BIN="$(node -p 'require("electron")')"`));
  assert.ok(preflight.includes('test -f "$ELECTRON_BIN"'));
  assert.ok(workflow.includes('scripts/mac-minimum-os.sh \\\n            "$ELECTRON_BIN"'));
  assert.doesNotMatch(preflight, /Electron Helper \(Renderer\)/);
});

test("cold-start workflow binding separates Electron bootstrap output from path capture", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ag-electron-bind-"));
  const electron = path.join(dir, "node_modules", "electron");
  const tools = path.join(dir, "bin");
  const binary = path.join(electron, "dist", "Electron");
  const inspected = path.join(dir, "inspected");
  fs.mkdirSync(electron, { recursive: true });
  fs.mkdirSync(tools);
  fs.mkdirSync(path.join(dir, "scripts"));
  fs.copyFileSync(path.join(repo, helper), path.join(dir, helper));
  fs.writeFileSync(path.join(electron, "index.js"), [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const file = path.join(__dirname, 'dist', 'Electron');",
    "if (!fs.existsSync(file)) { console.log('Downloading Electron binary...'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'synthetic Mach-O'); }",
    "module.exports = file.split(path.sep).join('/');",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(tools, "otool"), '#!/usr/bin/env bash\nset -e\ntest "$1" = -m\ntest "$2" = -l\ntest -f "$3"\nprintf inspected > "$AG_INSPECTED"\nprintf \'%s\\n\' \'cmd LC_BUILD_VERSION\' \'minos 13.0 sdk 14.0\'\n');
  fs.chmodSync(path.join(tools, "otool"), 0o755);
  const workflow = fs.readFileSync(path.join(repo, ".github", "workflows", "desktop-release.yml"), "utf8").replace(/\r\n/g, "\n");
  const block = workflow.split("- name: Preflight Electron Mach-O minimum OS\n        run: |\n")[1]?.split("\n      - name:")[0];
  assert.ok(block, "actual workflow preflight block is required");
  const script = "set -euo pipefail\n" + block.split("\n").map(line => line.replace(/^ {10}/, "")).join("\n");
  const options = {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, AG_INSPECTED: inspected.replace(/\\/g, "/"), PATH: `${tools}${path.delimiter}${process.env.PATH}` },
  };
  try {
    const result = spawnSync(bash, ["-c", script], options);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Downloading Electron binary/);
    assert.equal(fs.readFileSync(inspected, "utf8"), "inspected");
    fs.unlinkSync(binary);
    fs.unlinkSync(inspected);
    const mutant = script.replace("node -e 'require(\"electron\")'", "");
    assert.notEqual(mutant, script);
    const rejected = spawnSync(bash, ["-c", mutant], options);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /Resolved Electron executable is missing: Downloading Electron binary/);
    assert.equal(fs.existsSync(inspected), false, "malformed cold-start path must fail before inspection");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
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
