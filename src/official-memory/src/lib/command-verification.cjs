'use strict';

// Interpret observations only. This module never executes a command or reads output.
const EXIT_KEYS = ['exit_code', 'exitCode', 'code'];
const TERMINAL_STATUSES = new Set([
  'complete', 'completed', 'exited', 'finished', 'ok', 'passed', 'success', 'succeeded',
]);
const FAILURE_FLAGS = [
  'aborted', 'canceled', 'cancelled', 'is_error', 'isError', 'killed',
  'interrupted', 'timed_out', 'timedOut', 'timeout',
];
const NON_EXECUTING_FLAGS = new Set([
  '--help', '-h', '-?', '--version',
  '--collect-only', '--co', '--no-run', '--dry-run', '--dryrun',
  '--list', '--list-tests', '--listtests', '--listtestsonly', '-lt',
  '--showconfig', '--show-config', '--print-config',
  '--fixtures', '--fixtures-per-test', '--setup-plan',
  '--if-present', '--ignore-scripts', '--passwithnotests', '--pass-with-no-tests',
]);

function isRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function unknown(reason) {
  return { exitCode: null, authoritative: false, reason };
}

function inspectExitStatus(response) {
  if (!isRecord(response)) {
    // Kept as advisory telemetry for compatibility; never admissible evidence.
    if (typeof response === 'string') {
      const match = response.match(/(?:exit(?:ed)?(?:\s+with)?(?:\s+code)?|code)\s*[:=]?\s*(-?\d+)/i);
      if (match && Number.isSafeInteger(Number(match[1]))) {
        return { exitCode: Number(match[1]), authoritative: false, reason: 'text_only' };
      }
    }
    return unknown('missing_structured_exit');
  }

  const records = [response];
  if (Object.hasOwn(response, 'metadata') && response.metadata != null) {
    if (!isRecord(response.metadata)) return unknown('invalid_metadata');
    records.push(response.metadata);
  }

  const codes = [];
  for (const record of records) {
    for (const key of FAILURE_FLAGS) {
      if (Object.hasOwn(record, key) && record[key] !== false) {
        return unknown('interrupted_or_failed');
      }
    }
    for (const key of ['ok', 'success', 'exit_code_authoritative']) {
      if (Object.hasOwn(record, key) && record[key] !== true) {
        return unknown('unconfirmed_result');
      }
    }
    for (const [key, reason] of [['signal', 'terminated_by_signal'], ['error', 'process_error']]) {
      if (Object.hasOwn(record, key) && record[key] !== null) return unknown(reason);
    }
    for (const key of ['status', 'state']) {
      if (Object.hasOwn(record, key)) {
        if (typeof record[key] !== 'string' || !TERMINAL_STATUSES.has(record[key].toLowerCase())) {
          return unknown('nonterminal_or_unknown_status');
        }
      }
    }
    for (const key of (record === response ? EXIT_KEYS : ['exit_code', 'exitCode'])) {
      if (Object.hasOwn(record, key)) {
        if (!Number.isSafeInteger(record[key])) return unknown('invalid_exit_code');
        codes.push(record[key]);
      }
    }
  }
  if (codes.length === 0) return unknown('missing_structured_exit');
  if (codes.some((code) => code !== codes[0])) return unknown('conflicting_exit_codes');
  return { exitCode: codes[0], authoritative: true, reason: 'structured_exit' };
}

function hasNonExecutingTestFlag(command) {
  const tokens = String(command).trim().split(/\s+/)
    .map((token) => token.replace(/^["']|["']$/g, ''));
  const option = (token) => token.split(/[=:]/, 1)[0].toLowerCase();
  // This is a bounded classifier, not a shell parser or proof of test coverage.
  if (tokens.some((token) => token === '-V' || NON_EXECUTING_FLAGS.has(option(token)))) {
    return true;
  }
  if (/^node(?:\.exe)?$/i.test(tokens[0]) && tokens.includes('-v')) return true;
  return /^go(?:\.exe)?$/i.test(tokens[0]) && tokens.some((token) => /^-(?:c|list)(?:=|$)/.test(token));
}

function isDirectTestCommand(command) {
  const direct = String(command).trim();
  if (
    direct.length === 0 ||
    /[\r\n;&|`"'<>()[\]{}]/.test(direct) ||
    /\$\(|\$\{|(?:^|\s)#/.test(direct) ||
    hasNonExecutingTestFlag(direct)
  ) {
    return false;
  }
  return [
    /^(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:(?:run|run-script)\s+)?test(?::[A-Za-z0-9._-]+)?(?:\s+\S+)*$/i,
    /^node(?:\.exe)?\s+--test(?:\s+\S+)*$/i,
    /^pytest(?:\.exe)?(?:\s+\S+)*$/i,
    /^python(?:3(?:\.\d+)*)?(?:\.exe)?\s+-m\s+pytest(?:\s+\S+)*$/i,
    /^cargo(?:\.exe)?\s+test(?:\s+\S+)*$/i,
    /^go(?:\.exe)?\s+test(?:\s+\S+)*$/i,
    /^dotnet(?:\.exe)?\s+test(?:\s+\S+)*$/i,
  ].some((pattern) => pattern.test(direct));
}

module.exports = { hasNonExecutingTestFlag, inspectExitStatus, isDirectTestCommand };
