"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createUpdater, verifyManifest, compareVersions } = require("../src/updater.cjs");
const { packageFor } = require("../src/updater.cjs");

test("the updater accepts bundled installers over 600 MiB and chooses the Mac archive independently of ordering", () => {
  const entry = { size: 720 * 1024 * 1024, url: "https://example.com/installer", sha256: "a".repeat(64) };
  const windows = { ...entry, platform: "win32", arch: "x64", kind: "nsis" };
  const archive = { ...entry, platform: "darwin", arch: "arm64", kind: "app-bundle" };
  const packages = [{ ...archive, kind: "dmg" }, archive, windows];
  assert.equal(packageFor({ packages }, "win32", "x64"), windows);
  assert.equal(packageFor({ packages }, "darwin", "arm64"), archive);
  assert.equal(packageFor({ packages: [{ ...windows, size: 2 ** 31 }] }, "win32", "x64"), null);
});

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const pub = publicKey.export({ type: "spki", format: "pem" });
const installer = Buffer.from("MZ fake installer bytes for 0.19.0");
function manifest(over = {}) {
  return Buffer.from(JSON.stringify({
    schema: "agoragentic.update.v1", version: "0.19.0", notes: "Room work panel",
    packages: [{ platform: "win32", arch: "x64", kind: "nsis", url: "https://feed.test/Setup.exe", size: installer.length, sha256: crypto.createHash("sha256").update(installer).digest("hex") }],
    ...over,
  }));
}
const sign = (b, key = privateKey) => crypto.sign(null, b, key).toString("base64");
function feed(files) {
  return async (url) => {
    const body = files[url];
    if (body === undefined) return new Response("missing", { status: 404 });
    return new Response(body);
  };
}

test("versions compare numerically and releases outrank prereleases", () => {
  assert.ok(compareVersions("0.19.0", "0.18.1") > 0);
  assert.ok(compareVersions("0.10.0", "0.9.9") > 0);
  assert.equal(compareVersions("1.2.3", "1.2.3"), 0);
  assert.ok(compareVersions("0.19.0", "0.19.0-beta.1") > 0);
});

test("an empty release channel is normal but a missing signature is an error", async () => {
  const files = {};
  const { u, calls } = harness({ files });
  assert.equal((await u.check()).kind, "no-release");
  const m = manifest();
  files["https://feed.test/manifest.json"] = m;
  assert.equal((await u.check({ manual: true })).kind, "failed");
  files["https://feed.test/manifest.json.sig"] = sign(m);
  files["https://feed.test/Setup.exe"] = installer;
  assert.equal((await u.check()).kind, "ready");
  delete files["https://feed.test/manifest.json"];
  assert.equal((await u.check({ manual: true })).kind, "ready");
  assert.equal(calls.spawned.length, 0);
});

test("manifests must carry a valid signature from the shipped key", () => {
  const m = manifest();
  assert.equal(verifyManifest(m, sign(m), pub).version, "0.19.0");
  const tampered = Buffer.from(m.toString().replace("0.19.0", "9.9.9"));
  assert.throws(() => verifyManifest(tampered, sign(m), pub), /signature is not valid/);
  const other = crypto.generateKeyPairSync("ed25519").privateKey;
  assert.throws(() => verifyManifest(m, sign(m, other), pub), /signature is not valid/);
  assert.throws(() => verifyManifest(m, sign(m), ""), /no update signing key/);
});

function harness({ files, active = 0, kind = "nsis", version = "0.18.1", verifyInstaller = null }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-update-"));
  const calls = { spawned: [], quit: 0, notes: [] };
  let work = active;
  const u = createUpdater({
    version, platform: "win32", arch: "x64", installKind: kind,
    getSettings: () => ({ feedUrl: "https://feed.test", auto: true }),
    publicKeyPem: pub, downloadDirectory: dir, fetchImpl: feed(files),
    spawnSetup: (file, args) => calls.spawned.push([path.basename(file), args]),
    quit: async () => { calls.quit++; },
    activeWork: () => work, notify: (n) => calls.notes.push(n.title), verifyInstaller, updatingCardMs: 0,
  });
  return { u, calls, dir, setWork: (n) => { work = n; } };
}

