"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const asar = require("@electron/asar");
const { verifyPublisherOAuth } = require("../src/release-oauth.cjs");
const { createAccountOAuth, ENDPOINTS } = require("../src/account-oauth.cjs");
const { createGoogleWorkspaceMcp } = require("../src/google-workspace-mcp.cjs");
const { createGoogleWorkspaceViewer } = require("../src/google-workspace-viewer.cjs");

const fixture = {
  PUBLISH: "true",
  DESKTOP_GOOGLE_CLIENT_ID: "123-fixture.apps.googleusercontent.com",
  DESKTOP_GOOGLE_CLIENT_SECRET: "synthetic-desktop-parameter",
};
const project = path.resolve(__dirname, "..");

function stage(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-google-publisher-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "stage");
  for (const name of ["scripts/configure-release.cjs", "src/release-oauth.cjs", "package.json"]) {
    const dest = path.join(root, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(project, name), dest);
  }
  const pkg = path.join(root, "package.json");
  const read = () => JSON.parse(fs.readFileSync(pkg, "utf8"));
  assert.ok(!read().agoragentic.oauth.googleClientId && !read().agoragentic.oauth.googleClientSecret);
  function configure(input) {
    const env = { DESKTOP_APPLE_TEAM: "TESTTEAM00", ...input };
    for (const key of ["SystemRoot", "TMP", "TEMP", "TMPDIR"]) if (process.env[key]) env[key] = process.env[key];
    return spawnSync(process.execPath, ["scripts/configure-release.cjs"], {
      cwd: root, env, encoding: "utf8", timeout: 30000, windowsHide: true,
    });
  }
  return { tmp, root, configure, read };
}

test("stable release stops before writing if either or both publisher inputs are absent", t => {
  const { read, configure } = stage(t);
  const original = read();
  verifyPublisherOAuth(original, original, {});
  assert.throws(() => verifyPublisherOAuth(original, original, fixture), /missing/);
  for (const input of [{}, { ...fixture, DESKTOP_GOOGLE_CLIENT_SECRET: "" },
    { ...fixture, DESKTOP_GOOGLE_CLIENT_ID: "" }, { ...fixture, DESKTOP_GOOGLE_CLIENT_SECRET: "not valid" }]) {
    const cmd = configure(input);
    assert.equal(cmd.status, 1);
    assert.match(cmd.stderr, /Stable release requires|together/);
    assert.ok(!cmd.stderr.includes(fixture.DESKTOP_GOOGLE_CLIENT_SECRET));
    assert.deepEqual(read(), original);
  }
});

