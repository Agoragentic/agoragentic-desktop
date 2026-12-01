"use strict";
// Platform differences in one place: Windows (the original target) and macOS. Every function takes the platform
// (and where it matters the architecture) as an argument, so tests can check the macOS paths on a Windows PC.
const path = require("node:path");

const isWindows = (platform = process.platform) => platform === "win32";
const isMac = (platform = process.platform) => platform === "darwin";

// "gh" -> "gh.exe" on Windows; macOS and Linux binaries have no extension.
function exe(name, platform = process.platform) {
  return isWindows(platform) ? name + ".exe" : name;
}

function osName(platform = process.platform) {
  return isWindows(platform) ? "Windows" : isMac(platform) ? "macOS" : platform === "linux" ? "Linux" : String(platform);
}

// Electron's safeStorage uses DPAPI on Windows and the login Keychain on macOS.
function credentialStore(platform = process.platform) {
  return isWindows(platform) ? "Windows credential encryption" : isMac(platform) ? "macOS Keychain encryption" : "System credential encryption";
}
const encryptionUnavailable = (platform = process.platform) => credentialStore(platform) + " is unavailable.";
// Where an encrypted secret is bound: it can't be read on another account (Windows) or another Mac user (Keychain).
function credentialOwner(platform = process.platform) {
  return isWindows(platform) ? "Windows account" : isMac(platform) ? "macOS user account" : "user account";
}

// The bundled llama.cpp engine. Windows ships a CPU build and a Vulkan build (vulkan/). macOS ships one build per
// architecture: on Apple Silicon it is the Metal build (GPU through unified memory); the Intel build is CPU-only.
// The same macOS binary runs on the CPU when told to offload no layers.
function engineLayout(resources, platform = process.platform, arch = process.arch) {
  const root = path.resolve(resources || ".");
  if (isWindows(platform))
    return {
      cpu: { backend: "cpu", binary: path.join(root, "llama-server.exe"), args: [] },
      gpu: { backend: "vulkan", binary: path.join(root, "vulkan", "llama-server.exe") },
    };
  const binary = path.join(root, "llama-server");
  return {
    cpu: { backend: "cpu", binary, args: isMac(platform) ? ["--gpu-layers", "0"] : [] },
    gpu: isMac(platform) && arch === "arm64" ? { backend: "metal", binary } : null,
  };
}
// The binary and the backend-specific arguments for one selection.
function engineCommand(resources, selection = {}, platform = process.platform, arch = process.arch) {
  const layout = engineLayout(resources, platform, arch);
  const gpu = layout.gpu && selection.backend === layout.gpu.backend ? layout.gpu : null;
  if (!gpu) return { backend: "cpu", binary: layout.cpu.binary, args: [...layout.cpu.args] };
  const args = ["--gpu-layers", "all", "--verbosity", "4"];
  // Vulkan picks a card by name ("Vulkan0"); Metal has one device, the Apple GPU.
  if (gpu.backend === "vulkan" && selection.device !== undefined && selection.device !== null)
    args.push("--device", typeof selection.device === "number" ? "Vulkan" + selection.device : String(selection.device));
  return { backend: gpu.backend, binary: gpu.binary, args };
}

