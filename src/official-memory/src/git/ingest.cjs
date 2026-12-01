"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { hashCanonical } = require("../lib/canonical.cjs");
const { fail } = require("../lib/errors.cjs");
const { normalizeRepoRoot, isWithin } = require("../lib/paths.cjs");
const { redactString } = require("../lib/redaction.cjs");

const DEFAULT_MAX_BUFFER = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 8_000;
const SHA_PATTERN = /^[0-9a-f]{7,64}$/i;

function normalizeSha(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return SHA_PATTERN.test(normalized) ? normalized : null;
}

function boundedText(value, limit = 4096) {
  const redacted = redactString(String(value || "")).replace(/\u0000/g, "");
  return redacted.length <= limit ? redacted : `${redacted.slice(0, limit - 1)}…`;
}

function gitEnvironment() {
  return {
    ...process.env,
    GIT_PAGER: "cat",
    GIT_EXTERNAL_DIFF: "",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C"
  };
}

function runGit(cwd, args, {
  allowFailure = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBuffer = DEFAULT_MAX_BUFFER
} = {}) {
  const safeArgs = [
    "-c", "core.fsmonitor=false",
    "-c", "core.pager=cat",
    "-c", "pager.log=false",
    "-c", "pager.status=false",
    "-c", "diff.external=",
    "-c", "log.showSignature=false",
    ...args
  ];
  const result = spawnSync("git", safeArgs, {
    cwd,
    shell: false,
    windowsHide: true,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer,
    env: gitEnvironment()
  });

  if (result.error) {
    if (allowFailure) return null;
    fail("GIT_EXECUTION_FAILED", `Git could not run: ${boundedText(result.error.message, 500)}`);
  }
  if (result.status !== 0) {
    if (allowFailure) return null;
    const diagnostic = boundedText(result.stderr || "Git returned a non-zero status.", 1000);
    fail("GIT_COMMAND_FAILED", diagnostic, { exit_code: result.status });
  }
  return String(result.stdout || "");
}

function resolveRepository(inputPath) {
  const cwd = normalizeRepoRoot(inputPath, { mustExist: true, realpath: true });
  const output = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  const reported = output.trim();
  if (!reported) fail("NOT_A_GIT_REPOSITORY", "Git did not report a repository root.");
  const root = normalizeRepoRoot(reported, { mustExist: true, realpath: true });
  if (!isWithin(root, cwd, true)) {
    fail("GIT_ROOT_MISMATCH", "Resolved working directory is outside the reported Git root.");
  }
  return root;
}

function currentBranch(root) {
  const branch = runGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
    allowFailure: true
  });
  return branch === null ? null : boundedText(branch.trim(), 512);
}

function currentHead(root) {
  const head = runGit(root, ["rev-parse", "--verify", "HEAD"], { allowFailure: true });
  return normalizeSha(head);
}

function parseStatus(raw, maxPaths) {
  const parts = raw.split("\u0000");
  const entries = [];
  for (let index = 0; index < parts.length && entries.length < maxPaths; index += 1) {
    const part = parts[index];
    if (!part || part.length < 3) continue;
    const xy = part.slice(0, 2);
    const candidate = part.slice(3);
    const item = {
      index: xy[0],
      worktree: xy[1],
      path: boundedText(candidate, 4096)
    };
    if (/[RC]/.test(xy) && parts[index + 1]) {
      item.original_path = boundedText(parts[index + 1], 4096);
      index += 1;
    }
    entries.push(item);
  }
  return {
    entries,
    truncated: parts.filter(Boolean).length > entries.length
  };
}

function validateCursor(root, sinceSha, target = "HEAD") {
  if (!sinceSha) return { usable: false, reason: "no_cursor" };
  if (!SHA_PATTERN.test(sinceSha)) return { usable: false, reason: "invalid_cursor" };
  const exists = runGit(root, ["cat-file", "-e", `${sinceSha}^{commit}`], {
    allowFailure: true
  });
  if (exists === null) return { usable: false, reason: "cursor_not_found" };
  const ancestor = spawnSync("git", [
    "-c", "core.fsmonitor=false",
    "-c", "log.showSignature=false",
    "merge-base", "--is-ancestor", sinceSha, target
  ], {
    cwd: root,
    shell: false,
    windowsHide: true,
    encoding: "utf8",
    timeout: DEFAULT_TIMEOUT_MS,
    maxBuffer: DEFAULT_MAX_BUFFER,
    env: gitEnvironment()
  });
  return ancestor.status === 0
    ? { usable: true, reason: null }
    : { usable: false, reason: "cursor_not_ancestor" };
}

