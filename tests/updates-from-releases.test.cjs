"use strict";
// Updates from published builds, as Linger: a GitHub Releases feed, the account menu prompt, the visible Windows
// update window that never asks to quit, and the workflow / script that publish a release.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const updater = require("../src/updater.cjs");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

test("a GitHub Releases feed reads the latest release and each version's own files", () => {
  const feed = "https://github.com/acme/desktop/releases";
  assert.deepEqual(updater.feedUrls(feed + "/"), {
    manifest: feed + "/latest/download/manifest.json",
    signature: feed + "/latest/download/manifest.json.sig",
  });
  assert.equal(updater.packageUrl(feed, "0.19.0", "Agoragentic-Desktop-0.19.0-Windows-Setup.exe"), feed + "/download/desktop-v0.19.0/Agoragentic-Desktop-0.19.0-Windows-Setup.exe");
  assert.equal(updater.releasePageUrl(feed, "0.19.0"), feed + "/tag/desktop-v0.19.0");
  // Any other https folder holds the files directly.
  assert.deepEqual(updater.feedUrls("https://dl.example.com/desk/"), { manifest: "https://dl.example.com/desk/manifest.json", signature: "https://dl.example.com/desk/manifest.json.sig" });
  assert.equal(updater.packageUrl("https://dl.example.com/desk", "1.0.0", "a.exe"), "https://dl.example.com/desk/a.exe");
  assert.equal(updater.releasePageUrl("https://dl.example.com/desk", "1.0.0"), null);
  // The build's feed: updateFeed, else the releases of releaseRepo.
  assert.equal(updater.feedFromConfig({ releaseRepo: "acme/desktop" }), feed);
  assert.equal(updater.feedFromConfig({ releaseRepo: "acme/desktop", updateFeed: "https://x.test/f/" }), "https://x.test/f");
  assert.equal(updater.feedFromConfig({ releaseRepo: "not a repo" }), "");
  assert.equal(updater.feedFromConfig({}), "");
});

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const pub = publicKey.export({ type: "spki", format: "pem" });
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
function release(version, setup) {
  const feed = "https://github.com/acme/desktop/releases";
  const m = Buffer.from(JSON.stringify({ schema: "agoragentic.update.v1", version, notes: "", packages: [
    { platform: "win32", arch: "x64", kind: "nsis", url: updater.packageUrl(feed, version, "Setup.exe"), size: setup.length, sha256: sha(setup) },
  ] }));
  return {
    [feed + "/latest/download/manifest.json"]: m,
    [feed + "/latest/download/manifest.json.sig"]: crypto.sign(null, m, privateKey).toString("base64"),
    [updater.packageUrl(feed, version, "Setup.exe")]: setup,
  };
}
function harness(files, { kind = "nsis" } = {}) {
  const calls = { spawned: [], quit: 0, notes: [] };
  const u = updater.createUpdater({
    version: "0.18.1", platform: "win32", arch: "x64", installKind: kind,
    getSettings: () => ({ feedUrl: "https://github.com/acme/desktop/releases", auto: true }),
    publicKeyPem: pub, downloadDirectory: fs.mkdtempSync(path.join(os.tmpdir(), "agora-rel-")),
    fetchImpl: async (url) => (files.current[url] === undefined ? new Response("missing", { status: 404 }) : new Response(files.current[url])),
    spawnSetup: (file, args) => calls.spawned.push([path.basename(file), args]), quit: async () => { calls.quit++; },
    notify: (n) => calls.notes.push(n.title), updatingCardMs: 0,
  });
  return { u, calls };
}

test("an installed copy picks up a pushed release, stays ready, and installs with a visible setup window", async () => {
  const files = { current: release("0.19.0", Buffer.from("MZ setup 0.19.0")) };
  const { u, calls } = harness(files);
  assert.equal((await u.check()).kind, "ready");
  assert.deepEqual(calls.notes, ["Agoragentic Desktop 0.19.0 is ready"]);
  // Later hourly checks keep the ready state (and the Restart to Update button) instead of flashing "checking".
  assert.equal((await u.check()).kind, "ready");
  files.current = {}; // the feed is briefly unreachable
  assert.equal((await u.check({ manual: true })).kind, "ready", "a failed check keeps the downloaded update");
  // A newer push replaces it.
  files.current = release("0.19.1", Buffer.from("MZ setup 0.19.1"));
  const next = await u.check({ manual: true });
  assert.equal(next.kind, "ready");
  assert.equal(next.version, "0.19.1");
  await u.restartToUpdate();
  assert.deepEqual(calls.spawned, [["Setup.exe", updater.SETUP_ARGS]]);
  assert.deepEqual(updater.SETUP_ARGS, ["/S", "--updated", "--force-run"]);
  assert.equal(calls.quit, 1);
});

