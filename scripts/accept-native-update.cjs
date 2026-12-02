"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { _electron } = require("playwright-core");
const asar = require("@electron/asar");
const { startObservation } = require("./observe-windows-process.cjs");
const defaultSite = "https://agoragentic.com/desktop/releases";
const expectedDefaultSite = process.env.DESKTOP_ACCEPT_DEFAULT_FEED || defaultSite;
const sourceVersion = process.env.DESKTOP_ACCEPT_SOURCE_VERSION || "0.19.1";

function requireInstallerExit(observation) {
  if (observation?.status !== "observed" || !observation.observed?.length ||
      observation.observed.some(item => item.status !== "exited" || item.exitCode !== 0)) {
    throw Error("The downloaded installer did not have a verified successful exit.");
  }
}

function installedVersion(exe) {
  const resources = process.platform === "win32" ? path.join(path.dirname(exe), "resources") : path.resolve(path.dirname(exe), "../Resources");
  try { return JSON.parse(asar.extractFile(path.join(resources, "app.asar"), "package.json")).version; } catch { return null; }
}

function failureEvidence(exe, expected, receipt, error, diagnostic = {}) {
  const appDir = path.dirname(exe);
  const asarVersion = installedVersion(exe);
  let processes = [];
  try {
    if (process.platform === "win32") {
      const raw = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='Agoragentic Desktop.exe'\" | Select-Object ProcessId,ExecutablePath,@{n='MainProcess';e={$_.CommandLine -notmatch '--type='}} | ConvertTo-Json -Compress"], { encoding: "utf8", windowsHide: true, timeout: 15000 });
      processes = raw.trim() ? JSON.parse(raw) : [];
      if (!Array.isArray(processes)) processes = [processes];
      processes = processes.map(({ ProcessId, ExecutablePath, MainProcess }) => ({ pid: ProcessId, path: ExecutablePath, mainProcess: MainProcess, asarVersion: ExecutablePath ? installedVersion(ExecutablePath) : null }));
    }
  } catch {}
  let installed = null;
  try {
    if (process.platform === "win32") {
      const raw = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "$rows=Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue } | Where-Object { $_.DisplayName -match '^Agoragentic Desktop(?: |$)' } | Select-Object PSChildName,DisplayName,DisplayVersion,InstallLocation,DisplayIcon; $rows | ConvertTo-Json -Compress"], { encoding: "utf8", windowsHide: true, timeout: 15000 });
      installed = raw.trim() ? JSON.parse(raw) : null;
    }
  } catch {}
  const result = { ok: false, error: String(error?.message || error), expected, from: sourceVersion, exe, appDir, asarVersion, processes, installed, diagnostic, capturedAt: new Date().toISOString() };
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

