'use strict';

const { stableStringify } = require('./canonical.cjs');
const { fail } = require('./errors.cjs');
const { redactString } = require('./redaction.cjs');

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID_INPUT', `${label} must be a plain object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail('INVALID_INPUT', `${label} must be a plain object.`);
  }
}

function assertKnownKeys(value, allowed, label) {
  assertPlainObject(value, label);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail('UNKNOWN_FIELD', `Unknown ${label} field: ${key}.`);
    }
  }
}

function requireString(value, label, { min = 1, max = 1024, pattern } = {}) {
  if (typeof value !== 'string') {
    fail('INVALID_INPUT', `${label} must be a string.`);
  }
  const normalized = value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (normalized.length < min || normalized.length > max) {
    fail('INVALID_INPUT', `${label} must be ${min}-${max} characters.`);
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(normalized)) {
    fail('INVALID_INPUT', `${label} contains forbidden control characters.`);
  }
  if (pattern && !pattern.test(normalized)) {
    fail('INVALID_INPUT', `${label} has an invalid format.`);
  }
  return normalized;
}

function optionalString(value, label, options = {}) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  return requireString(value, label, options);
}

function requireIsoDate(value, label) {
  const normalized = requireString(value, label, { max: 64 });
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(
      normalized,
    )
  ) {
    fail('INVALID_INPUT', `${label} must be an RFC 3339 date-time.`);
  }
  const milliseconds = Date.parse(normalized);
  if (!Number.isFinite(milliseconds)) {
    fail('INVALID_INPUT', `${label} must be a valid RFC 3339 date-time.`);
  }
  return new Date(milliseconds).toISOString();
}

function requireRequestId(value) {
  const requestId = requireString(value, 'request_id', {
    max: 128,
    pattern: /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/,
  });
  if (redactString(requestId) !== requestId) {
    fail('SENSITIVE_REQUEST_ID', 'request_id must not contain a credential or secret token.');
  }
  return requestId;
}

function requireJsonSize(value, label, maxBytes) {
  const bytes = Buffer.byteLength(stableStringify(value), 'utf8');
  if (bytes > maxBytes) {
    fail('INPUT_TOO_LARGE', `${label} exceeds ${maxBytes} bytes.`);
  }
  return value;
}

function normalizeLimit(value, fallback = 50, maximum = 200) {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    fail('INVALID_INPUT', `limit must be an integer from 1 to ${maximum}.`);
  }
  return value;
}

module.exports = {
  assertKnownKeys,
  assertPlainObject,
  normalizeLimit,
  optionalString,
  requireIsoDate,
  requireJsonSize,
  requireRequestId,
  requireString,
};