function parseLog(raw, expectedShas) {
  const commits = raw
    .split("\u001e")
    .map((record) => record.replace(/^[\r\n]+|[\r\n]+$/g, ""))
    .filter(Boolean)
    .map((record) => {
      const [sha, parents, authoredAt, ...subjectParts] = record.split("\u001f");
      return {
        sha: normalizeSha(sha),
        parents: String(parents || "").split(/\s+/).map(normalizeSha).filter(Boolean),
        authored_at: authoredAt || null,
        subject: boundedText(subjectParts.join("\u001f"), 1000)
      };
    });
  if (
    commits.some((commit) => commit.sha === null) ||
    commits.length !== expectedShas.length ||
    commits.some((commit, index) => commit.sha !== expectedShas[index])
  ) {
    fail(
      "GIT_LOG_PARSE_FAILED",
      "Git log metadata did not match the independently enumerated commit sequence."
    );
  }
  return commits;
}

function parseNameStatus(raw, maxPaths) {
  const changes = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || changes.length >= maxPaths) continue;
    const fields = line.split("\t");
    const status = fields.shift();
    if (!status || fields.length === 0) continue;
    changes.push({
      status: boundedText(status, 16),
      path: boundedText(fields[fields.length - 1], 4096),
      original_path: fields.length > 1 ? boundedText(fields[0], 4096) : null
    });
  }
  return changes;
}

function parseNumstat(raw, maxPaths) {
  const stats = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || stats.length >= maxPaths) continue;
    const [added, deleted, ...pathParts] = line.split("\t");
    if (pathParts.length === 0) continue;
    stats.push({
      path: boundedText(pathParts.join("\t"), 4096),
      added: added === "-" ? null : Number.parseInt(added, 10),
      deleted: deleted === "-" ? null : Number.parseInt(deleted, 10)
    });
  }
  return stats;
}

function enrichCommit(root, commit, maxPaths) {
  const changes = parseNameStatus(
    runGit(root, [
      "diff-tree", "--root", "--no-commit-id", "--name-status", "-r",
      "--no-renames", commit.sha, "--"
    ]),
    maxPaths
  );
  const numstat = parseNumstat(
    runGit(root, [
      "diff-tree", "--root", "--no-commit-id", "--numstat", "-r",
      "--no-renames", commit.sha, "--"
    ]),
    maxPaths
  );
  const totals = numstat.reduce((result, item) => ({
    files: result.files + 1,
    added: result.added + (item.added || 0),
    deleted: result.deleted + (item.deleted || 0),
    binary_files: result.binary_files + (item.added === null ? 1 : 0)
  }), { files: 0, added: 0, deleted: 0, binary_files: 0 });
  return {
    ...commit,
    changes,
    diff_stat: totals,
    paths_truncated: changes.length >= maxPaths || numstat.length >= maxPaths
  };
}

function listBranches(root, maxBranches) {
  const raw = runGit(root, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname:short)%1f%(objectname)%1f%(committerdate:iso-strict)%1e",
    `--count=${maxBranches}`,
    "refs/heads"
  ]);
  return raw.split("\u001e").map((line) => line.trim()).filter(Boolean).map((line) => {
    const [name, sha, committedAt] = line.split("\u001f");
    return {
      name: boundedText(name, 512),
      sha: normalizeSha(sha),
      committed_at: committedAt || null
    };
  });
}