test("a newer signed release downloads, verifies and waits for agent work before installing", async () => {
  const m = manifest();
  const h = harness({ files: { "https://feed.test/manifest.json": m, "https://feed.test/manifest.json.sig": sign(m), "https://feed.test/Setup.exe": installer }, active: 2 });
  const s = await h.u.check({ manual: true });
  assert.equal(s.kind, "ready");
  assert.deepEqual(h.calls.notes, ["Agoragentic Desktop 0.19.0 is ready"]);
  assert.equal((await h.u.restartToUpdate()).kind, "waiting");
  assert.equal(h.calls.spawned.length, 0, "nothing installs while agents are working");
  h.setWork(0);
  await h.u.tick();
  // Not silent: the setup shows its "Updating Agoragentic Desktop to …" window, then relaunches the new version.
  assert.deepEqual(h.calls.spawned, [["Setup.exe", ["/S", "--updated", "--force-run"]]]);
  assert.equal(h.calls.quit, 1);
});

test("a download that does not match its signed checksum is deleted", async () => {
  const m = manifest();
  const h = harness({ files: { "https://feed.test/manifest.json": m, "https://feed.test/manifest.json.sig": sign(m), "https://feed.test/Setup.exe": Buffer.from("MZ tampered!!!!!!!!!!!!!!!!!!!!!!!") } });
  const s = await h.u.check({ manual: true });
  assert.equal(s.kind, "failed");
  assert.match(s.error, /does not match its signed checksum/);
  assert.deepEqual(fs.readdirSync(path.join(h.dir, "0.19.0")), []);
});

test("a cached installer replaced after download never starts", async () => {
  const m = manifest();
  const h = harness({ files: { "https://feed.test/manifest.json": m, "https://feed.test/manifest.json.sig": sign(m), "https://feed.test/Setup.exe": installer } });
  assert.equal((await h.u.check({ manual: true })).kind, "ready");
  fs.writeFileSync(path.join(h.dir, "0.19.0", "Setup.exe"), Buffer.alloc(installer.length, 1));
  assert.equal((await h.u.restartToUpdate()).kind, "failed");
  assert.equal(h.calls.spawned.length, 0);
});

test("current versions, unsigned feeds and non-installer copies are handled honestly", async () => {
  const same = manifest({ version: "0.18.1" });
  assert.equal((await harness({ files: { "https://feed.test/manifest.json": same, "https://feed.test/manifest.json.sig": sign(same) } }).u.check({ manual: true })).kind, "current");
  const m = manifest();
  assert.equal((await harness({ files: { "https://feed.test/manifest.json": m, "https://feed.test/manifest.json.sig": "AAAA" } }).u.check({ manual: true })).kind, "failed");
  const portable = await harness({ files: { "https://feed.test/manifest.json": m, "https://feed.test/manifest.json.sig": sign(m) }, kind: "download" }).u.check({ manual: true });
  assert.equal(portable.kind, "available");
  assert.equal(portable.url, "https://feed.test/Setup.exe");
});

test("a build that names its publisher only runs installers signed by that publisher", async () => {
  const m = manifest();
  const files = { "https://feed.test/manifest.json": m, "https://feed.test/manifest.json.sig": sign(m), "https://feed.test/Setup.exe": installer };
  const bad = harness({ files, verifyInstaller: async () => { throw Error("signed by CN=Someone Else, not Agoragentic"); } });
  assert.equal((await bad.u.check({ manual: true })).kind, "ready");
  await bad.u.restartToUpdate();
  assert.equal(bad.u.status().kind, "failed");
  assert.match(bad.u.status().error, /code signature didn't match.*Someone Else/);
  assert.equal(bad.calls.spawned.length, 0, "the installer never ran");
  assert.equal(fs.readdirSync(bad.dir, { recursive: true }).filter((f) => String(f).endsWith(".exe")).length, 0, "and it was deleted");
  const good = harness({ files, verifyInstaller: async () => true });
  await good.u.check({ manual: true }); await good.u.restartToUpdate();
  assert.equal(good.calls.spawned.length, 1);
});
