'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./errors.cjs');
const { requireString } = require('./validation.cjs');

function isWithin(root, candidate, allowRoot = true) {
  const relative = path.relative(root, candidate);
  if (relative === '') {
    return allowRoot;
  }
  return !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

function normalizeRepoRoot(repoRoot, { mustExist = true, realpath = true } = {}) {
  const input = requireString(repoRoot, 'repoRoot', { max: 4096 });
  let resolved = path.resolve(input);

  if (mustExist) {
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      fail('REPO_ROOT_NOT_FOUND', `Repository root does not exist: ${resolved}.`);
    }
    if (!stat.isDirectory()) {
      fail('INVALID_REPO_ROOT', `Repository root is not a directory: ${resolved}.`);
    }
  }

  if (realpath && fs.existsSync(resolved)) {
    resolved = fs.realpathSync.native(resolved);
  }
  return path.normalize(resolved);
}

function resolvePathWithinRepo(
  repoRoot,
  candidatePath,
  { mustExist = false, allowRoot = false, realpath = mustExist } = {},
) {
  const root = normalizeRepoRoot(repoRoot, { mustExist: true, realpath: true });
  const candidate = requireString(candidatePath, 'candidatePath', { max: 4096 });
  let resolved = path.resolve(root, candidate);

  if (!isWithin(root, resolved, allowRoot)) {
    fail('PATH_OUTSIDE_REPO', 'Path must remain within the repository root.');
  }

  if (mustExist && !fs.existsSync(resolved)) {
    fail('PATH_NOT_FOUND', `Path does not exist: ${resolved}.`);
  }

  if (realpath && fs.existsSync(resolved)) {
    resolved = fs.realpathSync.native(resolved);
    if (!isWithin(root, resolved, allowRoot)) {
      fail('PATH_OUTSIDE_REPO', 'Resolved path escapes the repository root through a link.');
    }
  }

  return path.normalize(resolved);
}

function toRepoRelativePath(repoRoot, candidatePath, options = {}) {
  const root = normalizeRepoRoot(repoRoot, { mustExist: true, realpath: true });
  const resolved = resolvePathWithinRepo(root, candidatePath, {
    mustExist: options.mustExist ?? false,
    allowRoot: options.allowRoot ?? true,
    realpath: options.realpath ?? (options.mustExist ?? false),
  });
  const relative = path.relative(root, resolved);
  return (relative || '.').split(path.sep).join('/');
}

module.exports = {
  isWithin,
  normalizeRepoRoot,
  resolvePathWithinRepo,
  toRepoRelativePath,
};
