"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { download } = require("../scripts/fetch-acceptance-installer.cjs");

function reply(body, kind = "bytes") {
  const bytes = Buffer.from(body);
  return { ok: true, status: 200, body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }), arrayBuffer: async () => bytes, text: async () => String(body) };
}

for (const platform of ["win32", "darwin"]) test(platform + " baseline installer uses the immutable version tag after Latest advances", async () => {
  const key = crypto.generateKeyPairSync("ed25519"), version = "0.19.2";
  const mac = platform === "darwin";
  const name = "Agoragentic-Desktop-0.19.2-" + (mac ? "macos-arm64.dmg" : "Windows-Setup.exe"), bytes = Buffer.from("fixture installer");
  const manifest = { schema: "agoragentic.update.v1", version, packages: [{ platform, arch: mac ? "arm64" : "x64", kind: mac ? "dmg" : "nsis", url: "https://agoragentic.com/desktop/releases/0.19.2/" + name, size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") }] };
  const manifestBytes = Buffer.from(JSON.stringify(manifest) + "\n"), signature = crypto.sign(null, manifestBytes, key.privateKey).toString("base64");
  const calls = [], root = fs.mkdtempSync(path.join(os.tmpdir(), "agora-fetch-")), dest = path.join(root, name);
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("github.com/Agoragentic/agoragentic-desktop/releases/download/desktop-v0.19.2/manifest.json.sig")) return reply(signature, "text");
    if (url.includes("github.com/Agoragentic/agoragentic-desktop/releases/download/desktop-v0.19.2/manifest.json")) return reply(manifestBytes);
    if (url.includes("agoragentic.com/desktop/releases/0.19.2/" + name)) return reply(bytes);
    throw Error("unexpected URL " + url);
  };
  try {
    await download(version, dest, { fetchImpl, platform, publicKeyPem: key.publicKey.export({ type: "spki", format: "pem" }) });
    assert.deepEqual(fs.readFileSync(dest), bytes);
    assert.ok(calls.some((url) => url.includes("github.com/") && url.includes("desktop-v0.19.2")));
    assert.ok(!calls.some((url) => url.endsWith("/manifest.json") && url.includes("agoragentic.com")));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("baseline fetch rejects a mismatched signed old manifest", async () => {
  const key = crypto.generateKeyPairSync("ed25519"), version = "0.19.2";
  const name = "Agoragentic-Desktop-0.19.2-Windows-Setup.exe", bytes = Buffer.from("fixture installer");
  const manifest = { schema: "agoragentic.update.v1", version, packages: [] }, body = Buffer.from(JSON.stringify(manifest) + "\n");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agora-fetch-bad-")), dest = path.join(root, name);
  const fetchImpl = async (url) => url.endsWith("manifest.json.sig") ? reply(crypto.sign(null, body, key.privateKey).toString("base64")) : url.endsWith("manifest.json") ? reply(body) : reply(bytes);
  try {
    process.env.DESKTOP_ACCEPT_ALLOW_LEGACY_HASH = "true";
    await assert.rejects(() => download(version, dest, { fetchImpl, platform: "win32", publicKeyPem: key.publicKey.export({ type: "spki", format: "pem" }) }), /absent|installable|immutable/);
  } finally { delete process.env.DESKTOP_ACCEPT_ALLOW_LEGACY_HASH; fs.rmSync(root, { recursive: true, force: true }); }
});
