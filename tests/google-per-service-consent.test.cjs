const assert = require("node:assert/strict");
const http = require("node:http");
const { test } = require("node:test");
const { createAccountOAuth, ENDPOINTS } = require("../src/account-oauth.cjs");

function fixture(t, token = {}) {
  let state = { accounts: {} };
  const opened = [];
  const fetchImpl = async (url, options = {}) => {
    const body = url === ENDPOINTS.google.user
      ? { sub: "person", email: "person@example.test" }
      : { access_token: options.body.get("code") || "refreshed", expires_in: 3600, ...token };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const h = {
    opened,
    getState: () => state,
    updateState: fn => { const next = structuredClone(state); fn(next); state = next; },
    fetchImpl,
    openExternal: async url => opened.push(url),
  };
  const oauth = createAccountOAuth({ ...h, cli: null, env: {}, build: { googleClientId: "synthetic" },
    encrypt: value => `enc:${value}`, decrypt: value => value.slice(4) });
  t.after(oauth.close);
  const complete = code => new Promise((resolve, reject) => {
    const auth = new URL(opened.at(-1));
    const callback = new URL(auth.searchParams.get("redirect_uri"));
    callback.search = new URLSearchParams({ code, state: auth.searchParams.get("state") });
    http.get(callback, response => { response.resume(); response.on("end", () => resolve(auth)); }).on("error", reject);
  });
  return { oauth, h, complete };
}

test("Google connects one explicitly selected service and reports granted services", async t => {
  const f = fixture(t);
  await f.oauth.rpc("connect", { provider: "google", googleService: "gmail" });
  const auth = await f.complete("gmail");
  assert.deepEqual(auth.searchParams.get("scope").split(" ").sort(), ["email", "openid", "https://www.googleapis.com/auth/gmail.readonly"].sort());
  assert.deepEqual((await f.oauth.rpc("status", { provider: "google" })).googleServices, ["gmail"]);
});

test("Calendar uses the narrow events read scope and reauthorizing another service preserves prior read access", async t => {
  const f = fixture(t);
  await f.oauth.rpc("connect", { provider: "google", googleService: "googlecalendar" });
  const first = await f.complete("calendar");
  assert.ok(first.searchParams.get("scope").includes("https://www.googleapis.com/auth/calendar.events.readonly"));
  await f.oauth.rpc("connect", { provider: "google", googleService: "gmail" });
  const second = await f.complete("gmail");
  const scopes = second.searchParams.get("scope").split(" ");
  assert.ok(scopes.includes("https://www.googleapis.com/auth/calendar.events.readonly"));
  assert.ok(scopes.includes("https://www.googleapis.com/auth/gmail.readonly"));
  assert.ok(!scopes.includes("https://www.googleapis.com/auth/gmail.send"));
});

test("Drive is explicit and old write or content scopes never enter the current grant", async t => {
  const f = fixture(t, { scope: "openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive.metadata.readonly https://www.googleapis.com/auth/drive.readonly" });
  await f.oauth.rpc("connect", { provider: "google", googleService: "googledrive" });
  const auth = await f.complete("drive");
  assert.ok(auth.searchParams.get("scope").includes("drive.metadata.readonly"));
  const grant = await f.oauth.acquireGoogleGrant();
  assert.ok(grant.scopes.includes("https://www.googleapis.com/auth/drive.metadata.readonly"));
  assert.ok(!grant.scopes.includes("https://www.googleapis.com/auth/gmail.send"));
  assert.ok(!grant.scopes.includes("https://www.googleapis.com/auth/drive.readonly"));
});

test("Unqualified and legacy Google connect calls fail closed", async t => {
  const f = fixture(t);
  await assert.rejects(f.oauth.rpc("connect", { provider: "google" }), /Choose one Google service/);
  await assert.rejects(f.oauth.rpc("connect", { provider: "google", driveReadAccess: true }), /Use googleService/);
  assert.equal(f.h.opened.length, 0);
});

test("an explicit partial grant only enables the approved service, even after restart", async t => {
  const url = "https://www.googleapis.com/auth/";
  const token = { scope: "openid " + url + "userinfo.email " + url + "gmail.readonly" };
  const { oauth, h, complete } = fixture(t, token);
  const google = { provider: "google" };
  await oauth.rpc("connect", { ...google, googleService: "gmail" });
  await complete("one");
  await oauth.rpc("connect", { ...google, googleService: "googlecalendar" });
  const consent = await complete("two");
  assert.match(consent.searchParams.get("scope"), /calendar\.events\.readonly/);
  assert.deepEqual((await oauth.rpc("status", google)).googleServices, ["gmail"]);
  assert.ok(h.getState().accounts.google.scopes.includes("email"));
  const other = createAccountOAuth({ ...h, cli: null, env: {}, build: { googleClientId: "different" } });
  t.after(other.close);
  assert.deepEqual((await other.rpc("status", google)).googleServices, []);
  await other.rpc("connect", { ...google, googleService: "googlecalendar" });
  assert.doesNotMatch(new URL(h.opened.at(-1)).searchParams.get("scope"), /gmail/);
  await other.rpc("cancel", google);
});

test("existing Calendar access survives an unchanged legacy refresh and narrows on new consent", async t => {
  const legacy = "https://www.googleapis.com/auth/calendar.readonly";
  const { oauth, h, complete } = fixture(t, { refresh_token: "synthetic" });
  const google = { provider: "google" };
  await oauth.rpc("connect", { ...google, googleService: "googlecalendar" });
  await complete("initial");
  h.updateState(s => Object.assign(s.accounts.google, { scopes: [legacy], expiresAt: 1 }));
  assert.deepEqual((await oauth.acquireGoogleGrant()).scopes, [legacy]);
  await oauth.rpc("connect", { ...google, googleService: "gmail" });
  const next = (await complete("new")).searchParams.get("scope").split(" ");
  assert.ok(!next.includes(legacy));
  assert.ok(next.includes("https://www.googleapis.com/auth/calendar.events.readonly"));
});