test("a copy that can't install itself links to the release page", async () => {
  const { u } = harness({ current: release("0.19.0", Buffer.from("MZ")) }, { kind: "download" });
  const s = await u.check({ manual: true });
  assert.equal(s.kind, "available");
  assert.equal(s.url, "https://github.com/acme/desktop/releases/tag/desktop-v0.19.0");
});

test("the Windows update window: no questions, a progress page that names the version, never a Retry prompt", () => {
  const nsh = read("build/installer.nsh");
  assert.match(nsh, /!macro customWelcomePage[\s\S]*AGA_SkipIfUpdated[\s\S]*!macroend/, "the welcome page is skipped on update");
  assert.match(nsh, /MUI_HEADER_TEXT "Updating Agoragentic Desktop" "Updating Agoragentic Desktop to \$\{VERSION\}…"/);
  assert.match(nsh, /!macro customFinishPage[\s\S]*AGA_FinishPre[\s\S]*Call AGA_StartApp[\s\S]*Abort/, "an update relaunches instead of showing Finish");
  assert.match(nsh, /\$\{if\} \$\{isUpdated\}\s+SetAutoClose true/);
  assert.match(nsh, /!macro customInstall[\s\S]*\$\{isUpdated\}[\s\S]*Exec '[^\n]*\$\{APP_EXECUTABLE_FILENAME\}[^\n]*--updated'/, "silent updates relaunch from customInstall");
  const check = /!macro customCheckAppRunning([\s\S]*?)!macroend/.exec(nsh)?.[1] || "";
  assert.ok(check, "customCheckAppRunning replaces electron-builder's check");
  assert.ok(!/MessageBox/.test(check), "never asks to quit and retry");
  assert.doesNotMatch(check, /!insertmacro IS_POWERSHELL_AVAILABLE|Set-ExecutionPolicy/, "actual CIM capability is checked without rejecting or changing execution policy");
  assert.match(check, /\$R1 < 40/, "waits up to 20 seconds (40 × 500 ms)");
  assert.match(check, /SetEnvironmentVariable\(t, t\).*AGA_TARGET_EXE/s, "passes the target executable without shell-quoting its path");
  assert.match(check, /GetFullPath\(\$\$env:AGA_TARGET_EXE\)/, "checks the exact target executable path");
  assert.match(check, /StartsWith\(\$\$R3, \[StringComparison\]::OrdinalIgnoreCase\)/, "only stops descendants below the target install");
  assert.match(check, /Unable to verify the target installation process safely; stopping/,
    "fails closed when path inspection is unavailable");
  assert.match(check, /Unable to stop the target installation process safely; stopping/,
    "fails closed when process termination cannot be verified");
  assert.match(check, /Get-CimInstance -ClassName Win32_Process -ErrorAction Stop/, "fails closed on process-query errors");
  assert.match(nsh, /FileClose \$0[\s\S]*?Exec '\"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}\" --updated'/,
    "writes the installed marker before relaunching an updated copy");
  assert.match(nsh, /Exec '\"\$INSTDIR[^\n]+--updated'[\s\S]*?!insertmacro quitSuccess/, "an update exits after its single launch before the finish and builder launch paths");
  assert.doesNotMatch(check, /taskkill \/F \/T \/IM/, "never globally kills same-named installs");
  // Functions sit inside page macros: at the top of the include NSIS doesn't have its plugins yet (it failed to build).
  const top = nsh.split(/!macro /)[0];
  assert.ok(!/^\s*Function /m.test(top), "no Function at the top level of installer.nsh");
});

