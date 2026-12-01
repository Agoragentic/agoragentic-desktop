"use strict";

const { execFileSync } = require("node:child_process");

const LEGACY_BASELINES = ["0.19.1", "0.19.2"];
const VERSION = /^\d+\.\d+\.\d+$/;

function compareVersions(a, b) {
  const left = String(a).split(".").map(Number), right = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i];
  return 0;
}

function supportedBaselines(latestVersion) {
  const latest = String(latestVersion || "").replace(/^desktop-v/, "");
  if (!VERSION.test(latest)) throw Error("Latest release must be a stable semver version.");
  return [...new Set([...LEGACY_BASELINES, latest])].sort(compareVersions);
}

function latestFromGitHub({ gh = "gh", repo = "Agoragentic/agoragentic-desktop" } = {}) {
  const tag = execFileSync(gh, ["api", "repos/" + repo + "/releases/latest", "--jq", ".tag_name"], { encoding: "utf8" }).trim();
  return tag.replace(/^desktop-v/, "");
}

if (require.main === module) {
  try {
    const arg = process.argv.indexOf("--latest");
    const latest = arg >= 0 ? process.argv[arg + 1] : latestFromGitHub();
    process.stdout.write(JSON.stringify(supportedBaselines(latest)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { LEGACY_BASELINES, supportedBaselines, latestFromGitHub };
