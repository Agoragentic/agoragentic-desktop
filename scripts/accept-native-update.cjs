"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { _electron } = require("playwright-core");
const asar = require("@electron/asar");
const site = "https://agoragentic.com/desktop/releases";

function mainProcesses(exe) {
  if (process.platform === "win32") {
    const output = execFileSync("powershell.exe", ["-NoProfile", "-Command",
      "Get-CimInstance Win32_Process -Filter \"Name='Agoragentic Desktop.exe'\" | Where-Object { $_.ExecutablePath -eq $env:DESKTOP_ACCEPT_EXE -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.ProcessId }"],
      { encoding:"utf8", env:{ ...process.env, DESKTOP_ACCEPT_EXE: exe } });
    return output.trim().split(/\s+/).filter(Boolean).map(Number);
  }
  return execFileSync("/bin/ps", ["-axo","pid=,comm="], {encoding:"utf8"}).split("\n").flatMap(line => {
    const match = line.match(/^\s*(\d+)\s+(.+?)\s*$/);
    return match && match[2] === exe ? [Number(match[1])] : [];
  });
}

async function waitFor(read, message) {
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    const result = await read();
    if (result) return result;
    await sleep(1000);
  }
  throw Error(message);
}

async function accept(exe, expected, receipt) {
  if (!process.env.RUNNER_TEMP || process.env.GITHUB_ACTIONS !== "true") throw Error("Use a disposable native GitHub runner for installation acceptance.");
  const runner = fs.realpathSync(process.env.RUNNER_TEMP);
  exe = fs.realpathSync(exe);
  const rel = path.relative(runner, exe);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw Error("Installer acceptance requires an isolated runner installation.");
  const appDir = path.dirname(exe);
  const profile = process.platform === "win32"
    ? path.join(path.dirname(appDir), "Agoragentic Desktop Data", require("node:os").userInfo().username)
    : path.join(require("node:os").homedir(), "Library/Application Support/Agoragentic Desktop");
  // Use the normal installed profile so the app that NSIS or LaunchServices
  // starts itself sees the same marker as the app that requested the upgrade.
  const marker = randomUUID();
  const launch = () => _electron.launch({ executablePath:exe, timeout:60000,
    env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,AGORAGENTIC_DESKTOP_DATA:undefined} });
  let desktop = await launch();
  try {
    const page = await desktop.firstWindow();
    const from = await desktop.evaluate(({app}) => ({version:app.getVersion(), profile:app.getPath("userData")}));
    if (from.version !== "0.19.1" || path.resolve(from.profile) !== path.resolve(profile)) throw Error("Unexpected source version or profile.");
    const conversation = await page.evaluate(() => window.workspace.chat("new"));
    let source = await page.evaluate(() => window.workspace.settings("updates"));
    // 0.19.1 shipped before the first-party website feed was embedded and may
    // still point at the legacy GitHub Releases feed. Exercise the supported
    // migration path instead of treating that durable user setting as a bad
    // install; newer builds already report the canonical feed here.
    const migratedFeed = source.feedUrl !== site;
    if (migratedFeed) {
      await page.evaluate((feed) => window.workspace.settings("setUpdates", { feedUrl: feed, auto: true }), site);
      source = await page.evaluate(() => window.workspace.settings("updates"));
    }
    if (source.feedUrl !== site || !source.signed || !source.canInstall) throw Error("The installed preview could not select the signed first-party feed.");
    const checked = await page.evaluate(() => window.workspace.settings("checkUpdates"));
    if (checked.kind !== "ready" || checked.version !== expected) throw Error("Updater returned " + checked.kind + ": " + (checked.error || checked.version));
    const pid = desktop.process().pid;
    const oldProcess = desktop.process();
    // The restart IPC can close its own window before the response arrives.
    const request = page.evaluate(() => window.workspace.settings("restartToUpdate")).catch(err => {
      if (!/closed|destroyed/i.test(err.message)) throw err;
    });
    await Promise.all([request, waitFor(() => oldProcess.exitCode !== null || oldProcess.signalCode, "The old Desktop process remained open.")]);
    desktop = null;
    const resources = process.platform === "win32" ? path.join(appDir,"resources") : path.resolve(appDir,"../Resources");
    const newPid = await waitFor(() => {
      const next = mainProcesses(exe).find(candidate => candidate !== pid);
      if (!next) return false;
      try { return JSON.parse(asar.extractFile(path.join(resources,"app.asar"),"package.json")).version === expected && next; }
      catch { return false; }
    }, "The updater did not automatically launch the new installation.");
    if (process.platform === "darwin") {
      const bundle = path.resolve(appDir,"../..");
      execFileSync("codesign", ["--verify","--deep","--strict",bundle]);
      execFileSync("spctl", ["--assess","--type","execute",bundle]);
    }
    // Reopen the same native installation under Playwright to inspect its UI.
    if (!mainProcesses(exe).includes(newPid)) throw Error("The updated process stopped before inspection.");
    process.kill(newPid);
    await waitFor(() => !mainProcesses(exe).includes(newPid), "The inspection relaunch could not start.");
    desktop = await launch();
    const newPage = await desktop.firstWindow();
    const version = await desktop.evaluate(({app})=>app.getVersion());
    const persisted = await newPage.evaluate(id=>window.workspace.chat("get",{id}), conversation.id);
    if (!persisted?.id || persisted.id !== conversation.id || version !== expected) throw Error("Updated installation lost the original chat or has the wrong version.");
    const result = {id:marker, from:from.version, version, platform:process.platform, autoRelaunched:true, chatPreserved:true, feed:site, migratedFeed, testedAt:new Date().toISOString()};
    fs.writeFileSync(receipt, JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  } finally { await desktop?.close().catch(()=>{}); }
}
if (require.main === module) accept(...process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
