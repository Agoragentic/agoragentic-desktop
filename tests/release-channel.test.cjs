"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { releaseChannel } = require("../scripts/release-channel.cjs");

test("release discovery recovers the original tag after Actions checks out its peeled commit", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agora-release-channel-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writer = path.join(root, "writer"), runner = path.join(root, "runner");
  const git = (cwd, ...args) => execFileSync("git", [
    "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", ...args,
  ], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(root, "init", "-q", "-b", "main", writer);
  git(writer, "commit", "-qm", "fixture", "--allow-empty", "--no-verify");
  const sha = git(writer, "rev-parse", "HEAD");
  git(writer, "tag", "-a", "desktop-v0.19.1", "-m", "[preview] Example");
  git(writer, "tag", "desktop-v0.20.0");
  git(root, "clone", "--quiet", "--no-hardlinks", writer, runner);
  git(runner, "update-ref", "refs/tags/desktop-v0.19.1", sha);
  assert.equal(git(runner, "cat-file", "-t", "refs/tags/desktop-v0.19.1"), "commit");
  assert.equal(releaseChannel("desktop-v0.19.1", sha, runner), "preview");
  assert.equal(releaseChannel("desktop-v0.20.0", sha, runner), "stable");
  assert.throws(() => releaseChannel("desktop-v0.19.1", "0".repeat(40), runner), /commit differ/);
});

