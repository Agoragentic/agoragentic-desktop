"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { LOOPBACK, patchUpdaterForLoopback } = require("../scripts/candidate-update-policy.cjs");

function loadUpdater(source) {
  const module = { exports: {} };
  const fn = vm.runInNewContext(`(function(require,module,exports){${source}\n})`, { process, Buffer, console, AbortSignal, URL, setTimeout, clearTimeout });
  fn(require, module, module.exports);
  return module.exports;
}

function runtimeHarness(source, { feedUrl, allowLab, packageBytes, packageResponse = packageBytes, signatureOverride } = {}) {
  const key = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = key.publicKey.export({ type: "spki", format: "pem" });
  const packageUrl = LOOPBACK + "Agoragentic-Desktop-0.19.2-Windows-Setup.exe";
  const manifestBytes = Buffer.from(JSON.stringify({
    schema: "agoragentic.update.v1", version: "0.19.2", notes: "lab",
    packages: [{ platform: "win32", arch: "x64", kind: "nsis", url: packageUrl, size: packageBytes.length, sha256: crypto.createHash("sha256").update(packageBytes).digest("hex") }],
  }));
  const signature = signatureOverride || crypto.sign(null, manifestBytes, key.privateKey).toString("base64");
  const calls = [];
  const files = new Map([[feedUrl + "/manifest.json", manifestBytes], [feedUrl + "/manifest.json.sig", Buffer.from(signature)], [packageUrl, packageResponse]]);
  const fetchImpl = async (url) => {
    calls.push(url);
    const body = files.get(url);
    return body === undefined ? { ok: false, status: 404, body: Readable.from([]) } : { ok: true, status: 200, body: Readable.from([body]) };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-candidate-policy-"));
  const previous = process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED;
  if (allowLab) process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED = "1"; else delete process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED;
  const updater = loadUpdater(source).createUpdater({
    version: "0.19.1", platform: "win32", arch: "x64", installKind: "nsis",
    getSettings: () => ({ feedUrl, auto: true }), publicKeyPem, downloadDirectory: dir,
    fetchImpl, spawnSetup: () => {}, quit: async () => {}, updatingCardMs: 0,
  });
  return { updater, calls, dir, manifestBytes, restore: () => { if (previous === undefined) delete process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED; else process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED = previous; } };
}

function manifest(url) {
  return { schema: "agoragentic.update.v1", version: "0.19.2", packages: [{ platform: "win32", arch: "x64", kind: "nsis", url, size: 3, sha256: "a".repeat(64) }] };
}

test("lab overlay is strict and production source stays HTTPS-only", () => {
  const source = fs.readFileSync(require.resolve("../src/updater.cjs"), "utf8");
  const production = loadUpdater(source);
  const patched = loadUpdater(patchUpdaterForLoopback(source));
  const old = process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED;
  delete process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED;
  assert.equal(production.packageFor(manifest(LOOPBACK + "update.exe"), "win32", "x64"), null);
  assert.equal(patched.packageFor(manifest(LOOPBACK + "update.exe"), "win32", "x64"), null);
  process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED = "1";
  assert.ok(patched.packageFor(manifest(LOOPBACK + "update.exe"), "win32", "x64"));
  assert.equal(patched.packageFor(manifest("http://127.0.0.1:18444/update.exe"), "win32", "x64"), null);
  assert.equal(patched.packageFor(manifest("http://localhost:18443/update.exe"), "win32", "x64"), null);
  assert.equal(patched.packageFor(manifest("http://192.168.1.5:18443/update.exe"), "win32", "x64"), null);
  if (old === undefined) delete process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED; else process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED = old;
});

test("signed manifest accepts exact bytes and rejects bad signature or changed bytes", () => {
  const source = fs.readFileSync(require.resolve("../src/updater.cjs"), "utf8");
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const bytes = Buffer.from(JSON.stringify(manifest(LOOPBACK + "update.exe")));
  const sig = crypto.sign(null, bytes, privateKey).toString("base64");
  const updater = loadUpdater(source);
  assert.equal(updater.verifyManifest(bytes, sig, publicKey.export({ type: "spki", format: "pem" })).version, "0.19.2");
  assert.throws(() => updater.verifyManifest(Buffer.concat([bytes, Buffer.from(" ")]), sig, publicKey.export({ type: "spki", format: "pem" })), /signature|manifest/i);
  assert.throws(() => updater.verifyManifest(bytes, Buffer.from("bad").toString("base64"), publicKey.export({ type: "spki", format: "pem" })), /signature|manifest/i);
});

test("patched updater check downloads the exact loopback package only with the lab flag", async () => {
  const source = fs.readFileSync(require.resolve("../src/updater.cjs"), "utf8");
  const patched = patchUpdaterForLoopback(source);
  const bytes = Buffer.from("MZ disposable installer bytes");
  const good = runtimeHarness(patched, { feedUrl: LOOPBACK.slice(0, -1), allowLab: true, packageBytes: bytes });
  try {
    assert.equal((await good.updater.check({ manual: true })).kind, "ready");
    assert.equal(good.calls.filter((url) => url.endsWith(".exe")).length, 1);
    const cached = path.join(good.dir, "0.19.2", "Agoragentic-Desktop-0.19.2-Windows-Setup.exe");
    assert.deepEqual(fs.readFileSync(cached), bytes);
  } finally { good.restore(); }

  const off = runtimeHarness(patched, { feedUrl: LOOPBACK.slice(0, -1), allowLab: false, packageBytes: bytes });
  try { assert.equal((await off.updater.check({ manual: true })).kind, "failed"); assert.equal(off.calls.length, 0); } finally { off.restore(); }

  const wrongHost = runtimeHarness(patched, { feedUrl: "http://127.0.0.1:18444", allowLab: true, packageBytes: bytes });
  try { assert.equal((await wrongHost.updater.check({ manual: true })).kind, "failed"); assert.equal(wrongHost.calls.length, 0); } finally { wrongHost.restore(); }
});

test("patched updater rejects bad signatures and altered installer bytes without caching", async () => {
  const source = fs.readFileSync(require.resolve("../src/updater.cjs"), "utf8");
  const patched = patchUpdaterForLoopback(source);
  const bytes = Buffer.from("MZ disposable installer bytes");
  const badSignature = runtimeHarness(patched, { feedUrl: LOOPBACK.slice(0, -1), allowLab: true, packageBytes: bytes, signatureOverride: Buffer.from("bad").toString("base64") });
  try { assert.equal((await badSignature.updater.check({ manual: true })).kind, "failed"); assert.equal(badSignature.calls.filter((url) => url.endsWith(".exe")).length, 0); } finally { badSignature.restore(); }

  const altered = runtimeHarness(patched, { feedUrl: LOOPBACK.slice(0, -1), allowLab: true, packageBytes: bytes, packageResponse: Buffer.from("MZ altered installer bytes") });
  try {
    const state = await altered.updater.check({ manual: true });
    assert.equal(state.kind, "failed");
    assert.equal(altered.calls.filter((url) => url.endsWith(".exe")).length, 1);
    assert.deepEqual(fs.readdirSync(path.join(altered.dir, "0.19.2")), []);
  } finally { altered.restore(); }
});
