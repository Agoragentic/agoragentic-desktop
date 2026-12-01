"use strict";
// HTTPS-only disposable feed for the native updater candidate. The certificate
// is intentionally self-signed and is used only with NODE_TLS_REJECT_UNAUTHORIZED=0
// inside the isolated runner job.
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const crypto = require("node:crypto");
const root = path.resolve(process.argv[2]);
const port = Number(process.argv[3] || 18443);
const cert = fs.readFileSync(path.join(root, "server-cert.pem"));
const key = fs.readFileSync(path.join(root, "server-key.pem"));
const privatePem = fs.readFileSync(path.join(root, "candidate-private.pem"));
const installer = path.join(root, "0.19.2", "Agoragentic-Desktop-0.19.2-Windows-Setup.exe");
const body = JSON.stringify({ schema: "agoragentic.update.v1", version: "0.19.2", notes: "Disposable updater qualification candidate", packages: [{ platform: "win32", arch: "x64", kind: "nsis", url: `https://127.0.0.1:${port}/Agoragentic-Desktop-0.19.2-Windows-Setup.exe`, size: fs.statSync(installer).size, sha256: crypto.createHash("sha256").update(fs.readFileSync(installer)).digest("hex") }] });
const signature = crypto.sign(null, Buffer.from(body), crypto.createPrivateKey(privatePem)).toString("base64");
const server = https.createServer({ key, cert }, (req, res) => {
  if (req.url === "/manifest.json") { res.end(body); return; }
  if (req.url === "/manifest.json.sig") { res.end(signature); return; }
  if (req.url === "/Agoragentic-Desktop-0.19.2-Windows-Setup.exe") { res.writeHead(200, { "content-length": fs.statSync(installer).size }); fs.createReadStream(installer).pipe(res); return; }
  res.writeHead(404); res.end();
});
server.listen(port, "127.0.0.1", () => console.log(JSON.stringify({ ready: true, port })));
