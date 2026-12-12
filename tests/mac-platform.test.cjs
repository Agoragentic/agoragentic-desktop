"use strict";
// macOS code paths, checked on any computer by passing the platform in.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const platform = require("../src/platform.cjs");
const hardware = require("../src/hardware.cjs");
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), "agora-mac-" + p + "-"));

test("executables, names and credential wording follow the platform", () => {
  assert.equal(platform.exe("gh", "win32"), "gh.exe");
  assert.equal(platform.exe("gh", "darwin"), "gh");
  assert.equal(platform.osName("darwin"), "macOS");
  assert.equal(platform.osName("win32"), "Windows");
  assert.equal(platform.encryptionUnavailable("win32"), "Windows credential encryption is unavailable.");
  assert.equal(platform.encryptionUnavailable("darwin"), "macOS Keychain encryption is unavailable.");
  assert.equal(platform.credentialOwner("darwin"), "macOS user account");
});

test("the engine is Vulkan or CPU on Windows, Metal or CPU on Apple Silicon, CPU only on Intel Macs", () => {
  const r = path.resolve("res");
  const win = platform.engineCommand(r, { backend: "vulkan", device: 1 }, "win32", "x64");
  assert.deepEqual(win, { backend: "vulkan", binary: path.join(r, "vulkan", "llama-server.exe"), args: ["--gpu-layers", "all", "--verbosity", "4", "--device", "Vulkan1"] });
  assert.equal(platform.engineCommand(r, {}, "win32", "x64").binary, path.join(r, "llama-server.exe"));
  const metal = platform.engineCommand(r, { backend: "metal", device: "Vulkan0" }, "darwin", "arm64");
  assert.deepEqual(metal, { backend: "metal", binary: path.join(r, "llama-server"), args: ["--gpu-layers", "all", "--verbosity", "4"] }, "Metal takes no --device");
  assert.deepEqual(platform.engineCommand(r, { backend: "cpu" }, "darwin", "arm64"), { backend: "cpu", binary: path.join(r, "llama-server"), args: ["--gpu-layers", "0"] });
  assert.equal(platform.engineCommand(r, { backend: "metal" }, "darwin", "x64").backend, "cpu", "Intel builds have no Metal");
  assert.equal(platform.engineCommand(r, { backend: "vulkan" }, "darwin", "arm64").backend, "cpu", "no Vulkan build on macOS");
  assert.equal(platform.engineLayout(r, "darwin", "x64").gpu, null);
});

