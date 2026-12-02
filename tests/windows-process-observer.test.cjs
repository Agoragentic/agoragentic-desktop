"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const { startObservation } = require("../scripts/observe-windows-process.cjs");

async function fixture(dir) {
  const source = path.join(dir, "fixture.cs");
  const exe = path.join(dir, "fixture.exe");
  await fsp.writeFile(source, "using System; class P { static void Main(string[] a) { System.Threading.Thread.Sleep(int.Parse(a[0])); Environment.Exit(23); } }");
  execFileSync(path.join(process.env.WINDIR, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), ["/nologo", "/target:exe", "/out:" + exe, source], { windowsHide: true });
  return exe;
}

test("observes a unique harmless process exit without termination", { skip: process.platform !== "win32" }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "agora-observer-test-"));
  const exe = await fixture(dir);
  const receipt = path.join(dir, "receipt.json");
  // A loaded Windows runner can spend several seconds enumerating MainModule
  // handles. Keep the harmless fixture alive long enough for the observer's
  // ready handshake and a complete poll before asserting its real exit code.
  const observer = await startObservation({ executablePath: exe, receiptPath: receipt, timeoutMs: 30000 });
  const child = spawn(exe, ["12000"], { windowsHide: true, stdio: "ignore" });
  const exited = new Promise(resolve => child.once("exit", resolve));
  await exited;
  const result = await observer.stop();
  assert.equal(result.status, "observed");
  assert.equal(result.observed.length, 1);
  assert.equal(result.observed[0].status, "exited");
  assert.equal(result.observed[0].exitCode, 23);
  assert.equal(result.observed[0].executablePath.toLowerCase(), exe.toLowerCase());
  await fsp.rm(dir, { recursive: true, force: true });
});

test("excludes a process that existed before observation", { skip: process.platform !== "win32" }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "agora-observer-baseline-"));
  const exe = await fixture(dir), receipt = path.join(dir, "receipt.json");
  const child = spawn(exe, ["5000"], { windowsHide: true, stdio: "ignore" });
  const exited = new Promise(resolve => child.once("exit", resolve));
  const observer = await startObservation({ executablePath: exe, receiptPath: receipt, timeoutMs: 1000 });
  const result = await observer.stop();
  assert.equal(result.status, "not-observed");
  await exited;
  await fsp.rm(dir, { recursive: true, force: true });
});

test("stopping an observed live process preserves unknown and never terminates it", { skip: process.platform !== "win32" }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "agora-observer-drain-"));
  const exe = await fixture(dir), receipt = path.join(dir, "receipt.json");
  const observer = await startObservation({ executablePath: exe, receiptPath: receipt, timeoutMs: 12000 });
  // Process enumeration opens MainModule handles for every process.  On a
  // loaded Windows runner that can take well over the nominal 50ms polling
  // interval, so leave a generous live window before asserting observation.
  const child = spawn(exe, ["12000"], { windowsHide: true, stdio: "ignore" });
  const exited = new Promise(resolve => child.once("exit", resolve));
  try {
    await new Promise(resolve => setTimeout(resolve, 2000));
    const result = await observer.stop();
    assert.equal(result.status, "observed");
    assert.equal(result.observed[0].status, "unknown");
    assert.equal(result.observed[0].exitCode, null);
    assert.equal(child.exitCode, null);
    assert.equal(await exited, 23);
  } finally {
    await exited;
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  }
});

test("reports a missed short-lived process as not-observed after timeout", { skip: process.platform !== "win32" }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "agora-observer-timeout-"));
  const exe = await fixture(dir), receipt = path.join(dir, "receipt.json");
  const observer = await startObservation({ executablePath: exe, receiptPath: receipt, timeoutMs: 150 });
  await new Promise(resolve => setTimeout(resolve, 500));
  const result = await observer.stop();
  assert.equal(result.status, "not-observed");
  assert.equal(result.timedOut, true);
  const child = spawn(exe, ["500"], { windowsHide: true, stdio: "ignore" });
  await new Promise(resolve => child.once("exit", resolve));
  await fsp.rm(dir, { recursive: true, force: true });
});
