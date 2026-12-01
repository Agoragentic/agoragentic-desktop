"use strict";

const { execFileSync } = require("node:child_process");

const LEGACY_BASELINES = ["0.19.1", "0.19.2"];
const VERSION = /^\d+\.\d+\.\d+$/;

function compareVersions(a, b) {
  const left = String(a).split(".").map(Number), right = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i];
  return 0;
}

function supportedBaselines(latestVersion, { beforeVersion } = {}) {
  const latest = String(latestVersion || "").replace(/^desktop-v/, "");
  if (!VERSION.test(latest)) throw Error("Latest release must be a stable semver version.");
  let sources = [...new Set([...LEGACY_BASELINES, latest])].sort(compareVersions);
  if (beforeVersion !== undefined) {
    if (!VERSION.test(beforeVersion)) throw Error("Acceptance target must be a stable semver version.");
    if (compareVersions(latest, beforeVersion) > 0) throw Error("Acceptance target is older than Latest.");
    // Manual checks can target the already-published Latest. An installed copy
    // of that same version cannot exercise an upgrade, so keep older sources.
    sources = sources.filter(source => compareVersions(source, beforeVersion) < 0);
    if (!sources.length) throw Error("No supported older installation can upgrade to this target.");
  }
  return sources;
}

function latestFromGitHub({ gh = "gh", repo = "Agoragentic/agoragentic-desktop" } = {}) {
  const tag = execFileSync(gh, ["api", "repos/" + repo + "/releases/latest", "--jq", ".tag_name"], { encoding: "utf8" }).trim();
  return tag.replace(/^desktop-v/, "");
}

if (require.main === module) {
  try {
    const arg = process.argv.indexOf("--latest");
    const latest = arg >= 0 ? process.argv[arg + 1] : latestFromGitHub();
    const before = process.argv.indexOf("--before");
    process.stdout.write(JSON.stringify(supportedBaselines(latest, before >= 0 ? { beforeVersion: process.argv[before + 1] || "" } : {})));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { LEGACY_BASELINES, supportedBaselines, latestFromGitHub };
