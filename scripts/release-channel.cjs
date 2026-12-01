"use strict";

const { execFileSync } = require("node:child_process");

function releaseChannel(tag, expectedCommit, cwd = process.cwd()) {
  if (!/^desktop-v\d+\.\d+\.\d+$/.test(tag) || !/^[a-f0-9]{40}$/.test(expectedCommit)) {
    throw new Error("Expected a Desktop version tag and its full commit SHA.");
  }
  const git = (...args) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  // actions/checkout can replace refs/tags/<tag> locally with its peeled commit.
  // Fetch the remote object under another ref to retain its actual annotation.
  const ref = "refs/desktop-release/channel-tag";
  git("fetch", "--no-tags", "origin", `+refs/tags/${tag}:${ref}`);
  if (git("rev-parse", `${ref}^{commit}`) !== expectedCommit || git("rev-parse", "HEAD") !== expectedCommit) {
    throw new Error("Release tag and checked-out commit differ.");
  }
  const annotated = git("cat-file", "-t", ref) === "tag";
  return annotated && git("for-each-ref", "--format=%(contents:subject)", ref).startsWith("[preview] ")
    ? "preview" : "stable";
}

if (require.main === module) console.log(releaseChannel(process.argv[2], process.argv[3]));
module.exports = { releaseChannel };

