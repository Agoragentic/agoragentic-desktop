'use strict';

const { deterministicId } = require('./canonical.cjs');
const { fail } = require('./errors.cjs');
const { redactString } = require('./redaction.cjs');

const SCOPE_KEYS = new Set(['project_id', 'projectId', 'repo_id', 'repoId']);

function normalizeScopePart(value, label) {
  if (typeof value !== 'string') {
    fail('INVALID_SCOPE', `${label} must be a string.`);
  }
  const original = value.normalize('NFC').trim().replace(/\\/g, '/');
  const normalized = redactString(original);
  if (normalized !== original) {
    fail('SENSITIVE_SCOPE_ID', `${label} must not contain a credential or secret token.`);
  }
  if (!normalized || normalized.length > 512 || /[\u0000-\u001f\u007f]/u.test(normalized)) {
    fail('INVALID_SCOPE', `${label} must be 1-512 visible characters.`);
  }
  return normalized;
}

function normalizeProjectId(value) {
  return normalizeScopePart(value, 'project_id');
}

function normalizeRepoId(value) {
  return normalizeScopePart(value, 'repo_id');
}

function normalizeScope(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_SCOPE', 'scope must be an object with project_id and repo_id.');
  }
  for (const key of Object.keys(input)) {
    if (!SCOPE_KEYS.has(key)) {
      fail('INVALID_SCOPE', `Unknown scope field: ${key}.`);
    }
  }

  const snakeProject =
    input.project_id === undefined ? null : normalizeProjectId(input.project_id);
  const camelProject =
    input.projectId === undefined ? null : normalizeProjectId(input.projectId);
  const snakeRepo = input.repo_id === undefined ? null : normalizeRepoId(input.repo_id);
  const camelRepo = input.repoId === undefined ? null : normalizeRepoId(input.repoId);
  if (snakeProject && camelProject && snakeProject !== camelProject) {
    fail('AMBIGUOUS_SCOPE', 'project_id and projectId must identify the same project.');
  }
  if (snakeRepo && camelRepo && snakeRepo !== camelRepo) {
    fail('AMBIGUOUS_SCOPE', 'repo_id and repoId must identify the same repository.');
  }
  const projectId = snakeProject ?? camelProject;
  const repoId = snakeRepo ?? camelRepo;
  if (!projectId || !repoId) {
    fail('INVALID_SCOPE', 'scope requires project_id and repo_id.');
  }
  const scope = {
    project_id: projectId,
    repo_id: repoId,
  };

  return {
    ...scope,
    scope_key: deterministicId('scope', scope, 40),
  };
}

module.exports = {
  normalizeProjectId,
  normalizeRepoId,
  normalizeScope,
  normalizeScopePart,
};