test("release configuration reaches ASAR, OAuth loopback, read-only Gmail and Calendar, restart and disconnect", async t => {
  const { tmp, root, configure, read } = stage(t);
  const cmd = configure(fixture);
  assert.equal(cmd.status, 0, cmd.stderr);
  assert.ok(!(cmd.stdout + cmd.stderr).includes(fixture.DESKTOP_GOOGLE_CLIENT_SECRET));
  const file = path.join(tmp, "app.asar");
  await asar.createPackage(root, file);
  const pkg = JSON.parse(asar.extractFile(file, "package.json"));
  verifyPublisherOAuth(read(), pkg, fixture);
  for (const key of ["googleClientId", "googleClientSecret"]) {
    const changed = structuredClone(pkg);
    delete changed.agoragentic.oauth[key];
    assert.throws(() => verifyPublisherOAuth(read(), changed, fixture), /Packaged Google/);
  }
  assert.throws(() => verifyPublisherOAuth(pkg, pkg, { ...fixture, DESKTOP_GOOGLE_CLIENT_SECRET: "other" }), /release inputs/);

  let url, revoked = false;
  const state = { accounts: {} };
  const calls = [];
  const provider = "google";
  const mock = async (endpoint, request) => {
    if (endpoint === ENDPOINTS.google.token) {
      const body = new URLSearchParams(request.body);
      assert.equal(body.get("client_id"), fixture.DESKTOP_GOOGLE_CLIENT_ID);
      assert.equal(body.get("client_secret"), fixture.DESKTOP_GOOGLE_CLIENT_SECRET);
      assert.equal(body.get("code"), "synthetic");
      assert.equal(crypto.createHash("sha256").update(body.get("code_verifier")).digest("base64url"),
        url.searchParams.get("code_challenge"));
      return Response.json({ access_token: "synthetic", expires_in: 3600, scope: url.searchParams.get("scope") });
    }
    if (endpoint === ENDPOINTS.google.user) return Response.json({ sub: "fake", email: "test@example.invalid" });
    if (endpoint === ENDPOINTS.google.revoke) { revoked = true; return Response.json({}); }
    const body = JSON.parse(request.body);
    const name = body.params.name;
    const service = { search_threads: "gmail", list_events: "calendar" }[name];
    assert.ok(service);
    assert.equal(endpoint, "https://" + service + "mcp.googleapis.com/mcp/v1");
    assert.equal(request.headers["Mcp-Name"], name);
    assert.equal(request.headers["Mcp-Method"], "tools/call");
    assert.equal(body.method, "tools/call");
    calls.push(name);
    const data = service === "gmail"
      ? { threads: [{ id: "thread", messages: [{ subject: "Example mail" }] }] }
      : { events: [{ id: "event", summary: "Example meeting" }] };
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { resultType: "complete", structuredContent: data } });
  };
  function launch() {
    const account = createAccountOAuth({
      getState: () => state, updateState: fn => fn(state), build: pkg.agoragentic.oauth,
      env: {}, cli: null, openExternal: async value => { url = new URL(value); }, fetchImpl: mock,
    });
    const transport = createGoogleWorkspaceMcp({ acquireGrant: account.acquireGoogleGrant,
      isGrantCurrent: account.isGoogleGrantCurrent, fetchImpl: mock, clientVersion: pkg.version });
    const viewer = createGoogleWorkspaceViewer({ transport, acquireGrant: account.acquireGoogleGrant });
    const close = () => { viewer.close(); account.close(); };
    t.after(close);
    return { account, viewer, close };
  }
  const first = launch();
  assert.equal((await first.account.rpc("status", { provider })).status, "ready");
  async function authorize(googleService, expected) {
    await first.account.rpc("connect", { provider, googleService });
    assert.equal(url.origin + url.pathname, ENDPOINTS.google.authorize);
    assert.equal(url.searchParams.get("client_id"), fixture.DESKTOP_GOOGLE_CLIENT_ID);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.deepEqual(url.searchParams.get("scope").split(" ").sort(), [
      "openid", "email", ...expected.map(s => "https://www.googleapis.com/auth/" + s),
    ].sort());
    const callback = new URL(url.searchParams.get("redirect_uri"));
    assert.match(callback.href, /^http:\/\/127\.0\.0\.1:\d+\/oauth\/google\/callback$/);
    callback.search = new URLSearchParams({ state: url.searchParams.get("state"), code: "synthetic" });
    const reply = await fetch(callback, { redirect: "error", signal: AbortSignal.timeout(5000) });
    assert.equal(reply.status, 200); await reply.text();
  }
  await authorize("gmail", ["gmail.readonly"]);
  const mailOnly = await first.viewer.rpc("start");
  assert.deepEqual(mailOnly.googleServices, ["gmail"]);
  await assert.rejects(first.viewer.rpc("call", { id: mailOnly.id, operation: "calendar.list" }), /Connect this Google service/);
  await authorize("googlecalendar", ["gmail.readonly", "calendar.events.readonly"]);
  await assert.rejects(first.viewer.rpc("call", { id: mailOnly.id, operation: "gmail.search" }), /closed/);

  async function exercise({ account, viewer }) {
    assert.equal((await account.rpc("status", { provider })).connected, true);
    const { id } = await viewer.rpc("start");
    const call = (operation, input) => viewer.rpc("call", { id, operation, input });
    const mail = await call("gmail.search", { query: "in:inbox" });
    assert.equal(mail.data.threads[0].messages[0].subject, "Example mail");
    const events = await call("calendar.list", { startTime: "2026-01-01T00:00:00Z", endTime: "2026-01-02T00:00:00Z" });
    assert.equal(events.data.events[0].title, "Example meeting");
    await assert.rejects(call("gmail.reply", {}), /read-only/);
    assert.doesNotMatch(JSON.stringify(state), /Example mail|Example meeting/);
    return call;
  }
  await exercise(first);
  first.close();
  const second = launch();
  const call = await exercise(second);
  assert.deepEqual(calls, ["search_threads", "list_events", "search_threads", "list_events"]);
  const status = await second.account.rpc("disconnect", { provider });
  assert.equal(status.connected, false);
  assert.equal(revoked, true);
  await assert.rejects(call("gmail.search", {}), /closed/);
});
