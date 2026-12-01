'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./errors.cjs');

const OWNER_DIRECTORY_MODE = 0o700;
const OWNER_FILE_MODE = 0o600;
const SQLITE_SIDECAR_SUFFIXES = Object.freeze(['', '-wal', '-shm', '-journal']);

function isPosix() {
  return process.platform !== 'win32';
}

function failPermissions(kind, error) {
  fail(
    'PRIVATE_PATH_PERMISSIONS',
    `Unable to enforce owner-only permissions on the private ${kind}.`,
    { cause: error?.code || 'UNKNOWN' },
  );
}

function verifyMode(target, expected, kind) {
  if (!isPosix()) return;
  const actual = fs.statSync(target).mode & 0o777;
  if (actual !== expected) {
    fail(
      'PRIVATE_PATH_PERMISSIONS',
      `The private ${kind} is not restricted to its owner.`,
      { expected_mode: expected.toString(8), actual_mode: actual.toString(8) },
    );
  }
}

function hardenOwnerOnlyDirectory(target) {
  const requested = path.resolve(target);
  fs.mkdirSync(requested, { recursive: true, mode: OWNER_DIRECTORY_MODE });
  const resolved = fs.realpathSync.native(requested);
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    fail('UNSAFE_PRIVATE_PATH', 'The private data path must resolve to a directory.');
  }
  if (isPosix()) {
    try {
      fs.chmodSync(resolved, OWNER_DIRECTORY_MODE);
      verifyMode(resolved, OWNER_DIRECTORY_MODE, 'data directory');
    } catch (error) {
      if (error?.code === 'PRIVATE_PATH_PERMISSIONS') throw error;
      failPermissions('data directory', error);
    }
  }
  return resolved;
}

function assertRegularFile(target, kind) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail('UNSAFE_PRIVATE_PATH', `The private ${kind} must be a regular file, not a link or device.`);
  }
}

function hardenOwnerOnlyFileIfExists(target, kind = 'file') {
  try {
    assertRegularFile(target, kind);
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
  if (isPosix()) {
    try {
      fs.chmodSync(target, OWNER_FILE_MODE);
      verifyMode(target, OWNER_FILE_MODE, kind);
    } catch (error) {
      if (error?.code === 'ENOENT') return false;
      if (error?.code === 'PRIVATE_PATH_PERMISSIONS') throw error;
      failPermissions(kind, error);
    }
  }
  return true;
}

function prepareOwnerOnlyFile(target, kind = 'file') {
  const requested = path.resolve(target);
  const directory = hardenOwnerOnlyDirectory(path.dirname(requested));
  const resolved = path.join(directory, path.basename(requested));
  let descriptor;
  try {
    descriptor = fs.openSync(resolved, 'wx', OWNER_FILE_MODE);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    assertRegularFile(resolved, kind);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  hardenOwnerOnlyFileIfExists(resolved, kind);
  return resolved;
}

function hardenSqliteArtifacts(databasePath) {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
    hardenOwnerOnlyFileIfExists(`${databasePath}${suffix}`, 'SQLite ledger file');
  }
}

module.exports = {
  OWNER_DIRECTORY_MODE,
  OWNER_FILE_MODE,
  hardenOwnerOnlyDirectory,
  hardenOwnerOnlyFileIfExists,
  hardenSqliteArtifacts,
  prepareOwnerOnlyFile,
};
