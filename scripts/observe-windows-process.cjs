"use strict";
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const script = path.join(__dirname, "observe-windows-process.ps1");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function startObservation({ executablePath, receiptPath, timeoutMs = 360000 }) {
  if (process.platform !== "win32") throw Error("Windows process observation requires Windows.");
  if (!executablePath || !receiptPath) throw Error("executablePath and receiptPath are required.");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 7 * 24 * 60 * 60 * 1000) throw Error("timeoutMs is outside the bounded range.");
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "agora-process-observer-"));
  const readyPath = path.join(dir, "ready.json");
  const stopPath = path.join(dir, "stop");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
    "-ExecutablePath", path.resolve(executablePath), "-ReceiptPath", path.resolve(receiptPath), "-ReadyPath", readyPath, "-StopPath", stopPath, "-TimeoutMs", String(timeoutMs)],
    { windowsHide: true, stdio: ["ignore", "ignore", "ignore"] });
  let spawnError = null;
  child.once("error", error => { spawnError = error; });
  const readyDeadline = Date.now() + 10000;
  try {
    while (!fs.existsSync(readyPath)) {
      if (spawnError) throw Error("Process observer failed to spawn: " + spawnError.message);
      if (child.exitCode !== null) throw Error("Process observer exited before ready.");
      if (Date.now() >= readyDeadline) throw Error("Process observer did not become ready.");
      await sleep(25);
    }
  } catch (error) {
    if (child.exitCode === null) child.kill(); // watcher cleanup only; never targets the observed executable
    await fsp.rm(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    ready: JSON.parse(await fsp.readFile(readyPath, "utf8")),
    async stop() {
      await fsp.writeFile(stopPath, "stop", "utf8");
      // Allow the native observer's bounded two-second drain to write its receipt.
      if (child.exitCode === null) await Promise.race([new Promise(resolve => child.once("exit", resolve)), sleep(5000)]);
      if (child.exitCode === null) child.kill(); // bounded cleanup of our watcher only
      if (child.exitCode === null) await Promise.race([new Promise(resolve => child.once("exit", resolve)), sleep(1000)]);
      try {
        if (!fs.existsSync(receiptPath)) return { schema: "agoragentic.windows-process-observer.v1", status: "unavailable", reason: "observer-exit-timeout" };
        return JSON.parse(await fsp.readFile(receiptPath, "utf8"));
      } finally { await fsp.rm(dir, { recursive: true, force: true }); }
    }
  };
}

module.exports = { startObservation };