test("createEngine starts the macOS binary with Metal offload", async () => {
  const dir = tmp("engine");
  fs.writeFileSync(path.join(dir, "llama-server"), "");
  fs.writeFileSync(path.join(dir, "starter.gguf"), "");
  let spawned;
  const spawnImpl = (bin, args, opts) => {
    spawned = { bin, args, opts };
    const proc = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), exitCode: null, signalCode: null, kill() {} });
    setImmediate(() => proc.emit("error", Error("fake engine")));
    return proc;
  };
  const engine = require("../src/engine.cjs").createEngine(dir, { platform: "darwin", arch: "arm64", spawnImpl });
  await assert.rejects(() => engine.connect({ backend: "metal" }), /fake engine/);
  assert.equal(spawned.bin, path.join(dir, "llama-server"));
  assert.deepEqual(spawned.args.slice(-4), ["--gpu-layers", "all", "--verbosity", "4"]);
  assert.ok(!spawned.args.includes("--device"));
});

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               20000.
Pages active:                            300000.
Pages inactive:                          280000.
Pages speculative:                        10000.
Pages wired down:                        150000.
Pages purgeable:                          10000.
`;
function fakeExec(outputs) {
  const calls = [];
  const impl = (cmd, args, _opts, cb) => { calls.push([cmd, ...args]); const key = [cmd, ...args].join(" "); key in outputs ? cb(null, outputs[key], "") : cb(Error("missing " + key)); };
  return { impl, calls };
}

test("Apple Silicon memory: vm_stat for what's available, two thirds of RAM for Metal", async () => {
  assert.equal(hardware.parseVmStat(VM_STAT), Math.floor((320000 * 16384) / 1048576));
  assert.equal(hardware.parseVmStat("no page size"), null);
  assert.equal(hardware.appleGpuBudgetMiB(16384), Math.floor(16384 * 0.67));
  assert.equal(hardware.appleGpuBudgetMiB(65536), 49152, "three quarters on 36 GB and larger");
  assert.equal(hardware.appleGpuBudgetMiB(16384, 14000), 14000, "iogpu.wired_limit_mb wins when set");
  const { impl, calls } = fakeExec({
    "/usr/bin/vm_stat": VM_STAT,
    "/usr/sbin/sysctl -n machdep.cpu.brand_string": "Apple M2 Pro\n",
    "/usr/sbin/sysctl -n iogpu.wired_limit_mb": "0\n",
  });
  const h = await hardware.inspectHardware({ platform: "darwin", arch: "arm64", execFileImpl: impl, totalmem: () => 16 * 1024 ** 3, freemem: () => 300 * 1024 ** 2 });
  assert.ok(!calls.some((c) => /powershell/i.test(c[0])), "no PowerShell on macOS");
  assert.equal(h.backend, "metal");
  assert.equal(h.gpuDevice.name, "Apple M2 Pro GPU");
  assert.equal(h.availableRamMiB, 5000, "available memory comes from vm_stat, not os.freemem");
  assert.equal(h.gpuDevice.freeMiB, 5000);
  assert.equal(hardware.engineLabel(h), "llama.cpp · Metal");
  assert.equal(hardware.deviceFor(h), undefined);
  // A 3 GB model fits on the Apple GPU; a 6 GB model does not with 5 GB available.
  assert.ok(hardware.recommendModel(h, [{ sizeMiB: 3000 }]));
  assert.equal(hardware.recommendModel(h, [{ sizeMiB: 6000 }]), null);
  // The other lane's resident model reduces what's free.
  assert.equal(hardware.withGpuReserve(h, 2000).metalDevice.freeMiB, 3000);
});

test("Intel Macs and Windows keep their own detection", async () => {
  const { impl } = fakeExec({ "/usr/bin/vm_stat": VM_STAT, "/usr/sbin/sysctl -n machdep.cpu.brand_string": "Intel(R) Core(TM) i7\n", "/usr/sbin/sysctl -n iogpu.wired_limit_mb": "" });
  const intel = await hardware.inspectHardware({ platform: "darwin", arch: "x64", execFileImpl: impl, totalmem: () => 16 * 1024 ** 3, freemem: () => 0 });
  assert.equal(intel.backend, "cpu");
  assert.equal(hardware.gpuOf(intel), null);
  assert.equal(hardware.engineLabel(intel), "llama.cpp · CPU");
  const win = { backend: "vulkan", vulkanDevice: { index: 1, name: "RTX", freeMiB: 8000 }, gpuDevice: { index: 1, name: "RTX", freeMiB: 8000 }, availableRamMiB: 16000 };
  assert.equal(hardware.deviceFor(win), "Vulkan1");
  assert.equal(hardware.withGpuReserve(win, 1000).vulkanDevice.freeMiB, 7000);
  assert.equal(hardware.gpuOf({ backend: "vulkan", vulkanDevice: { index: 0, freeMiB: 4000 } }).index, 0, "older snapshots without gpuDevice still work");
});

test("workspace data, installed state and update kind on each platform", () => {
  const appData = "/Users/me/Library/Application Support";
  assert.equal(platform.dataDirectory({ platform: "darwin", packaged: true, installed: true, appDir: "/Applications/Agoragentic Desktop.app/Contents/MacOS", appData, username: "me" }),
    path.join(appData, "Agoragentic Desktop"), "never inside the signed app bundle");
  assert.equal(platform.dataDirectory({ platform: "win32", packaged: true, installed: true, appDir: "D:/Apps/Agoragentic Desktop", appData, username: "me" }),
    path.join("D:/Apps", "Agoragentic Desktop Data", "me"));
  assert.equal(platform.dataDirectory({ platform: "darwin", packaged: false, installed: false, appDir: "/src/desk", appData, username: "me" }), path.join("/src/desk", "workspace-data"));
  const exec = "/Applications/Agoragentic Desktop.app/Contents/MacOS/Agoragentic Desktop";
  assert.equal(platform.macBundle(exec), "/Applications/Agoragentic Desktop.app");
  assert.equal(platform.macBundle("C:/x/Agoragentic Desktop.exe"), null);
  assert.equal(platform.isInstalled({ platform: "darwin", packaged: true, execPath: exec, flagExists: false }), true);
  assert.equal(platform.isInstalled({ platform: "darwin", packaged: false, execPath: exec }), false);
  assert.equal(platform.isInstalled({ platform: "win32", packaged: true, execPath: "C:/x/a.exe", flagExists: false }), false);
  assert.equal(platform.updateInstallKind({ platform: "win32", installed: true }), "nsis");
  assert.equal(platform.updateInstallKind({ platform: "darwin", installed: true, bundleWritable: true }), "app-bundle");
  assert.equal(platform.updateInstallKind({ platform: "darwin", installed: true, bundleWritable: false }), "download");
  assert.equal(platform.releaseArtifact("1.2.3", "darwin", "arm64"), "Agoragentic-Desktop-1.2.3-macos-arm64.app.tar.gz");
  assert.equal(platform.releaseArtifact("1.2.3", "win32", "x64"), "Agoragentic-Desktop-1.2.3-Windows-Setup.exe");
});

test("macOS window, menu and PATH", () => {
  assert.deepEqual(platform.windowChrome("darwin"), { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 13 } });
  assert.deepEqual(platform.windowChrome("win32"), { autoHideMenuBar: true });
  const menu = platform.macMenuTemplate("Agoragentic Desktop", { show: () => {} });
  const roles = JSON.stringify(menu);
  for (const role of ["quit", "editMenu", "windowMenu", "hide", "togglefullscreen"]) assert.ok(roles.includes('"' + role + '"'), role);
  const p = platform.extendedPath("/usr/bin:/bin", "darwin", "/Users/me");
  assert.ok(p.startsWith("/usr/bin:/bin:"));
  for (const dir of ["/opt/homebrew/bin", "/usr/local/bin", "/Users/me/.local/bin"]) assert.ok(p.split(":").includes(dir), dir);
  assert.equal(platform.extendedPath("C:\\Windows", "win32", "C:\\Users\\me"), "C:\\Windows");
  assert.ok(platform.ghCandidates({ platform: "darwin", bundled: "/App/Resources/github-cli/gh" }).includes("/opt/homebrew/bin/gh"));
  assert.equal(platform.ghCandidates({ platform: "darwin", bundled: "/App/gh" })[0], "/App/gh");
  assert.ok(platform.tailscaleCandidates({ platform: "darwin" })[0].includes("Tailscale.app"));
  assert.deepEqual(platform.parseCodesign("Executable=/x\nAuthority=Developer ID Application: Me (ABCDE12345)\nTeamIdentifier=ABCDE12345\n"), { teamId: "ABCDE12345", authority: "Developer ID Application: Me (ABCDE12345)" });
  assert.equal(platform.parseCodesign("TeamIdentifier=not set").teamId, null);
});

// --- updates -------------------------------------------------------------------------------------------------
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const pub = publicKey.export({ type: "spki", format: "pem" });
const zip = Buffer.from("PK fake mac zip for 0.19.0");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
function macFeed() {
  const m = Buffer.from(JSON.stringify({ schema: "agoragentic.update.v1", version: "0.19.0", notes: "", packages: [
    { platform: "win32", arch: "x64", kind: "nsis", url: "https://feed.test/Setup.exe", size: 3, sha256: sha(Buffer.from("abc")) },
    { platform: "darwin", arch: "arm64", kind: "app-bundle", url: "https://feed.test/Agoragentic-Desktop-0.19.0-macos-arm64.app.tar.gz", size: zip.length, sha256: sha(zip) },
  ] }));
  const files = { "https://feed.test/manifest.json": m, "https://feed.test/manifest.json.sig": crypto.sign(null, m, privateKey).toString("base64"), "https://feed.test/Agoragentic-Desktop-0.19.0-macos-arm64.app.tar.gz": zip };
  return async (url) => (files[url] === undefined ? new Response("missing", { status: 404 }) : new Response(files[url]));
}
function macUpdater({ installKind = "app-bundle", installPackage }) {
  const calls = { quit: 0, spawned: 0 };
  const u = require("../src/updater.cjs").createUpdater({
    version: "0.18.1", platform: "darwin", arch: "arm64", installKind, getSettings: () => ({ feedUrl: "https://feed.test", auto: true }),
    publicKeyPem: pub, downloadDirectory: tmp("dl"), fetchImpl: macFeed(), spawnSetup: () => calls.spawned++, quit: async () => { calls.quit++; }, installPackage,
  });
  return { u, calls };
}

test("a Mac downloads its own zip, verifies it, and installs through the bundle swap", async () => {
  const installed = [];
  const { u, calls } = macUpdater({ installPackage: async (file) => { installed.push(fs.readFileSync(file)); } });
  assert.equal(u.status().canInstall, true);
  assert.equal((await u.check({ manual: true })).kind, "ready");
  await u.restartToUpdate();
  assert.deepEqual(installed, [zip]);
  assert.equal(calls.quit, 1);
  assert.equal(calls.spawned, 0, "the NSIS path is never used on macOS");
});

test("a Mac update that fails its signature check is deleted and Desktop keeps running", async () => {
  const { u, calls } = macUpdater({ installPackage: async () => { throw Error("signed by team XYZ, not ABC"); } });
  await u.check({ manual: true });
  await u.restartToUpdate();
  const s = u.status();
  assert.equal(s.kind, "failed");
  assert.match(s.error, /signed by team XYZ/);
  assert.equal(calls.quit, 0);
});

test("a Mac that can't write to its app folder only offers the download", async () => {
  const { u } = macUpdater({ installKind: "download" });
  assert.equal(u.status().canInstall, false);
  const s = await u.check({ manual: true });
  assert.equal(s.kind, "available");
  assert.equal(s.url, "https://feed.test/Agoragentic-Desktop-0.19.0-macos-arm64.app.tar.gz");
  const noInstaller = macUpdater({ installKind: "app-bundle" });
  assert.equal(noInstaller.u.status().canInstall, false, "app-bundle without an installer can't install");
});

test("the macOS installer unpacks beside the app, checks the team and Gatekeeper, and swaps by renaming (as Linger)", async () => {
  const { createMacInstaller, STAGED_PREFIX, OLD_PREFIX } = require("../src/mac-update.cjs");
  const apps = tmp("apps");
  const bundlePath = path.join(apps, "Agoragentic Desktop.app");
  const installed = (marker) => { fs.mkdirSync(bundlePath, { recursive: true }); fs.writeFileSync(path.join(bundlePath, "version"), marker); };
  installed("old");
  const calls = [];
  let team = "ABCDE12345", gatekeeper = true;
  const execFileImpl = (cmd, args, _o, cb) => {
    calls.push([path.basename(cmd), ...args]);
    if (cmd === "/usr/bin/tar") {
      const app = path.join(args[3], "Agoragentic Desktop.app");
      fs.mkdirSync(app, { recursive: true });
      fs.writeFileSync(path.join(app, "version"), "new");
      return cb(null, "", "");
    }
    if (cmd.endsWith("codesign") && args[0] === "-dv") return cb(null, "", "Authority=Developer ID Application: Me\nTeamIdentifier=" + team + "\n");
    if (cmd.endsWith("spctl") && !gatekeeper) return cb(Error("rejected"), "", "rejected");
    cb(null, "", "");
  };
  let n = 0;
  const installer = createMacInstaller({ bundlePath, teamId: "ABCDE12345", execFileImpl, now: () => ++n });
  assert.equal(await installer.install("/tmp/u.app.tar.gz"), bundlePath);
  assert.equal(fs.readFileSync(path.join(bundlePath, "version"), "utf8"), "new", "the new app is in place");
  assert.deepEqual(fs.readdirSync(apps), ["Agoragentic Desktop.app"], "no staged or previous copy is left");
  assert.deepEqual(calls.map((c) => c[0]), ["tar", "codesign", "codesign", "spctl"]);
  assert.deepEqual(calls[0].slice(1, 3), ["-xzf", "/tmp/u.app.tar.gz"]);
  assert.equal(path.dirname(calls[0][4]), apps, "unpacked beside the app, so the swap is a rename on one volume");
  // A wrong team or a Gatekeeper refusal leaves the installed app alone.
  installed("old");
  team = "OTHERTEAM1";
  await assert.rejects(() => installer.install("/tmp/u.app.tar.gz"), /signed by team OTHERTEAM1, not ABCDE12345/);
  team = "ABCDE12345"; gatekeeper = false;
  await assert.rejects(() => installer.install("/tmp/u.app.tar.gz"), /Gatekeeper/);
  assert.equal(fs.readFileSync(path.join(bundlePath, "version"), "utf8"), "old");
  assert.deepEqual(fs.readdirSync(apps), ["Agoragentic Desktop.app"]);
  // If the new app can't be moved in, the old one comes back.
  gatekeeper = true;
  let renames = 0;
  const flaky = { ...fs, renameSync: (a, b) => { if (++renames === 2) throw Error("EXDEV"); return fs.renameSync(a, b); } };
  await assert.rejects(() => createMacInstaller({ bundlePath, teamId: "ABCDE12345", execFileImpl, fsImpl: flaky, now: () => ++n }).install("/tmp/u.app.tar.gz"), /couldn't be moved into place/);
  assert.equal(fs.readFileSync(path.join(bundlePath, "version"), "utf8"), "old");
  // Leftovers from an interrupted update are removed at the next start.
  fs.mkdirSync(path.join(apps, STAGED_PREFIX + "9")); fs.mkdirSync(path.join(apps, OLD_PREFIX + "9"));
  assert.ok(installer.cleanup() >= 2);
  assert.deepEqual(fs.readdirSync(apps), ["Agoragentic Desktop.app"]);
  // Without a Team ID in package.json (like Windows without a publisher) only the signed manifest is checked.
  calls.length = 0;
  await createMacInstaller({ bundlePath, execFileImpl, now: () => ++n }).stage("/tmp/u.app.tar.gz");
  assert.deepEqual(calls.map((c) => c[0]), ["tar"]);
  assert.throws(() => createMacInstaller({ bundlePath: "C:/x/a.exe" }), /app bundle/);
});

test("closing the window, the menu bar icon and the shell PATH follow Linger on macOS", async () => {
  assert.equal(platform.closeHidesWindow({ platform: "darwin" }), true, "the app stays in the Dock");
  assert.equal(platform.closeHidesWindow({ platform: "win32", backgroundOnClose: false }), false);
  assert.equal(platform.closeHidesWindow({ platform: "win32", backgroundOnClose: true }), true);
  const { decodePng } = require("../scripts/make-icns.cjs");
  for (const [file, size] of [["trayTemplate.png", 16], ["trayTemplate@2x.png", 32]]) {
    const img = decodePng(fs.readFileSync(path.join(__dirname, "..", "ui", file)));
    assert.equal(img.width, size);
    let black = true, opaque = 0;
    for (let i = 0; i < size * size; i++) { if (img.rgba[i * 4] || img.rgba[i * 4 + 1] || img.rgba[i * 4 + 2]) black = false; if (img.rgba[i * 4 + 3] > 128) opaque++; }
    assert.ok(black, file + " is a template image: black, shape in alpha");
    assert.ok(opaque > size && opaque < size * size * 0.8, file + " has a shape with a hollow centre");
  }
  // The login shell is asked (interactive and plain login together) with a minimal Terminal environment.
  const seen = [];
  const execFileImpl = (sh, args, opts, cb) => {
    seen.push([sh, args[0], opts.env.PATH, opts.env.HOME]);
    cb(null, "Last login: today\n__AGORAGENTIC_ENV__PATH=/Users/me/.nvm/bin:/opt/homebrew/bin:/usr/bin\0HOME=/Users/me\0__AGORAGENTIC_ENV__", "");
  };
  const shellPath = await platform.loginShellPath({ platform: "darwin", env: { SHELL: "/bin/zsh", HOME: "/Users/me", SECRET: "x" }, execFileImpl });
  assert.equal(shellPath, "/Users/me/.nvm/bin:/opt/homebrew/bin:/usr/bin");
  assert.deepEqual(seen.map((s) => s[1]).sort(), ["-ilc", "-lc"]);
  assert.equal(seen[0][2], "/usr/bin:/bin:/usr/sbin:/sbin");
  assert.equal(await platform.loginShellPath({ platform: "darwin", env: { SHELL: "/bin/zsh" }, execFileImpl: (s, a, o, cb) => cb(Error("timeout"), "") }), "");
  assert.equal(await platform.loginShellPath({ platform: "win32", env: { SHELL: "/bin/zsh" }, execFileImpl }), "");
  const merged = platform.extendedPath("/usr/bin:/bin", "darwin", "/Users/me", shellPath).split(":");
  assert.equal(merged[0], "/Users/me/.nvm/bin", "the shell's order wins");
  for (const dir of ["/Users/me/.volta/bin", "/Users/me/.claude/local", "/usr/local/bin"]) assert.ok(merged.includes(dir), dir);
  assert.equal(new Set(merged).size, merged.length, "no duplicates");
});

test("one signed update list carries the Windows installer and both Mac archives", () => {
  const { parseArgs, describePackage, buildManifest } = require("../scripts/sign-update.cjs");
  const args = parseArgs(["--package", "win32,x64,nsis,a.exe,https://f/a.exe", "--package", "darwin,arm64,app-bundle,b.zip,https://f/b.zip", "--package", "darwin,arm64,dmg,c.dmg,https://f/c.dmg", "--key", "k"]);
  assert.equal(args.package.length, 3);
  const read = () => Buffer.from("bytes");
  const pkgs = args.package.map((p) => describePackage(p, read));
  assert.deepEqual(pkgs[1], { platform: "darwin", arch: "arm64", kind: "app-bundle", url: "https://f/b.zip", size: 5, sha256: sha(Buffer.from("bytes")) });
  assert.equal(describePackage(args.package[2], read).kind, "dmg");
  assert.throws(() => describePackage("darwin,arm64,nsis,b.zip,https://f/b.zip", read), /kind app-bundle/);
  assert.throws(() => describePackage("darwin,arm64,app-bundle,b.zip,http://f/b.zip", read), /https/);
  assert.equal(describePackage("darwin,x64,app-bundle,dir,with,commas/b.zip,https://f/b.zip", (f) => Buffer.from(f)).size, "dir,with,commas/b.zip".length);
  const m = buildManifest({ version: "0.19.0", packages: pkgs, released: "x" });
  assert.equal(m.schema, "agoragentic.update.v1");
  assert.throws(() => buildManifest({ version: "1", packages: [pkgs[0], pkgs[0]] }), /Two packages/);
  // What the updater picks on each computer.
  const { packageFor } = require("../src/updater.cjs");
  assert.equal(packageFor(m, "darwin", "arm64").kind, "app-bundle");
  assert.equal(packageFor(m, "darwin", "x64"), null);
});

// --- other modules -------------------------------------------------------------------------------------------
test("dictation on macOS points to the local speech model; nothing runs PowerShell", () => {
  const dir = tmp("voice");
  const runtime = tmp("voice-rt");
  fs.mkdirSync(path.join(runtime, "voice"));
  fs.writeFileSync(path.join(runtime, "voice", "recognize.ps1"), "fixture");
  const spawn = () => { throw Error("must not spawn"); };
  const voice = require("../src/voice-dictation.cjs").createVoiceDictation({ resources: runtime, dataDirectory: dir, spawn, platform: "darwin" });
  const s = voice.status();
  assert.equal(s.available, false);
  assert.match(s.message, /speech model.*this Mac/);
  const win = require("../src/voice-dictation.cjs").createVoiceDictation({ resources: runtime, dataDirectory: dir, spawn, platform: "win32" });
  assert.equal(win.status().backend, "windows-speech");
});

test("the project shell lists and summarizes a folder on macOS without PowerShell", async () => {
  const dir = tmp("shell");
  fs.writeFileSync(path.join(dir, "a.js"), "12345");
  fs.writeFileSync(path.join(dir, "b.js"), "1");
  fs.writeFileSync(path.join(dir, "c.md"), "1");
  fs.mkdirSync(path.join(dir, "lib"));
  const real = fs.realpathSync.native(dir);
  let state = { workspace: { projects: [{ id: "p", name: "Proj", path: real }] } };
  const run = () => { throw Error("must not run a shell"); };
  const shell = require("../src/project-shell.cjs").createProjectShell({ getState: () => state, updateState: (f) => f(state), run, platform: "darwin" });
  if (process.platform === "win32") {
    // A real folder here has a drive letter, which the macOS path rule refuses; the listing runs on a Mac.
    assert.throws(() => shell.configure("p", true), /local project drive/);
    return;
  }
  shell.configure("p", true);
  const list = await shell.inspect({ projectId: "p", operation: "list" });
  assert.deepEqual(list.items.map((x) => x.Name).sort(), ["a.js", "b.js", "c.md", "lib"]);
  assert.equal(list.items.find((x) => x.Name === "a.js").Length, 5);
  assert.equal(list.items.find((x) => x.Name === "lib").PSIsContainer, true);
  const summary = await shell.inspect({ projectId: "p", operation: "summary" });
  assert.deepEqual(summary.items[0], { Name: ".js", Count: 2 });
});

test("the runtimes page lists the macOS engine and Prime runner without .exe names", async () => {
  const root = tmp("rt");
  const rpc = require("../src/desktop-runtimes.cjs").createDesktopRuntimes({ resources: root, nativeResources: root, appVersion: "1", getState: () => ({ settings: {} }), probe: async () => { throw Object.assign(Error("x"), { code: "ENOENT" }); }, platform: "darwin", arch: "arm64" });
  const inv = await rpc("inventory");
  const ids = Object.fromEntries(inv.builtins.map((b) => [b.id, b.path]));
  assert.equal(ids["starter-cpu"], path.join(root, "llama-server"));
  assert.equal(ids["starter-metal"], path.join(root, "llama-server"));
  assert.equal(ids["starter-vulkan"], undefined);
  assert.equal(ids["prime-agent"], path.join(root, "prime-agent", "agoragentic-pa-runner"));
  const win = await require("../src/desktop-runtimes.cjs").createDesktopRuntimes({ resources: root, nativeResources: root, appVersion: "1", getState: () => ({ settings: {} }), probe: async () => ({ stdout: "" }), platform: "win32", arch: "x64" })("inventory");
  assert.ok(win.builtins.some((b) => b.id === "starter-vulkan" && b.path.endsWith(path.join("vulkan", "llama-server.exe"))));
});

test("interface wording and shortcuts read as macOS on a Mac", async () => {
  const { macWording, modKey, MOD } = await import("../ui/os.js");
  assert.equal(MOD, "Ctrl", "Windows when no preload says otherwise");
  assert.equal(modKey({ ctrlKey: true, metaKey: false }), true);
  assert.equal(macWording("Search workspace Ctrl K"), "Search workspace ⌘K");
  assert.equal(macWording("Pocket notes (Ctrl Shift N)"), "Pocket notes (⌘⇧N)");
  assert.equal(macWording("Ctrl"), "⌘");
  assert.equal(macWording("Keep this PC awake while agents work"), "Keep this Mac awake while agents work");
  assert.equal(macWording("Microphone access is off. Check Windows microphone privacy settings."), "Microphone access is off. Allow it in System Settings → Privacy & Security → Microphone.");
  assert.equal(macWording("The key is encrypted with Windows on this PC and never shown again."), "The key is encrypted in your macOS Keychain on this Mac and never shown again.");
  assert.equal(macWording("Saved, encrypted for this Windows account."), "Saved, encrypted for this Mac user account.");
  assert.equal(macWording("Open Desktop at Windows sign-in to resume checks"), "Open Desktop when you log in to resume checks");
  assert.equal(macWording("Nothing platform specific"), null);
  assert.equal(macWording("PCB layout"), null, "only whole words");
});

test("every Windows-specific phrase the interface shows has a macOS wording", () => {
  const ui = path.join(__dirname, "..", "ui");
  const phrases = new Set();
  for (const f of fs.readdirSync(ui).filter((n) => n.endsWith(".js") && !n.startsWith("locale-") && n !== "os.js" && n !== "openset.js")) {
    const text = fs.readFileSync(path.join(ui, f), "utf8");
    for (const m of text.matchAll(/"([^"\n]*\b(?:Windows|this PC|Ctrl)\b[^"\n]*)"/g)) phrases.add(m[1]);
  }
  return import("../ui/os.js").then(({ macWording }) => {
    const left = [...phrases].filter((p) => { const out = macWording(p); return out === null || /\bWindows\b|\bthis PC\b|\bCtrl\b/.test(out); });
    assert.deepEqual(left, [], "Windows wording left on macOS");
  });
});

test("the macOS icon has every size macOS asks for", () => {
  const { makeIcns, readIcns } = require("../scripts/make-icns.cjs");
  const built = path.join(__dirname, "..", "build", "agoragentic.icns");
  const entries = readIcns(fs.readFileSync(built));
  assert.deepEqual(entries.map((e) => e.type), ["icp4", "icp5", "icp6", "ic07", "ic08", "ic09", "ic10", "ic11", "ic12", "ic13", "ic14"]);
  for (const e of entries) assert.equal(e.width, e.height);
  assert.equal(entries.find((e) => e.type === "ic10").width, 1024);
  assert.ok(makeIcns(fs.readFileSync(path.join(__dirname, "..", "build", "agoragentic.ico"))).equals(fs.readFileSync(built)), "build/agoragentic.icns matches the .ico");
});

test("the electron-builder mac configuration validates and points at real files", async () => {
  const root = path.join(__dirname, "..");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const { validateConfiguration } = require("app-builder-lib/out/util/config/config.js");
  await validateConfiguration(pkg.build, { isEnabled: false, add() {} });
  const mac = pkg.build.mac;
  assert.deepEqual(mac.target.map((t) => [t.target, t.arch]), [["dmg", ["arm64"]], ["tar.gz", ["arm64"]]]);
  assert.equal(mac.hardenedRuntime, true);
  for (const f of [mac.icon, mac.entitlements, mac.entitlementsInherit]) assert.ok(fs.existsSync(path.join(root, f)), f);
  const ent = fs.readFileSync(path.join(root, mac.entitlements), "utf8");
  for (const key of ["cs.allow-jit", "device.audio-input", "network.client", "network.server"]) assert.ok(ent.includes("com.apple.security." + key), key);
  assert.ok(!ent.includes("disable-library-validation"), "library validation stays on, as Linger");
  for (const k of ["NSMicrophoneUsageDescription", "NSDocumentsFolderUsageDescription", "NSDesktopFolderUsageDescription", "NSDownloadsFolderUsageDescription"]) assert.ok(mac.extendInfo[k], k);
  // The zip electron-builder writes is the name the updater and sign-release look for.
  for (const arch of ["arm64", "x64"])
    assert.equal(mac.artifactName.replace("${version}", "1.0.0").replace("${arch}", arch).replace("${ext}", "tar.gz"), platform.releaseArtifact("1.0.0", "darwin", arch));
  // Windows-only runtimes stay in the Windows build; the Mac build carries gh without .exe.
  assert.ok(!JSON.stringify(pkg.build.extraResources).includes("gh.exe"));
  assert.ok(JSON.stringify(pkg.build.win.extraResources).includes("recognize.ps1"));
  assert.deepEqual(mac.extraResources[0].filter, ["gh", "LICENSE"]);
  for (const a of ["arm64", "x64"]) assert.ok(pkg.build.asarUnpack.includes("node_modules/sherpa-onnx-darwin-" + a + "/**"));
});

test("archive checks know the macOS bundle layout", () => {
  const { runtimeFiles } = require("../scripts/verify-package.cjs");
  const mac = runtimeFiles(true).map((r) => r.join("/"));
  assert.ok(mac.includes("prime/agoragentic-game-load"));
  assert.ok(mac.includes("github-cli/gh") && mac.includes("starter/llama-server") && mac.includes("prime-agent/agoragentic-pa-runner"));
  assert.ok(!mac.some((r) => r.endsWith(".exe") || r.endsWith(".ps1")));
  assert.ok(runtimeFiles(false).map((r) => r.join("/")).includes("voice/recognize.ps1"));
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts", "package-mac.sh"), "utf8");
  for (const v of ["CSC_LINK", "CSC_NAME", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"]) assert.ok(script.includes(v), v);
  assert.ok(script.includes("aarch64-apple-darwin") && script.includes("x86_64-apple-darwin"));
  assert.ok(!/security (add|import|create)-/.test(script), "the script never creates or imports credentials");
});

test("signed unpacked Mach-O modules compare against unsigned staged code", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts", "verify-package.cjs"), "utf8");
  assert.match(script, /entry\.unpacked&&isMachO\(bytes\)/);
  assert.match(script, /codesign.*--verify.*--strict/);
  assert.match(script, /otool.*-m.*-l/);
  assert.match(script, /__LINKEDIT/);
  assert.match(script, /Staged native input differs from ASAR integrity/);
  assert.match(script, /Signed macOS native module differs from executable source/);
});

test("mac packaging signs the speech addon before ASAR and excludes only its known children", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts", "package-mac.sh"), "utf8");
  const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  assert.match(script, /codesign --force --sign \"\$SHERPA_SIGN_IDENTITY\"/);
  assert.ok(packageJson.build.mac.signIgnore.some(pattern => pattern.includes("sherpa-onnx-darwin-arm64")));
  assert.ok(packageJson.build.mac.signIgnore.every(pattern => pattern.includes("sherpa-onnx-darwin")));
});

test("stable Mac child signing uses electron-builder's temporary keychain", () => {
  const hook = fs.readFileSync(path.join(__dirname, "..", "build", "mac-before-pack.cjs"), "utf8");
  assert.match(hook, /codeSigningInfo\.value/);
  assert.match(hook, /findIdentity\(\"Developer ID Application\"/);
  assert.match(hook, /--keychain/);
  assert.match(hook, /--timestamp/);
  assert.match(hook, /packager\.projectDir/);
  assert.match(hook, /Arch\.arm64/);
  assert.match(hook, /no Developer ID Application identity/);
});

test("font licenses moved out of ASAR are still exact and allowlisted", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts", "verify-package.cjs"), "utf8");
  assert.match(script, /MOVED_FONT_LICENSES/);
  assert.match(script, /licenses","fonts/);
  assert.match(script, /Font license differs from source/);
});

test("macOS packaging runs a real mounted-DMG renderer smoke", () => {
  const root = path.join(__dirname, "..");
  const script = fs.readFileSync(path.join(root, "scripts", "smoke-mac.sh"), "utf8");
  assert.match(script, /hdiutil attach/, "mounts the produced DMG");
  assert.match(script, /hdiutil detach/, "detaches the DMG on cleanup");
  assert.match(script, /smoke-personal-agent\.cjs/, "uses the observed renderer contract");
  assert.match(script, /arm64|Apple Silicon/, "rejects a non-arm64 artifact");
  const packager = fs.readFileSync(path.join(root, "scripts", "package-mac.sh"), "utf8");
  assert.match(packager, /smoke-mac\.sh/);
  assert.match(packager, /SKIP_SMOKE.*SKIP_DMG_SMOKE/, "headless CI can skip the mounted GUI smoke");
  assert.match(packager, /smoke-mac\.sh.*\$DMG.*\$ARCH/, "the mounted smoke checks the artifact architecture");
  assert.match(packager, /notarytool submit.*--wait/, "notarized builds submit the DMG itself");
  assert.match(packager, /stapler staple.*\$1/, "notarized DMGs are stapled before validation");
  assert.match(packager, /stapler validate \"\$DMG\"/, "the stapled DMG ticket is validated");
  assert.doesNotMatch(packager, /\|\s*sort -V/, "BSD macOS sort does not implement GNU version sorting");
  assert.doesNotMatch(packager, /find[^\n]*-maxdepth/, "BSD macOS find does not implement GNU maxdepth");
  assert.match(script, /EXPECTED_ARCH/, "DMG smoke accepts the requested architecture");
  assert.match(script, /x86_64\|Intel/, "Intel artifacts are checked as Intel");
  assert.match(script, /codesign --verify --deep --strict/, "mounted app signature is checked");
  assert.match(packager, /DIR_SIGN_ARGS=\(.*identity=-/, "the unpacked app is signed before prepackaged targets");
  assert.doesNotMatch(packager, /--config\.mac\.identity=null/, "the final Mac directory must not be left unsigned");
  assert.doesNotMatch(packager, /cp .*agoragentic\.icns .*icon\.icns/, "signed icon bundles are not mutated after signing");
});

// --- newest macOS (26 Tahoe, 27 Golden Gate) ---------------------------------------------------------------------
test("the app ships an Icon Composer icon for macOS 26+ and keeps the .icns for older macOS and the dmg", () => {
  const root = path.join(__dirname, "..");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.build.mac.icon, "build/agoragentic.icon");
  assert.equal(pkg.build.dmg.icon, "build/agoragentic.icns");
  const { ICON_JSON, iconComposerArt, decodePng } = require("../scripts/make-icns.cjs");
  const dir = path.join(root, "build", "agoragentic.icon");
  const json = JSON.parse(fs.readFileSync(path.join(dir, "icon.json"), "utf8"));
  assert.deepEqual(json, ICON_JSON);
  assert.deepEqual(json["supported-platforms"], { squares: ["macOS"] });
  const layer = json.groups[0].layers[0]["image-name"];
  const art = fs.readFileSync(path.join(dir, "Assets", layer));
  assert.ok(art.equals(iconComposerArt(1024)), "Assets/" + layer + " matches the generator");
  const img = decodePng(art);
  assert.equal(img.width, 1024);
  for (let i = 3; i < img.rgba.length; i += 4) if (img.rgba[i] !== 255) assert.fail("the layer is full bleed and opaque; macOS applies the squircle mask");
  const at = (x, y) => Array.from(img.rgba.subarray((y * 1024 + x) * 4, (y * 1024 + x) * 4 + 3));
  assert.deepEqual(at(10, 10), [231, 96, 58], "orange body");
  assert.deepEqual(at(512, 512), [12, 18, 34], "navy centre");
  assert.deepEqual(at(200, 512), [231, 96, 58], "the navy square is half the width");
});

test("the newest macOS: Electron 45's minimum, login item approval, local network and the build checks", () => {
  const root = path.join(__dirname, "..");
  const mac = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).build.mac;
  const [major] = mac.minimumSystemVersion.split(".").map(Number);
  assert.ok(major >= 13, "Electron 45 needs macOS 13 or later");
  assert.ok(mac.extendInfo.NSLocalNetworkUsageDescription, "macOS 15+ asks before reaching the local network");
  assert.match(platform.loginItemMessage("requires-approval"), /System Settings → General → Login Items/);
  assert.match(platform.loginItemMessage("not-found"), /Applications/);
  assert.equal(platform.loginItemMessage("enabled"), null);
  assert.equal(platform.loginItemMessage("not-registered"), null);
  const script = fs.readFileSync(path.join(root, "scripts", "package-mac.sh"), "utf8");
  assert.match(script, /xcrun -f actool/, "finds Xcode 26's actool for the .icon");
  assert.match(script, /--config\.mac\.icon=build\/agoragentic\.icns/, "falls back to the .icns without Xcode 26");
  assert.match(script, /minimumSystemVersion=v/, "raises the staged minimum before signing");
  assert.doesNotMatch(script, /Set :LSMinimumSystemVersion/, "does not mutate the signed plist after packaging");
  const doc = fs.readFileSync(path.join(root, "docs", "MAC.md"), "utf8");
  assert.ok(doc.includes("Open Anyway") && !/or after right-click → Open/.test(doc), "macOS 15+ Gatekeeper wording");
});
