'use strict';

const { fail } = require('../lib/errors.cjs');

const MEMORY_STATES = Object.freeze([
  'proposed',
  'open',
  'in_progress',
  'blocked',
  'candidate_done',
  'verified_done',
  'abandoned',
]);

const TRANSITIONS = Object.freeze({
  proposed: new Set(['open', 'abandoned']),
  open: new Set(['in_progress', 'blocked', 'candidate_done', 'abandoned']),
  in_progress: new Set(['open', 'blocked', 'candidate_done', 'abandoned']),
  blocked: new Set(['open', 'in_progress', 'candidate_done', 'abandoned']),
  candidate_done: new Set(['in_progress', 'blocked', 'verified_done', 'abandoned']),
  verified_done: new Set(),
  abandoned: new Set(),
});

function assertState(value) {
  if (!MEMORY_STATES.includes(value)) {
    fail('INVALID_MEMORY_STATE', `Unsupported memory state: ${value}.`);
  }
  return value;
}

function assertTransition(from, to) {
  assertState(from);
  assertState(to);
  if (from === to || !TRANSITIONS[from].has(to)) {
    fail('INVALID_STATE_TRANSITION', `Memory state cannot transition from ${from} to ${to}.`, {
      from,
      to,
    });
  }
}

module.exports = {
  MEMORY_STATES,
  TRANSITIONS,
  assertState,
  assertTransition,
};