// Where the workspace (database, models list, logs) lives.
//  Windows installed: next to the install folder, per Windows user. Windows portable / development: beside the app.
//  macOS packaged: ~/Library/Application Support/Agoragentic Desktop. An app bundle is signed and often read-only,
//  so nothing may be written inside it.
function dataDirectory({ platform = process.platform, packaged, installed, appDir, appData, username }) {
  if (isMac(platform) && packaged) return path.join(appData, "Agoragentic Desktop");
  if (installed) return path.join(path.dirname(appDir), "Agoragentic Desktop Data", username);
  return path.join(appDir, "workspace-data");
}
// "Installed" unlocks the tray, start at login and in-place updates. On Windows the NSIS installer leaves
// installed.flag; on macOS any packaged copy runs from an .app bundle.
function isInstalled({ platform = process.platform, packaged, execPath, flagExists }) {
  if (!packaged) return false;
  if (isMac(platform)) return Boolean(macBundle(execPath));
  return Boolean(flagExists);
}
// "/Applications/Agoragentic Desktop.app/Contents/MacOS/Agoragentic Desktop" -> "/Applications/Agoragentic Desktop.app"
function macBundle(execPath) {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(String(execPath || "").replace(/\\/g, "/"));
  return m ? m[1] : null;
}
// How the updater may install: the NSIS setup on Windows; on macOS ("app-bundle", as Linger's updater) it unpacks the
// signed .app.tar.gz beside the installed app and swaps the bundles, which needs write access to the folder holding
// the app (an admin user in /Applications, or ~/Applications). Otherwise it only points to the download.
function updateInstallKind({ platform = process.platform, installed, bundleWritable }) {
  if (!installed) return "download";
  if (isWindows(platform)) return "nsis";
  if (isMac(platform) && bundleWritable) return "app-bundle";
  return "download";
}
// Name of the release file for one platform and architecture, as electron-builder writes it (see package.json).
// macOS follows Linger's names: <name>-<version>-macos-<arch>.dmg to install, .app.tar.gz for updates.
function releaseArtifact(version, platform, arch) {
  if (isWindows(platform)) return "Agoragentic-Desktop-" + version + "-Windows-Setup.exe";
  if (isMac(platform)) return "Agoragentic-Desktop-" + version + "-macos-" + arch + ".app.tar.gz";
  throw Error("No release package for " + platform + ".");
}

// Window frame: macOS keeps the native traffic lights over a full-height page (Linger's inset chrome, same position).
function windowChrome(platform = process.platform) {
  return isMac(platform) ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 13 } } : { autoHideMenuBar: true };
}
// As Linger and other Mac apps: closing the window hides it and the app stays in the Dock (and menu bar) until ⌘Q.
// Windows keeps its own setting: quit, or keep working in the tray when "background on close" is on.
function closeHidesWindow({ platform = process.platform, backgroundOnClose = false } = {}) {
  return isMac(platform) || Boolean(backgroundOnClose);
}
// What to tell the person after turning on "open at login" on macOS 13 and later, from Electron's
// getLoginItemSettings().status (SMAppService). null when it is on.
function loginItemMessage(status) {
  if (status === "requires-approval") return "Allow Agoragentic Desktop in System Settings → General → Login Items (opened for you), then it opens when you log in.";
  if (status === "not-found") return "macOS couldn't register Desktop to open at login. Move Agoragentic Desktop to Applications and try again.";
  return null;
}
// macOS needs an application menu for Cmd+Q, Cmd+W, copy and paste and the Window menu. Windows removes the menu.
function macMenuTemplate(appName = "Agoragentic Desktop", { show } = {}) {
  return [
    { label: appName, submenu: [{ role: "about" }, { type: "separator" }, { role: "services" }, { type: "separator" },
      { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] },
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" },
      { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu", submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "close" }, { type: "separator" },
      ...(show ? [{ label: "Agoragentic Desktop", accelerator: "Cmd+0", click: show }] : []), { role: "front" }] },
  ];
}

