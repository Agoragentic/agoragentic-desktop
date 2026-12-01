'use strict';

class LedgerError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'LedgerError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

function fail(code, message, details) {
  throw new LedgerError(code, message, details);
}

module.exports = {
  LedgerError,
  fail,
};