test("the account menu reads like Linger's: version, ready to install, Restart to Update, red dot", () => {
  const app = read("ui/app.js");
  for (const s of ['"Version " + (s?.about?.version', '" is ready to install"', '"Restart to Update"', '"Download update"', 'classList.toggle("has-update"', 'api.onUpdates', 'api.settings("openUpdatePage")'])
    assert.ok(app.includes(s), s);
  const css = read("ui/updates.css");
  assert.match(css, /#workspace-tools\.has-update > summary::after/);
  assert.match(css, /\.updating-card/);
  assert.match(read("ui/index.html"), /href="updates\.css"/);
  assert.match(read("ui/control-icon.js"), /refresh:/);
  assert.match(read("src/preload.cjs"), /api\.onUpdates/);
  const main = read("src/main.cjs");
  assert.match(main, /webContents\.send\("desk:updates"/);
  assert.match(main, /action === "openUpdatePage"/);
  assert.match(main, /note\.on\("click", \(\) => \{ show\(\); void updater\?\.restartToUpdate\(\)/, "clicking 'ready' restarts to update");
  assert.match(main, /setTimeout\(\(\) => void updater\.check\(\), 60000\)/, "first check after a minute");
  assert.match(main, /setInterval\(\(\) => void updater\.check\(\), 60 \* 60 \* 1000\)/, "then hourly");
});

test("publishing: a tag push builds and releases; the script dry-runs unless told to publish", () => {
  const { releaseCommand } = require("../scripts/publish-release.cjs");
  const files = ["manifest.json", "manifest.json.sig", "Setup.exe"];
  assert.deepEqual(releaseCommand({ repo: "acme/desktop", version: "0.19.0", files, notes: "New" }),
    ["release", "create", "desktop-v0.19.0", "--verify-tag", ...files, "--repo", "acme/desktop", "--title", "Agoragentic Desktop 0.19.0", "--notes", "New", "--latest"]);
  assert.ok(releaseCommand({ repo: "a/b", version: "0.19.0-rc.1", files }).includes("--prerelease"));
  assert.ok(releaseCommand({ repo: "a/b", version: "0.19.0", files, draft: true }).includes("--draft"));
  const script = read("scripts/publish-release.cjs");
  assert.match(script, /if \(!argv\.includes\("--publish"\)\)/, "a dry run without --publish");
  assert.match(script, /is already published\. Raise the version/, "a published release is never changed");
  assert.ok(!script.includes("--clobber"));
  assert.match(script, /"auth", "status", "--hostname", "github\.com"[\s\S]*gh auth login/);
  // Nothing goes out signed for another version, feed or tag.
  const { checkRelease } = require("../scripts/publish-release.cjs");
  const url = "https://github.com/acme/desktop/releases/download/desktop-v0.19.0/Setup.exe";
  const good = { repo: "acme/desktop", version: "0.19.0", manifest: { version: "0.19.0", packages: [{ url }] }, files: ["/r/manifest.json", "/r/Setup.exe"] };
  assert.equal(checkRelease(good), null);
  assert.match(checkRelease({ ...good, manifest: { ...good.manifest, version: "0.18.9" } }), /Sign this version again/);
  assert.match(checkRelease({ ...good, manifest: { version: "0.19.0", packages: [{ url: url.replace("v0.19.0", "v0.18.0") }] } }), /not at this release/);
  assert.match(checkRelease({ ...good, files: ["/r/manifest.json"] }), /isn't in release\/update-0\.19\.0/);
  assert.match(checkRelease({ ...good, updateFeed: "https://dl.example.com/desk" }), /disagree/);
  assert.equal(checkRelease({ ...good, updateFeed: "https://github.com/acme/desktop/releases/" }), null);
  assert.match(checkRelease({ ...good, manifest: { version: "0.19.0", packages: [] } }), /no packages/);
  const workflow = ".github/workflows/desktop-release.yml";
  const wf = fs.existsSync(path.join(root, workflow)) ? read(workflow) : read("../../" + workflow);
  assert.match(wf, /tags: \["desktop-v\*"\]/);
  for (const job of ["prepare:", "windows:", "macos:", "release:"]) assert.ok(wf.includes("  " + job), job);
  assert.match(wf, /scripts\/package-win\.ps1/);
  assert.match(wf, /bash scripts\/package-mac\.sh arm64/);
  assert.match(wf, /secrets\.DESKTOP_UPDATE_KEY_PEM/);
  assert.match(wf, /publish-site-release\.cjs --key "\$key"[^\n]*--publish/);
  assert.match(wf, /desktop-v\$version/, "the tag must match package.json");
  assert.ok(!/\t/.test(wf));
  const pkg = JSON.parse(read("package.json"));
  assert.ok("releaseRepo" in pkg.agoragentic);
  assert.match(read("scripts/sign-release.cjs"), /packageUrl\(packageFeed, pkg\.version, t\.name\)/);
});

test("public publishing requires the signed Windows, Mac archive, and first-install DMG set", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-publish-"));
  const feed = "https://github.com/acme/desktop/releases";
  const names = [
    "Agoragentic-Desktop-0.19.0-Windows-Setup.exe",
    "Agoragentic-Desktop-0.19.0-macos-arm64.app.tar.gz",
    "Agoragentic-Desktop-0.19.0-macos-arm64.dmg",
  ];
  const packages = names.map((name, i) => {
    const bytes = Buffer.from("fixture-" + i);
    const file = path.join(dir, name); fs.writeFileSync(file, bytes);
    return { platform: i ? "darwin" : "win32", arch: "" + (i ? "arm64" : "x64"), kind: i === 0 ? "nsis" : i === 1 ? "app-bundle" : "dmg", url: feed + "/download/desktop-v0.19.0/" + name, size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
  });
  const manifest = { schema: "agoragentic.update.v1", version: "0.19.0", packages };
  const body = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  const signature = crypto.sign(null, body, privateKey).toString("base64");
  const files = [path.join(dir, "manifest.json"), path.join(dir, "manifest.json.sig"), ...names.map((n) => path.join(dir, n))];
  assert.equal(require("../scripts/publish-release.cjs").checkRelease({ repo: "acme/desktop", version: "0.19.0", manifest, signature, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }), files, strict: true }), null);
  assert.match(require("../scripts/publish-release.cjs").checkRelease({ repo: "acme/desktop", version: "0.19.0", manifest, signature, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }), files: files.slice(0, -1), strict: true }), /isn't in/);
  const tampered = path.join(dir, names[2]); fs.writeFileSync(tampered, "tampered");
  assert.match(require("../scripts/publish-release.cjs").checkRelease({ repo: "acme/desktop", version: "0.19.0", manifest, signature, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }), files, strict: true }), /does not match/);
  fs.writeFileSync(tampered, Buffer.from("fixture-2"));
  const extra = path.join(dir, "old-installer.exe"); fs.writeFileSync(extra, "stale"); files.push(extra);
  assert.match(require("../scripts/publish-release.cjs").checkRelease({ repo: "acme/desktop", version: "0.19.0", manifest, signature, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }), files, strict: true }), /unlisted/);
});