function listWorktrees(root, maxWorktrees) {
  const raw = runGit(root, ["worktree", "list", "--porcelain"]);
  const records = raw.trim().split(/\r?\n\r?\n/).filter(Boolean);
  return records.slice(0, maxWorktrees).map((record) => {
    const result = {};
    for (const line of record.split(/\r?\n/)) {
      const [key, ...rest] = line.split(" ");
      const value = rest.join(" ");
      if (key === "worktree") result.path = boundedText(value, 4096);
      if (key === "HEAD") result.head = normalizeSha(value);
      if (key === "branch") result.branch = boundedText(value.replace(/^refs\/heads\//, ""), 512);
      if (key === "detached") result.detached = true;
      if (key === "locked") result.locked = true;
      if (key === "prunable") result.prunable = true;
    }
    return result;
  });
}

function listReflogSignals(root, maxEntries) {
  const raw = runGit(root, [
    "reflog", "show", "--date=iso-strict",
    `--max-count=${maxEntries}`,
    "--format=%H%x1f%gD%x1f%gd%x1f%gs%x1e"
  ], { allowFailure: true });
  if (raw === null) return [];
  return raw.split("\u001e").map((line) => line.trim()).filter(Boolean).map((line) => {
    const [sha, selector, relativeSelector, ...action] = line.split("\u001f");
    return {
      sha: normalizeSha(sha),
      selector: boundedText(selector, 512),
      relative_selector: boundedText(relativeSelector, 512),
      action: boundedText(action.join("\u001f"), 1000)
    };
  });
}

function captureGitSnapshot(inputPath, {
  since_sha = null,
  target_sha = null,
  skip_commits = 0,
  max_commits = 25,
  max_paths = 500,
  max_branches = 100,
  max_worktrees = 50,
  max_reflog = 25,
  observed_at = new Date().toISOString()
} = {}) {
  const root = resolveRepository(inputPath);
  const branch = currentBranch(root);
  const head = currentHead(root);
  const requestedTarget = target_sha ? normalizeSha(target_sha) : null;
  if (target_sha && !requestedTarget) {
    fail("INVALID_GIT_TARGET", "The requested Git history target is not a valid commit ID.");
  }
  const requestedSkip = Math.max(
    0,
    Math.min(1_000_000, Number.parseInt(skip_commits, 10) || 0)
  );
  const requestedTargetExists = !requestedTarget || runGit(
    root,
    ["cat-file", "-e", `${requestedTarget}^{commit}`],
    { allowFailure: true }
  ) !== null;
  const missingPinnedTarget = Boolean(requestedTarget && !requestedTargetExists);
  const target = missingPinnedTarget ? head : (requestedTarget || head);
  const status = parseStatus(
    runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    Math.max(1, Math.min(2000, max_paths))
  );
  const cursor = missingPinnedTarget
    ? { usable: false, reason: "target_not_found" }
    : validateCursor(root, since_sha, target || "HEAD");
  const commitLimit = Math.max(1, Math.min(100, max_commits));
  const skip = missingPinnedTarget ? 0 : requestedSkip;
  const range = cursor.usable ? `${since_sha}..${target}` : target;
  const totalCommits = target === null
    ? 0
    : Number.parseInt(runGit(root, ["rev-list", "--count", range, "--"]).trim(), 10);
  const expectedShas = target === null
    ? []
    : runGit(root, [
      "rev-list",
      `--skip=${skip}`,
      `--max-count=${commitLimit}`,
      range,
      "--"
    ]).split(/\r?\n/).map(normalizeSha).filter(Boolean);
  const log = expectedShas.length === 0
    ? []
    : parseLog(runGit(root, [
      "log",
      "--no-decorate",
      `--skip=${skip}`,
      `--max-count=${commitLimit}`,
      "--format=%H%x1f%P%x1f%aI%x1f%s%x1e",
      range,
      "--"
    ]), expectedShas);
  const commits = log.map((commit) => enrichCommit(
    root,
    commit,
    Math.max(1, Math.min(2000, max_paths))
  ));
  const processedThrough = Math.min(totalCommits, skip + commits.length);
  const remainingCommits = Math.max(0, totalCommits - processedThrough);
  const nextCursor = remainingCommits > 0
    ? JSON.stringify({
        schema: "agoragentic.memory.git-cursor.v1",
        base: cursor.usable ? since_sha : null,
        target,
        skip: processedThrough
      })
    : target;

  const snapshot = {
    schema: "agoragentic.memory.git-snapshot.v1",
    observed_at: new Date(observed_at).toISOString(),
    repository_root: root,
    branch,
    detached: branch === null && head !== null,
    head,
    status,
    commits,
    branches: listBranches(root, Math.max(1, Math.min(500, max_branches))),
    worktrees: listWorktrees(root, Math.max(1, Math.min(100, max_worktrees))),
    reflog_signals: listReflogSignals(root, Math.max(1, Math.min(100, max_reflog))),
    cursor: {
      requested: since_sha,
      used: cursor.usable ? since_sha : null,
      fallback_reason: cursor.reason,
      target,
      skip,
      total_commits: totalCommits,
      processed_through: processedThrough,
      remaining_commits: remainingCommits,
      truncated: remainingCommits > 0,
      next: nextCursor
    }
  };
  return {
    ...snapshot,
    source_digest: `sha256:${hashCanonical(snapshot)}`
  };
}

function repositoryIdentity(root) {
  const resolved = resolveRepository(root);
  const commonDir = runGit(resolved, ["rev-parse", "--git-common-dir"]).trim();
  const absoluteCommonDir = fs.realpathSync.native(path.resolve(resolved, commonDir));
  const identityPath = (value) => (
    process.platform === "win32" ? value.toLowerCase() : value
  );
  return {
    root: resolved,
    git_common_dir: absoluteCommonDir,
    identity_digest: `sha256:${hashCanonical({
      root: identityPath(resolved),
      git_common_dir: identityPath(absoluteCommonDir)
    })}`
  };
}

module.exports = {
  captureGitSnapshot,
  repositoryIdentity,
  resolveRepository,
  runGit
};
