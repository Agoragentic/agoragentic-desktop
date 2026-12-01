"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { Arch } = require("builder-util");
const { findIdentity } = require("app-builder-lib/out/codeSign/macCodeSign");

module.exports = async function beforePack(context) {
  if (process.platform !== "darwin" || !process.env.CSC_LINK) return;
  const signing = await context.packager.codeSigningInfo.value;
  const keychain = signing?.keychainFile || null;
  const identity = await findIdentity("Developer ID Application", null, keychain);
  if (!identity || !(identity.hash || identity.name)) {
    throw new Error("CSC_LINK was supplied but no Developer ID Application identity was found in electron-builder's temporary keychain.");
  }
  const arch = context.arch === Arch.arm64 ? "arm64" : "x64";
  const root = path.join(context.packager.projectDir, "node_modules", `sherpa-onnx-darwin-${arch}`);
  if (!fs.existsSync(root)) return;
  for (const name of fs.readdirSync(root, { recursive: true })) {
    const file = path.join(root, name);
    if (!fs.statSync(file).isFile()) continue;
    try { if (!execFileSync("/usr/bin/file", ["-b", file], { encoding: "utf8" }).includes("Mach-O")) continue; } catch { continue; }
    const args = ["--force", "--sign", identity.hash || identity.name, "--timestamp"];
    if (keychain) args.push("--keychain", keychain);
    args.push(file);
    execFileSync("/usr/bin/codesign", args, { stdio: "inherit" });
  }
};