// Apps opened from Finder or the Dock get launchd's minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin), which misses
// Homebrew, npm globals and user tools such as codex, claude, gh, git and tailscale. Linger's approach: ask the
// user's login shell for its PATH (loginShellPath), and until then (or if that fails) add the usual folders.
// `shellPath` (the login shell's PATH) comes first, so the terminal's order wins.
const COMMON_DIRECTORIES = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/local/sbin", "~/.local/bin", "~/.npm-global/bin", "~/.volta/bin", "~/.bun/bin", "~/.cargo/bin", "~/.claude/local"];
function extendedPath(currentPath, platform = process.platform, home = "", shellPath = "") {
  if (!isMac(platform)) return currentPath;
  const extra = COMMON_DIRECTORIES.filter((dir) => home || !dir.startsWith("~")).map((dir) => dir.replace(/^~/, home));
  const parts = [];
  for (const dir of [...String(shellPath || "").split(":"), ...String(currentPath || "").split(":"), ...extra])
    if (dir && dir.startsWith("/") && !parts.includes(dir)) parts.push(dir);
  return parts.join(":");
}
// The PATH a new Terminal window gets: run the account's shell as an interactive login shell (so nvm, volta, fnm
// and Homebrew set up in .zprofile / .zshrc are included), with markers around `env -0` so banners don't matter.
// Interactive and plain login shells start together; a hanging profile costs one timeout. macOS only.
const ENV_MARKER = "__AGORAGENTIC_ENV__";
function parseShellEnv(stdout) {
  const match = new RegExp(ENV_MARKER + "([\\s\\S]*?)" + ENV_MARKER).exec(String(stdout || ""));
  const vars = {};
  for (const entry of (match?.[1] || "").split("\0")) {
    const i = entry.indexOf("=");
    if (i > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.slice(0, i))) vars[entry.slice(0, i)] = entry.slice(i + 1);
  }
  return vars;
}
async function loginShellPath({ platform = process.platform, env = process.env, shell, execFileImpl = require("node:child_process").execFile, timeoutMs = 10000 } = {}) {
  if (!isMac(platform)) return "";
  const sh = String(shell || env.SHELL || "").trim();
  if (!sh.startsWith("/")) return "";
  const script = "printf '" + ENV_MARKER + "'; /usr/bin/env -0; printf '" + ENV_MARKER + "'";
  const base = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: sh };
  for (const key of ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TERM"]) if (env[key] !== undefined) base[key] = env[key];
  const probe = (flags) => new Promise((resolve) => execFileImpl(sh, [flags, script], { timeout: timeoutMs, env: base, maxBuffer: 1024 * 1024 },
    (error, stdout) => resolve(error ? "" : parseShellEnv(stdout).PATH || "")));
  const interactive = probe("-ilc"), login = probe("-lc");
  return (await interactive) || (await login);
}
// Installed GitHub CLI locations, after the bundled copy.
function ghCandidates({ platform = process.platform, env = process.env, bundled } = {}) {
  const list = [bundled];
  if (isWindows(platform))
    list.push(path.join(env.ProgramFiles || "C:/Program Files", "GitHub CLI", "gh.exe"),
      path.join(env["ProgramFiles(x86)"] || "C:/Program Files (x86)", "GitHub CLI", "gh.exe"));
  else list.push("/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh");
  return list.filter((item) => item && path.isAbsolute(item));
}
// The Tailscale command line: Program Files on Windows; on macOS the App Store / standalone app carries it inside.
function tailscaleCandidates({ platform = process.platform, env = process.env } = {}) {
  if (isWindows(platform))
    return [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"]].filter(Boolean).map((dir) => path.join(dir, "Tailscale", "tailscale.exe"));
  if (isMac(platform)) return ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"];
  return ["/usr/bin/tailscale", "/usr/local/bin/tailscale"];
}

// `codesign -dv --verbose=4` prints to stderr; the team identifier and first Authority name the signer.
function parseCodesign(output) {
  const text = String(output || "");
  const team = /^TeamIdentifier=(.+)$/m.exec(text)?.[1]?.trim();
  const authority = /^Authority=(.+)$/m.exec(text)?.[1]?.trim() || "";
  return { teamId: team && team !== "not set" ? team : null, authority };
}

module.exports = {
  isWindows, isMac, exe, osName, credentialStore, credentialOwner, encryptionUnavailable,
  engineLayout, engineCommand, dataDirectory, isInstalled, macBundle, updateInstallKind, releaseArtifact,
  windowChrome, closeHidesWindow, loginItemMessage, macMenuTemplate, extendedPath, loginShellPath, parseShellEnv, COMMON_DIRECTORIES, ghCandidates, tailscaleCandidates, parseCodesign,
};
