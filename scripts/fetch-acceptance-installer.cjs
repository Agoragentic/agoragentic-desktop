"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { verifyManifest } = require("../src/updater.cjs");

const site = "https://agoragentic.com/desktop/releases";
const repo = "Agoragentic/agoragentic-desktop";
const previous = "0.19.1";
const priorHashes = {
  win32: "8aca05ef3ec2ec44170c7a8b9563b8ad061745401edea5c9fc6abc9acbfb71e8",
  darwin: "5317b08f5dabccba1994c4663100880079e68a6acd725af572639a0e49656c1f",
};
function installerName(version, platform) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !Object.hasOwn(priorHashes, platform))
    throw Error("Expected a release version and native installer platform.");
  return "Agoragentic-Desktop-" + version + (platform === "darwin" ? "-macos-arm64.dmg" : "-Windows-Setup.exe");
}
async function response(url, fetchImpl = fetch) {
  const result = await fetchImpl(url, { signal: AbortSignal.timeout(20 * 60 * 1000) });
  if (!result.ok) throw Error("Installer acceptance download returned HTTP " + result.status);
  return result;
}
async function versionedManifest(version, { fetchImpl = fetch, publicKeyPem = fs.readFileSync(path.join(__dirname, "../src/update-public-key.pem"), "utf8") } = {}) {
  const base = "https://github.com/" + repo + "/releases/download/desktop-v" + version;
  const [body, signature] = await Promise.all([response(base + "/manifest.json", fetchImpl), response(base + "/manifest.json.sig", fetchImpl)]);
  const bytes = Buffer.from(await body.arrayBuffer());
  return { manifest: verifyManifest(bytes, await signature.text(), publicKeyPem), bytes };
}
async function download(version, dest, { fetchImpl = fetch, publicKeyPem } = {}) {
  const platform = process.platform;
  const name = installerName(version, platform);
  const url = site + "/" + version + "/" + name;
  let expected = priorHashes[platform], size;
  try {
    const { manifest } = await versionedManifest(version, { fetchImpl, publicKeyPem });
    const pkg = manifest.packages.find(p => p.url === url && p.platform === platform && p.kind === (platform === "darwin" ? "dmg" : "nsis"));
    if (manifest.version !== version || !pkg || !Number.isSafeInteger(pkg.size) || pkg.size <= 0) throw Error("The requested installer is absent from the immutable signed release.");
    expected = pkg.sha256;
    size = pkg.size;
  } catch (error) {
    // Retain the original pinned 0.19.1 hashes only as an explicit legacy
    // escape hatch for a pre-release tag that predates the versioned feed.
    if (version !== previous || process.env.DESKTOP_ACCEPT_ALLOW_LEGACY_HASH !== "true" || !/HTTP 404/i.test(String(error.message || error))) throw error;
  }
  const hash = crypto.createHash("sha256");
  let received = 0;
  const input = await response(url, fetchImpl);
  const file = await fs.promises.open(dest, "wx");
  try {
    await pipeline(Readable.fromWeb(input.body), new Transform({
      transform(chunk, encoding, callback) { hash.update(chunk); received += chunk.length; callback(null, chunk); },
    }), file.createWriteStream());
    if (hash.digest("hex") !== expected || (size && received !== size)) throw Error("Downloaded installer failed verification.");
  } catch (error) {
    await file.close();
    await fs.promises.unlink(dest);
    throw error;
  }
  console.log("Verified " + name + " from agoragentic.com (" + received + " bytes).");
}
if (require.main === module) download(process.argv[2], process.argv[3]).catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { installerName, versionedManifest, download, priorHashes };
