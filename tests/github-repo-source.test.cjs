"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createGithubRepoSource } = require("../src/github-repo-source.cjs");
function response(value, status = 200) { return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(value) }; }
test("lists stable authenticated repositories and pins account identity", async () => {
  const calls = [];
  const api = createGithubRepoSource({ getToken: async () => "github-token-123", fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/user")) return response({ id: 7, login: "octo" });
    return response([{ id: 42, full_name: "octo/project", html_url: "https://github.com/octo/project", default_branch: "main" }]);
  }});
  const result = await api.list({ perPage: 10 });
  assert.equal(result.account.login, "octo"); assert.equal(result.repositories[0].id, 42); assert.match(calls[1].url, /per_page=10&page=1/); assert.equal(calls[1].options.headers.Authorization, "Bearer github-token-123");
});
test("inspects blockers with source links and reports no-signal", async () => {
  const api = createGithubRepoSource({ getToken: async () => "github-token-123", expectedAccount: { id: 7, login: "octo" }, fetchImpl: async url => {
    if (url.endsWith("/user")) return response({ id: 7, login: "octo" });
    if (url.endsWith("/issues?state=open&per_page=50")) return response([{ id: 1, number: 3, title: "Blocked by API review", body: "", html_url: "https://github.com/octo/project/issues/3", labels: [{ name: "blocked" }] }]);
    if (url.endsWith("/pulls?state=open&per_page=50")) return response([]);
    return response({ id: 42, full_name: "octo/project", html_url: "https://github.com/octo/project", default_branch: "main" });
  }});
  const blocked = await api.inspect({ id: 42, owner: "octo", name: "project" });
  assert.equal(blocked.blocked, true); assert.equal(blocked.findings[0].source.ref, "https://github.com/octo/project/issues/3");
  const clear = createGithubRepoSource({ getToken: async () => "github-token-123", fetchImpl: async url => {
    if (url.endsWith("/user")) return response({ id: 7, login: "octo" });
    if (url.includes("/issues?")) return response([{ id: 1, number: 2, title: "Normal work", body: "", html_url: "https://github.com/octo/project/issues/2", labels: [] }]);
    if (url.includes("/pulls?")) return response([]);
    return response({ id: 42, full_name: "octo/project", html_url: "https://github.com/octo/project", default_branch: "main" });
  }});
  const result = await clear.inspect({ id: 42, owner: "octo", name: "project" });
  assert.equal(result.blocked, false); assert.match(result.summary, /No explicit blocker/); assert.equal(result.complete, false);
});
test("rejects identity changes and malformed selected repositories", async () => {
  const api = createGithubRepoSource({ getToken: async () => "github-token-123", expectedAccount: { id: 7, login: "octo" }, fetchImpl: async url => url.endsWith("/user") ? response({ id: 8, login: "other" }) : response([]) });
  await assert.rejects(() => api.list(), /account changed/); await assert.rejects(() => api.inspect({ id: 0, owner: "octo", name: "project" }), /repository id/);
});
test("does not classify a negated blocker sentence as blocked", () => {
  const { isBlocked } = require("../src/github-repo-source.cjs");
  assert.equal(isBlocked({ title: "Normal work", body: "This is not blocked and is ready to merge.", labels: [] }), false);
  assert.equal(isBlocked({ title: "Waiting on API approval", body: "", labels: [] }), true);
  assert.equal(isBlocked({ title: "Dependency", body: "", labels: [], issue_dependencies_summary: { blocked_by: 1, total_blocked_by: 2 } }), true);
});
test("uses OAuth token when native accounts are not linked to CLI", async () => {
  let tokenReads = 0, nativeReads = 0;
  const api = createGithubRepoSource({
    getToken: async () => { tokenReads++; return "device-token-123"; },
    nativeAccounts: { cliLinked: () => false, githubApi: async () => { nativeReads++; throw new Error("CLI must not be used"); } },
    fetchImpl: async (url) => url.endsWith("/user") ? response({ id: 7, login: "octo" }) : response([])
  });
  const result = await api.list({ perPage: 1 });
  assert.equal(result.account.login, "octo"); assert.equal(tokenReads, 1); assert.equal(nativeReads, 0);
});
test("uses bounded pull-request merge evidence", async () => {
  const api = createGithubRepoSource({ getToken: async () => "github-token-123", fetchImpl: async url => {
    if (url.endsWith("/user")) return response({ id: 7, login: "octo" });
    if (url.includes("/issues?")) return response([]);
    if (url.endsWith("/pulls?state=open&per_page=50")) return response([{ number: 4, title: "Ready", body: "", html_url: "https://github.com/octo/project/pull/4", draft: false }]);
    if (url.endsWith("/pulls/4")) return response({ number: 4, mergeable_state: "blocked", mergeable: false });
    return response({ id: 42, full_name: "octo/project", html_url: "https://github.com/octo/project", default_branch: "main" });
  }});
  const result = await api.inspect({ id: 42, fullName: "octo/project" });
  assert.equal(result.findings[0].reason, "GitHub reports merge conflicts.");
  assert.match(result.coverage, /6 non-draft/);
});


test("historical dependencies, negative text and templates do not flag an item",()=>{
  const {isBlocked}=require("../src/github-repo-source.cjs");
  assert.equal(isBlocked({title:"Blocked until design review"}),true);
  assert.equal(isBlocked({body:"Status: Blocked pending approval"}),true);
  for (const body of ["Not blocked by QA","Not blocked until release","We are not waiting on QA","Example: blocked by X","Blocked by <dependency>","Blocked by [link]","If this is blocked by a review, tag me."])
    assert.equal(isBlocked({body,issue_dependencies_summary:{blocked_by:0,total_blocked_by:3}}),false);
});
test("native transport accepts canonical PR details, rejects writes and path traversal",()=>{
  const {isGithubReadRoute}=require("../src/account-oauth.cjs");
  for(const route of ["user","repos/my/cool/pulls/13","user/repos?sort=updated&direction=desc&per_page=25&page=1000"])
    assert.equal(isGithubReadRoute(route),true);
  for(const route of ["repos/my/../pulls/13","repos/my/test/pulls/13/merge","repos/my/test/pulls/13?state=closed","https://example.org"])
    assert.equal(isGithubReadRoute(route),false);
});
test("malformed GitHub collection cannot masquerade as an empty scan",async()=>{
  const api=createGithubRepoSource({getToken:async()=>"fixture",fetchImpl:async url=>{
    if(url.endsWith("/user"))return response({id:7,login:"dev"});
    if(url.includes("/issues?"))return response({error:"wrong shape"});
    if(url.includes("/pulls?"))return response([]);
    return response({id:4,full_name:"dev/repo",html_url:"https://github.com/dev/repo"});
  }});
  await assert.rejects(api.inspect({id:4,fullName:"dev/repo"}),/incomplete/);
});
