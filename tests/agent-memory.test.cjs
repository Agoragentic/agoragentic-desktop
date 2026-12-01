"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createAgentMemory } = require("../src/agent-memory.cjs");
const { createGithubRepoSource } = require("../src/github-repo-source.cjs");

test("GitHub Memory Agent selects offered repos, tracks bounded changes, and survives restart", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agoragentic-memory-agent-"));
  let state = {}; let revision = 1;
  const source = {
    list: async () => ({ account: { id: 7, login: "fixture-owner" }, repositories: [{ id: 11, fullName: "fixture-owner/launch-notes", private: true }, { id: 12, fullName: "fixture-owner/other", private: false }] }),
    activity: async ({ repoId, fullName, expectedAccount }) => { assert.equal(expectedAccount.id, 7); return { defaultBranch: "main", pushedAt: "2026-12-01T12:00:00Z", items: [{ id: revision, number: 1, title: fullName === "fixture-owner/launch-notes" ? "Review launch brief" : "Other note", state: "open", updatedAt: new Date().toISOString(), comments: 0, type: "pull-request", source: "https://github.com/" + fullName + "/pull/1" }] }; },
  };
  const make = (target = state) => createAgentMemory(root, { getState: () => target, updateState: (fn) => fn(target), githubSource: source });
  const first = make();
  const configured = await first.memoryRpc("configureGithub", { repositories: [{ id: 11, fullName: "fixture-owner/launch-notes" }] });
  assert.equal(configured.enabled, true); assert.equal(configured.repositories[0].fullName, "fixture-owner/launch-notes");
  revision = 2; const changed = await first.memoryRpc("refreshGithub"); assert.equal(changed.changes.length, 1); assert.match(changed.sources[0].url, /^https:\/\/github\.com\//);
  state = JSON.parse(JSON.stringify(state)); const restarted = make(state); const restored = await restarted.memoryRpc("snapshot"); assert.equal(restored.changes.length, 1); assert.equal(restored.account.login, "fixture-owner");
  source.activity = async () => { throw Error("account changed"); }; const revoked = await restarted.memoryRpc("refreshGithub"); assert.equal(revoked.status, "revoked"); assert.equal(revoked.repositories.length, 0);
  const forgotten = await restarted.memoryRpc("forget"); assert.equal(forgotten.status, "empty"); fs.rmSync(root, { recursive: true, force: true });
});

test("GitHub Memory Agent rejects repositories not offered by the connected account", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agoragentic-memory-agent-")); const state = {};
  const memory = createAgentMemory(root, { getState: () => state, updateState: (fn) => fn(state), githubSource: { list: async () => ({ account: { id: 7, login: "owner" }, repositories: [{ id: 1, fullName: "owner/real" }] }) } });
  await assert.rejects(memory.memoryRpc("configureGithub", { repositories: [{ id: 999, fullName: "owner/not-offered" }] }), /current GitHub account/); fs.rmSync(root, { recursive: true, force: true });
});

test("GitHub Memory Agent paginates repo selection and fences a refresh paused in flight", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agoragentic-memory-agent-")); const state = {}; let release; let started = false; let calls = 0;
  const source = {
    list: async ({ page }) => page === 1 ? { account: { id: 8, login: "owner" }, repositories: [{ id: 1, fullName: "owner/first" }], hasMore: true } : { account: { id: 8, login: "owner" }, repositories: [{ id: 2, fullName: "owner/second" }], hasMore: false },
    activity: async () => { calls++; if (calls > 1) { started = true; await new Promise((resolve) => { release = resolve; }); } return { defaultBranch: "main", pushedAt: null, items: [] }; },
  };
  const memory = createAgentMemory(root, { getState: () => state, updateState: (fn) => fn(state), githubSource: source });
  const configured = await memory.memoryRpc("configureGithub", { repositories: [{ id: 2, fullName: "owner/second" }] });
  assert.equal(configured.repositories[0].fullName, "owner/second");
  const refresh = memory.memoryRpc("refreshGithub"); while (!started) await new Promise((resolve) => setTimeout(resolve, 1));
  await memory.memoryRpc("setEnabled", { enabled: false }); release(); const result = await refresh; assert.equal(result.status, "paused"); assert.equal(result.enabled, false); fs.rmSync(root, { recursive: true, force: true });
});

test("GitHub Memory Agent consumes the real GitHub source list/activity contract", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agoragentic-memory-agent-")); const state = {};
  const github = createGithubRepoSource({ getToken: async () => "fixture-token", fetchImpl: async (url) => {
    let value;
    if (url.endsWith("/user")) value = { id: 9, login: "fixture" };
    else if (url.includes("user/repos")) value = [{ id: 42, full_name: "fixture/repo", private: true, html_url: "https://github.com/fixture/repo" }];
    else if (url.endsWith("/issues?state=all&sort=updated&direction=desc&per_page=30")) value = [{ id: 100, number: 3, title: "Review launch brief", state: "open", updated_at: "2026-12-01T12:00:00Z", comments: 1, pull_request: { url: "https://api.github.com/repos/fixture/repo/pulls/3" } }];
    else value = { id: 42, full_name: "fixture/repo", private: true, html_url: "https://github.com/fixture/repo", default_branch: "main", pushed_at: "2026-12-01T12:00:00Z" };
    return { ok: true, status: 200, text: async () => JSON.stringify(value) };
  }});
  const memory = createAgentMemory(root, { getState: () => state, updateState: (fn) => fn(state), githubSource: github });
  const result = await memory.memoryRpc("configureGithub", { repositories: [{ id: 42, fullName: "fixture/repo" }] });
  assert.equal(result.account.id, 9); assert.equal(result.repositories[0].recent[0].source, "https://github.com/fixture/repo/pull/3"); assert.equal(result.repositories[0].recent[0].type, "pull-request"); fs.rmSync(root, { recursive: true, force: true });
});

test("GitHub Memory Agent distinguishes transient outage from revoked access", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agoragentic-memory-agent-"));
  const state = {};
  let failure = new Error("fetch failed");
  const source = {
    list: async () => ({ account: { id: 13, login: "fixture" }, repositories: [{ id: 31, fullName: "fixture/repo", private: false }] }),
    activity: async () => { if (failure) throw failure; return { defaultBranch: "main", pushedAt: null, items: [] }; },
  };
  const memory = createAgentMemory(root, { getState: () => state, updateState: (fn) => fn(state), githubSource: source });
  const offline = await memory.memoryRpc("configureGithub", { repositories: [{ id: 31, fullName: "fixture/repo" }] });
  assert.equal(offline.status, "offline");
  assert.equal(state.memoryAgent.status, "offline");
  failure = Error("GitHub returned HTTP 401. Check repository access and rate limits.");
  const revoked = await memory.memoryRpc("refreshGithub");
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.repositories.length, 0);
  failure = null;
  await memory.memoryRpc("configureGithub", { repositories: [{ id: 31, fullName: "fixture/repo" }] });
  failure = Error("GitHub returned HTTP 404. Check repository access and rate limits.");
  const missing = await memory.memoryRpc("refreshGithub");
  assert.equal(missing.status, "revoked");
  assert.equal(missing.repositories.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});
