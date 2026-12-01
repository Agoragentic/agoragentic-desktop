'use strict';

const { createHash } = require('node:crypto');
const { fail } = require('./errors.cjs');

function canonicalize(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      fail('INVALID_JSON_VALUE', 'Canonical values cannot contain non-finite numbers.');
    }
    return Object.is(value, -0) ? 0 : value;
  }

  if (typeof value === 'bigint') {
    fail('INVALID_JSON_VALUE', 'Canonical values cannot contain bigint values.');
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      fail('CYCLIC_VALUE', 'Canonical values cannot contain cycles.');
    }
    seen.add(value);
    const result = value.map((item) => {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
        return null;
      }
      return canonicalize(item, seen);
    });
    seen.delete(value);
    return result;
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      fail('CYCLIC_VALUE', 'Canonical values cannot contain cycles.');
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      fail('INVALID_JSON_VALUE', 'Canonical objects must be plain JSON objects.');
    }

    seen.add(value);
    const result = {};
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
        continue;
      }
      result[key] = canonicalize(item, seen);
    }
    seen.delete(value);
    return result;
  }

  fail('INVALID_JSON_VALUE', `Unsupported canonical value type: ${typeof value}.`);
}

function stableStringify(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function hashCanonical(value) {
  return sha256(stableStringify(value));
}

function deterministicId(prefix, value, length = 32) {
  return `${prefix}_${hashCanonical(value).slice(0, length)}`;
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  return JSON.parse(value);
}

module.exports = {
  canonicalize,
  deterministicId,
  hashCanonical,
  parseJson,
  sha256,
  stableStringify,
};
