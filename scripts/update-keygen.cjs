"use strict";
// Creates the Ed25519 key pair that signs update manifests.
//   node scripts/update-keygen.cjs <private-key-output.pem>
// The private key goes where you say (keep it out of the repository and back it up).
// The public key is written to src/update-public-key.pem and ships inside the app.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const out = process.argv[2];
if (!out) {
  console.error("Usage: node scripts/update-keygen.cjs <private-key-output.pem>");
  process.exit(2);
}
const target = path.resolve(out);
const repo = path.resolve(__dirname, "..");
if (target.startsWith(repo + path.sep)) {
  console.error("Write the private key outside the project folder so it is never committed or packaged.");
  process.exit(2);
}
if (fs.existsSync(target)) {
  console.error("Refusing to overwrite " + target);
  process.exit(2);
}
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
fs.writeFileSync(target, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
fs.writeFileSync(path.join(repo, "src", "update-public-key.pem"), publicKey.export({ type: "spki", format: "pem" }));
console.log(JSON.stringify({ privateKey: target, publicKey: "src/update-public-key.pem" }, null, 2));