async function signedManifest(feed) {
  const response = await fetch(feed.replace(/\/$/, "") + "/manifest.json");
  if (!response.ok) throw Error("Manifest request failed: " + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  return { bytes, manifest: JSON.parse(bytes.toString("utf8")), sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
}

function selectedPackage(manifest) {
  const kind = process.platform === "darwin" ? "app-bundle" : "nsis";
  return (manifest.packages || []).find((item) => item.platform === process.platform && item.arch === process.arch && item.kind === kind && /^[0-9a-f]{64}$/.test(item.sha256 || "") && Number.isSafeInteger(item.size) && item.size > 0 && item.url);
}

function downloadedPackage(profile, manifest) {
  const pkg = selectedPackage(manifest);
  if (!pkg) throw Error("The signed update manifest has no installable package for " + process.platform + "/" + process.arch + ".");
  const name = path.basename(new URL(pkg.url).pathname).replace(/[^\w.-]/g, "_");
  const file = path.join(profile, "updates", manifest.version, name);
  if (!fs.existsSync(file)) throw Error("The updater reported ready but its downloaded package is missing: " + file);
  const stat = fs.statSync(file);
  const sha256 = sha256File(file);
  if (stat.size !== pkg.size || sha256 !== pkg.sha256) throw Error("The cached update package does not match the signed manifest.");
  return { file, sha256, size: stat.size, manifestPackage: pkg };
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

async function accept(exe, expected, receipt, diagnostic = {}) {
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
  diagnostic.stage = "launch-source";
  let observer;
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
    const signed = await signedManifest(activeFeed);
    const manifestSha256 = signed.sha256;
    const conversationMarker = "native-update-acceptance:" + marker;
    // Use the deterministic owner-memory command rather than asking a fresh
    // lab profile to invoke an unconfigured inference provider.
    const markerPrompt = "Remember that this installation has acceptance marker " + conversationMarker;
    const sent = await page.evaluate(({id, text}) => window.workspace.chat("send", { id, text }), { id: conversation.id, text: markerPrompt });
    if (!sent) throw Error("The acceptance marker could not be written to the source chat.");
    const memoryReceipt = sent.messages?.find(message => message.role === "assistant" && message.kind === "owner-memory");
    if (!memoryReceipt) throw Error("The source chat did not produce its local memory receipt.");
    const checked = await page.evaluate(() => window.workspace.settings("checkUpdates"));
    if (checked.kind !== "ready" || checked.version !== expected) throw Error("Updater returned " + checked.kind + ": " + (checked.error || checked.version));
    // Capture the actual downloaded installer before restart. This must be the
    // manifest-selected package, not app.asar (which is only the installed
    // application payload and is not what the updater downloaded).
    const downloaded = downloadedPackage(profile, signed.manifest);
    diagnostic.package = { file: downloaded.file, sha256: downloaded.sha256, size: downloaded.size, manifestSha256 };
    diagnostic.stage = "restart-request";
    if (process.platform === "win32") {
      observer = await startObservation({ executablePath: downloaded.file, receiptPath: receipt + ".installer.json", timeoutMs: 12 * 60_000 });
      diagnostic.installerObserverReady = observer.ready;
      diagnostic.installerObservationScope = "Exact downloaded installer only; inner NSIS/elevated child exit is not established.";
    }
    const pid = desktop.process().pid;
    const oldProcess = desktop.process();
    // The restart IPC can close its own window before the response arrives.
    const request = page.evaluate(() => window.workspace.settings("restartToUpdate")).catch(err => {
      if (!/closed|destroyed/i.test(err.message)) throw err;
    });
    await Promise.all([request, waitFor(() => oldProcess.exitCode !== null || oldProcess.signalCode, "The old Desktop process remained open.")]);
    desktop = null;
    diagnostic.stage = "waiting-for-new-installation";
    const resources = process.platform === "win32" ? path.join(appDir,"resources") : path.resolve(appDir,"../Resources");
    const newPid = await waitFor(() => {
      const running = mainProcesses(exe);
      if (running.length !== 1) return false;
      const next = running.find(candidate => candidate !== pid);
      if (!next) return false;
      try { return JSON.parse(asar.extractFile(path.join(resources,"app.asar"),"package.json")).version === expected && next; }
      catch { return false; }
    }, "The updater did not automatically launch the new installation.");
    if (observer) { diagnostic.installerObservation = await observer.stop(); observer = null; }
    if (process.platform === "win32") requireInstallerExit(diagnostic.installerObservation);
    diagnostic.stage = "checking-chat-continuity";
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
    if (!persisted?.id || persisted.id !== conversation.id || !persisted.messages?.some(message => message.role === "user" && message.content === markerPrompt) ||
      !persisted.messages.some(message => message.role === "assistant" && message.kind === "owner-memory" && message.content === memoryReceipt.content && message.created === memoryReceipt.created) ||
      version !== expected) throw Error("Updated installation lost the acceptance chat or receipt, or has the wrong version.");
    const appAsar = path.join(resources, "app.asar");
    const result = {id:marker, from:from.version, version, platform:process.platform, autoRelaunched:true, mainProcessCount:1, chatPreserved:true, receiptMarker:conversationMarker, feed:activeFeed, manifestSha256, packageSha256:downloaded.sha256, packageSize:downloaded.size, manifestPackage: { platform: downloaded.manifestPackage.platform, arch: downloaded.manifestPackage.arch, kind: downloaded.manifestPackage.kind, size: downloaded.manifestPackage.size, sha256: downloaded.manifestPackage.sha256, file: path.basename(downloaded.file) }, appAsarSha256: sha256File(appAsar), candidateCommit:process.env.DESKTOP_ACCEPT_CANDIDATE_COMMIT || null, lab: process.env.DESKTOP_ACCEPT_LAB === "true", testedAt:new Date().toISOString()};
    result.diagnostic = process.env.DESKTOP_ACCEPT_DIAGNOSTIC === "true";
    result.installerObservation = diagnostic.installerObservation || null;
    fs.writeFileSync(receipt, JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  } finally {
    if (observer) diagnostic.installerObservation = await observer.stop().catch(error => ({status: "unavailable", reason: error.message}));
    await desktop?.close().catch(()=>{});
  }
}
if (require.main === module) {
  const args = process.argv.slice(2);
  const diagnostic = { stage: "preflight", sourceCommit: process.env.GITHUB_SHA || null, diagnosticOnly: process.env.DESKTOP_ACCEPT_DIAGNOSTIC === "true" };
  accept(args[0], args[1], args[2], diagnostic).catch(e=>{ console.error(JSON.stringify(failureEvidence(args[0], args[1], args[2], e, diagnostic))); process.exitCode=1; });
}
module.exports = { installedVersion, failureEvidence, requireInstallerExit };
