"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { _electron } = require("playwright-core");
const asar = require("@electron/asar");
const defaultSite = "https://agoragentic.com/desktop/releases";
const expectedDefaultSite = process.env.DESKTOP_ACCEPT_DEFAULT_FEED || defaultSite;
const sourceVersion = process.env.DESKTOP_ACCEPT_SOURCE_VERSION || "0.19.1";

function failureEvidence(exe, expected, receipt, error) {
  const appDir = path.dirname(exe);
  const resources = process.platform === "win32" ? path.join(appDir, "resources") : path.resolve(appDir, "../Resources");
  let asarVersion = null;
  try { asarVersion = JSON.parse(asar.extractFile(path.join(resources, "app.asar"), "package.json")).version; } catch {}
  let processes = [];
  try {
    if (process.platform === "win32") {
      const raw = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='Agoragentic Desktop.exe'\" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8" });
      processes = raw.trim() ? JSON.parse(raw) : [];
      if (!Array.isArray(processes)) processes = [processes];
      processes = processes.map(({ ProcessId, ExecutablePath }) => ({ pid: ProcessId, path: ExecutablePath }));
    }
  } catch {}
  let installed = null;
  try {
    if (process.platform === "win32") {
      const raw = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "$rows=Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue } | Where-Object { $_.DisplayName -eq 'Agoragentic Desktop' } | Select-Object DisplayName,DisplayVersion,InstallLocation; $rows | ConvertTo-Json -Compress"], { encoding: "utf8" });
      installed = raw.trim() ? JSON.parse(raw) : null;
    }
  } catch {}
  const result = { ok: false, error: String(error?.message || error), expected, exe, appDir, asarVersion, processes, installed, capturedAt: new Date().toISOString() };
  try { fs.writeFileSync(receipt, JSON.stringify(result, null, 2)); } catch {}
  return result;
}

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

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

async function sha256Manifest(feed) {
  const response = await fetch(feed.replace(/\/$/, "") + "/manifest.json");
  if (!response.ok) throw Error("Manifest request failed: " + response.status);
  return crypto.createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex");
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
    if (from.version !== sourceVersion || path.resolve(from.profile) !== path.resolve(profile)) throw Error("Unexpected source version or profile.");
    const conversation = await page.evaluate(() => window.workspace.chat("new"));
    // The updater is initialized after the first renderer window. Wait for its
    // signed feed state instead of reading the transient idle placeholder.
    const source = await waitFor(async () => {
      const status = await page.evaluate(() => window.workspace.settings("updates"));
      return status?.feedUrl && status.signed ? status : false;
    }, "The installed preview never exposed its signed default feed.");
    if (source.feedUrl !== expectedDefaultSite) throw Error("The installed preview selected an unexpected default update feed: " + source.feedUrl);
    const override = process.env.DESKTOP_ACCEPT_FEED || "";
    if (override && override !== expectedDefaultSite) {
      await page.evaluate(feed => window.workspace.settings("setUpdates", { feedUrl: feed }), override);
      await waitFor(async () => {
        const status = await page.evaluate(() => window.workspace.settings("updates"));
        return status?.feedUrl === override && status.signed ? status : false;
      }, "The installed preview did not accept the signed HTTPS acceptance feed.");
    }
    const activeFeed = override || source.feedUrl;
    const active = await page.evaluate(() => window.workspace.settings("updates"));
    if (!active.canInstall) throw Error("The installed preview selected the signed feed but cannot install updates on this runner (kind=" + (active.kind || "unknown") + ").");
    const manifestSha256 = await sha256Manifest(activeFeed);
    const conversationMarker = "native-update-acceptance:" + marker;
    const sent = await page.evaluate(({id, text}) => window.workspace.chat("send", { id, text }), { id: conversation.id, text: conversationMarker });
    if (!sent) throw Error("The acceptance marker could not be written to the source chat.");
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
      const running = mainProcesses(exe);
      if (running.length !== 1) return false;
      const next = running.find(candidate => candidate !== pid);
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
    if (!persisted?.id || persisted.id !== conversation.id || !persisted.messages?.some(message => message.content === conversationMarker) || version !== expected) throw Error("Updated installation lost the acceptance receipt or has the wrong version.");
    const packageSha256 = sha256File(path.join(resources, "app.asar"));
    const result = {id:marker, from:from.version, version, platform:process.platform, autoRelaunched:true, mainProcessCount:1, chatPreserved:true, receiptMarker:conversationMarker, feed:activeFeed, manifestSha256, packageSha256, candidateCommit:process.env.DESKTOP_ACCEPT_CANDIDATE_COMMIT || null, testedAt:new Date().toISOString()};
    fs.writeFileSync(receipt, JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  } finally { await desktop?.close().catch(()=>{}); }
}
if (require.main === module) {
  const args = process.argv.slice(2);
  accept(...args).catch(e=>{ failureEvidence(args[0], args[1], args[2], e); console.error(e.message); process.exitCode=1; });
}
