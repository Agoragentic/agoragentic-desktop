"use strict";
// Writes a signed update manifest for one or more release packages.
//   node scripts/sign-update.cjs --installer <Setup.exe> --url <https://feed/Setup.exe> --key <private.pem> --out <folder> [--notes "..."]
//   node scripts/sign-update.cjs --package win32,x64,nsis,<Setup.exe>,<https://feed/Setup.exe> \
//        --package darwin,arm64,app-bundle,<macos-arm64.app.tar.gz>,<https://feed/macos-arm64.app.tar.gz> --key <private.pem> --out <folder>
// Upload <out>/manifest.json, <out>/manifest.json.sig and the packages to the feed URL set in Settings → About.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// A macOS release carries both the self-installable archive and the first-install DMG.
// They intentionally share platform/architecture but have different kinds.
const KINDS = { win32: ["nsis"], darwin: ["app-bundle", "dmg"] };

// Command-line flags; --package may repeat.
function parseArgs(argv) {
  const args = { package: [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].slice(2), value = argv[i + 1];
    if (key === "package") args.package.push(value);
    else args[key] = value;
  }
  return args;
}
// "platform,arch,kind,file,url" -> package entry with its size and SHA-256.
function describePackage(spec, readFile = fs.readFileSync) {
  const parts = String(spec || "").split(",");
  if (parts.length < 5) throw Error("--package needs platform,arch,kind,file,url");
  const [platform, arch, kind] = parts, url = parts[parts.length - 1], file = parts.slice(3, -1).join(",");
  if (!KINDS[platform]?.includes(kind)) throw Error("A " + platform + " package must have kind " + KINDS[platform]?.join(" or ") + ".");
  if (!["x64", "arm64"].includes(arch)) throw Error("Unknown architecture " + arch + ".");
  if (!/^https:\/\//.test(url)) throw Error("Package URLs must be https.");
  const bytes = readFile(file);
  return { platform, arch, kind, url, size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
}
function buildManifest({ version, notes = "", packages, released = new Date().toISOString() }) {
  if (!packages.length) throw Error("Give at least one package.");
  const seen = new Set();
  for (const p of packages) {
    const k = p.platform + "/" + p.arch + "/" + p.kind;
    if (seen.has(k)) throw Error("Two packages for " + k + ".");
    seen.add(k);
  }
  return { schema: "agoragentic.update.v1", version, released, notes, packages };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.installer) args.package.unshift(["win32", "x64", "nsis", args.installer, args.url].join(","));
  for (const k of ["key", "out"]) if (!args[k]) { console.error("Missing --" + k); process.exit(2); }
  let manifest;
  try {
    manifest = buildManifest({ version: require("../package.json").version, notes: args.notes || "", packages: args.package.map((p) => describePackage(p)) });
  } catch (e) { console.error(e.message); process.exit(2); }
  const body = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  const signature = crypto.sign(null, body, crypto.createPrivateKey(fs.readFileSync(args.key)));
  const pub = path.join(__dirname, "..", "src", "update-public-key.pem");
  if (fs.existsSync(pub) && !crypto.verify(null, body, crypto.createPublicKey(fs.readFileSync(pub)), signature)) {
    console.error("This private key does not match src/update-public-key.pem. Installed apps would reject the update.");
    process.exit(1);
  }
  fs.mkdirSync(args.out, { recursive: true });
  fs.writeFileSync(path.join(args.out, "manifest.json"), body);
  fs.writeFileSync(path.join(args.out, "manifest.json.sig"), signature.toString("base64") + "\n");
  console.log(JSON.stringify({ version: manifest.version, out: path.resolve(args.out), packages: manifest.packages.map(({ platform, arch, size, sha256 }) => ({ platform, arch, size, sha256 })) }, null, 2));
}
if (require.main === module) main();
module.exports = { parseArgs, describePackage, buildManifest };
