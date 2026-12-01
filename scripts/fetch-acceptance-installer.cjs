"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { verifyManifest } = require("../src/updater.cjs");

const site = "https://agoragentic.com/desktop/releases";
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
async function response(url) {
  const result = await fetch(url, { signal: AbortSignal.timeout(20 * 60 * 1000) });
  if (!result.ok) throw Error("Installer acceptance download returned HTTP " + result.status);
  return result;
}
async function download(version, dest) {
  const platform = process.platform;
  const name = installerName(version, platform);
  const url = site + "/" + version + "/" + name;
  let expected = priorHashes[platform], size;
  if (version !== previous) {
    const [body, signature] = await Promise.all([response(site + "/manifest.json"), response(site + "/manifest.json.sig")]);
    const pem = fs.readFileSync(path.join(__dirname, "../src/update-public-key.pem"));
    const manifest = verifyManifest(Buffer.from(await body.arrayBuffer()), await signature.text(), pem);
    const pkg = manifest.packages.find(p => p.url === url && p.platform === platform && p.kind === (platform === "darwin" ? "dmg" : "nsis"));
    if (manifest.version !== version || !pkg || !Number.isSafeInteger(pkg.size) || pkg.size <= 0) throw Error("The requested installer is absent from the stable signed feed.");
    expected = pkg.sha256;
    size = pkg.size;
  }
  const hash = crypto.createHash("sha256");
  let received = 0;
  const input = await response(url);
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
module.exports = { installerName };