test("release checks verify exact manifest bytes and every optional package", () => {
  const { checkRelease, compareVersions } = require("../scripts/publish-release.cjs");
  const { publicKey: exactPublic, privateKey: exactPrivate } = crypto.generateKeyPairSync("ed25519");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-publish-exact-"));
  const feed = "https://github.com/acme/desktop/releases";
  const intel = Buffer.from("intel-package");
  const intelName = "Agoragentic-Desktop-0.19.0-macos-x64.app.tar.gz";
  const intelFile = path.join(dir, intelName); fs.writeFileSync(intelFile, intel);
  const required = [
    ["win32", "x64", "nsis", "Agoragentic-Desktop-0.19.0-Windows-Setup.exe"],
    ["darwin", "arm64", "app-bundle", "Agoragentic-Desktop-0.19.0-macos-arm64.app.tar.gz"],
    ["darwin", "arm64", "dmg", "Agoragentic-Desktop-0.19.0-macos-arm64.dmg"],
  ].map(([platform, arch, kind, name], i) => { const bytes = Buffer.from("required-" + i); const file = path.join(dir, name); fs.writeFileSync(file, bytes); return { platform, arch, kind, url: feed + "/download/desktop-v0.19.0/" + name, size: bytes.length, sha256: sha(bytes), file }; });
  const manifest = { version: "0.19.0", packages: [...required.map(({ file, ...p }) => p), { platform: "darwin", arch: "x64", kind: "app-bundle", url: feed + "/download/desktop-v0.19.0/" + intelName, size: intel.length, sha256: sha(intel) }] };
  // Deliberately sign compact bytes whose formatting differs from the
  // canonical JSON.stringify(..., null, 2) fallback.
  const manifestBytes = Buffer.from('{"version":"0.19.0","packages":[{"platform":"darwin","arch":"x64","kind":"app-bundle","url":"' + manifest.packages[0].url + '","size":13,"sha256":"' + sha(intel) + '"}]}');
  const signature = crypto.sign(null, manifestBytes, exactPrivate).toString("base64");
  const manifestFile = path.join(dir, "manifest.json");
  const signatureFile = path.join(dir, "manifest.json.sig");
  fs.writeFileSync(manifestFile, manifestBytes); fs.writeFileSync(signatureFile, signature);
  const allFiles = [manifestFile, signatureFile, ...required.map((p) => p.file), intelFile];
  const checked = checkRelease({ repo: "acme/desktop", version: "0.19.0", manifest, manifestBytes, signature, publicKeyPem: exactPublic.export({ type: "spki", format: "pem" }), files: allFiles, strict: true });
  assert.equal(checked, null, "the signature must cover the exact uploaded bytes");
  fs.writeFileSync(intelFile, "tampered-intel");
  assert.match(checkRelease({ repo: "acme/desktop", version: "0.19.0", manifest, manifestBytes, signature, publicKeyPem: exactPublic.export({ type: "spki", format: "pem" }), files: allFiles, strict: true }), /does not match/);
  assert.equal(compareVersions("desktop-v0.20.0", "desktop-v0.19.9"), 1);
  assert.equal(compareVersions("desktop-v0.19.0", "desktop-v0.19.0"), 0);
  assert.equal(compareVersions("desktop-v0.18.9", "desktop-v0.19.0"), -1);
  assert.equal(compareVersions("desktop-v0.19.0", "v0.19.0"), null);
});

test("release producer never sends a DMG through tar verification", () => {
  const script = read("scripts/sign-release.cjs");
  assert.match(script, /t\.kind === "app-bundle"/);
  assert.match(script, /DMG is an installer image/);
  const publish = read("scripts/publish-release.cjs");
  assert.match(publish, /current latest/);
  assert.match(publish, /api", "repos\/" \+ repo \+ "\/releases\/latest/);
});
