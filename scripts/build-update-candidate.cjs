"use strict";
// Builds two disposable Windows installers for updater qualification. This is
// deliberately separate from the release producer: the key and feed are lab
// only and are never accepted by the public release workflow.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { generateKeyPairSync } = require("node:crypto");
const { patchUpdaterForLoopback } = require("./candidate-update-policy.cjs");
const { labInstallerInclude, labPackageConfig } = require("./lab-build-config.cjs");

const root = path.resolve(__dirname, "..");
const out = path.resolve(process.argv[2] || path.join(process.env.RUNNER_TEMP || root, "update-candidate"));
const feed = process.env.CANDIDATE_FEED || "http://127.0.0.1:18443";
const pkgPath = path.join(root, "package.json");
const pubPath = path.join(root, "src", "update-public-key.pem");
const originalPkg = fs.readFileSync(pkgPath, "utf8");
const originalPub = fs.existsSync(pubPath) ? fs.readFileSync(pubPath, "utf8") : null;
const updaterPath = path.join(root, "src", "updater.cjs");
const originalUpdater = fs.readFileSync(updaterPath, "utf8");
const productionInstallerInclude = fs.readFileSync(path.join(root, "build", "installer.nsh"), "utf8");
const key = generateKeyPairSync("ed25519");
const privatePem = key.privateKey.export({ type: "pkcs8", format: "pem" });
const publicPem = key.publicKey.export({ type: "spki", format: "pem" });
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "candidate-private.pem"), privatePem, { mode: 0o600 });
fs.writeFileSync(path.join(out, "candidate-public.pem"), publicPem);

function prepare(script, args = []) {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "RemoteSigned", "-File", path.join(root, "scripts", script), ...args], { cwd: root, stdio: "inherit", env: process.env });
  if (result.status !== 0) throw Error(`${script} failed (${result.status})`);
}

function run(version) {
  const pkg = JSON.parse(originalPkg);
  pkg.version = version;
  const dest = path.join(out, version);
  fs.mkdirSync(dest, { recursive: true });
  // Keep the generated include outside electron-builder's output directory;
  // builders may clean that directory before reading the configuration.
  const installerInclude = path.join(out, "lab-installer.nsh");
  fs.writeFileSync(installerInclude, labInstallerInclude(productionInstallerInclude));
  const configured = labPackageConfig(pkg, { installerInclude });
  configured.agoragentic = { ...(configured.agoragentic || {}), updateFeed: feed };
  fs.writeFileSync(pkgPath, JSON.stringify(configured, null, 2) + "\n");
  fs.writeFileSync(pubPath, publicPem);
  fs.writeFileSync(updaterPath, patchUpdaterForLoopback(originalUpdater));
  const builder = path.join(root, "node_modules", "electron-builder", "cli.js");
  const result = spawnSync(process.execPath, [builder, "--win", "nsis", "--x64", "--publish", "never", `--config.directories.output=${dest}`], { cwd: root, stdio: "inherit", env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" } });
  if (result.status !== 0) throw Error(`candidate ${version} packaging failed (${result.status})`);
  const installer = path.join(dest, `Agoragentic-Desktop-${version}-Windows-Setup.exe`);
  if (!fs.existsSync(installer)) throw Error(`candidate installer missing: ${installer}`);
  return installer;
}

try {
  // Match the producer's native prerequisites, but keep all downloads inside
  // the disposable runner workspace and never reuse a release signing key.
  if (process.env.CANDIDATE_SKIP_PREPARE !== "1") {
    prepare("prepare-engine.ps1");
    prepare("prepare-github-cli.ps1");
    prepare("prepare-voice.ps1");
    prepare("prepare-prime-goals.ps1", ["-OutputRoot", path.join(root, "vendor")]);
    prepare("prepare-prime-agent.ps1", ["-OutputRoot", path.join(root, "vendor")]);
  }
  const installers = [run("0.19.1"), run("0.19.2")];
  fs.writeFileSync(path.join(out, "candidate.json"), JSON.stringify({ feed, installers, versions: ["0.19.1", "0.19.2"] }, null, 2));
} finally {
  fs.writeFileSync(pkgPath, originalPkg);
  if (originalPub === null) fs.rmSync(pubPath, { force: true }); else fs.writeFileSync(pubPath, originalPub);
  fs.writeFileSync(updaterPath, originalUpdater);
}
