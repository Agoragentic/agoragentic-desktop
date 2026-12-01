"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const { LOOPBACK, patchUpdaterForLoopback } = require("../scripts/candidate-update-policy.cjs");

function loadUpdater(source) {
  const module = { exports: {} };
  const fn = vm.runInNewContext(`(function(require,module,exports){${source}\n})`, { process, Buffer, console });
  fn(require, module, module.exports);
  return module.exports;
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
