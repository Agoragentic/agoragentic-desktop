const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createAccountOAuth, ENDPOINTS } = require("../src/account-oauth.cjs");

function harness(routes, extras = {}) {
  let state = { accounts: {} };
  const opened = [];
  const fetchImpl = async (url, options = {}) => {
    const body = await routes(String(url), options);
    if (body instanceof Response) return body;
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
  return {
    opened,
    getState: () => state,
    updateState: (fn) => {
      const next = structuredClone(state);
      fn(next);
      state = next;
    },
    fetchImpl,
    openExternal: async (url) => {
      opened.push(url);
      await extras.openExternal?.(url);
    },
  };
}

test("configure encrypts secrets and status is keyed/redacted", async () => {
  const h = harness(() => ({}));
  const oauth = createAccountOAuth({
    ...h,
    encrypt: (value) => `enc:${value}`,
    decrypt: (value) => value.replace(/^enc:/, ""),
  });
  const result = await oauth.rpc("configure", {
    provider: "google",
    clientId: "cid",
    clientSecret: "secret",
  });
  assert.equal(result.status, "ready");
  assert.equal(h.getState().accounts.google.clientSecret, "enc:secret");
  assert.equal((await oauth.rpc("snapshot")).google.account, null);
});

const gmailRead = "https://www.googleapis.com/auth/gmail.readonly";
const driveRead = "https://www.googleapis.com/auth/drive.metadata.readonly";
const driveContentRead = "https://www.googleapis.com/auth/drive.readonly";
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function googleFixture(t, routes, oauthOptions = {}) {
  const invalidations = [];
  const h = harness(routes);
  const oauth = createAccountOAuth({
    ...h, cli: null, env: {}, build: { googleClientId: "synthetic-publisher" },
    encrypt: value => "enc:" + value,
    decrypt: value => value.slice(4),
    onGoogleGrantInvalidated: event => invalidations.push(event),
    ...oauthOptions,
  });
  t.after(oauth.close);
  function expire() {
    h.updateState(state => { state.accounts.google.expiresAt = 0; });
  }
  function callbackWith(params, expectedStatus = 200) {
    const auth = new URL(h.opened.at(-1));
    const callback = new URL(auth.searchParams.get("redirect_uri"));
    callback.search = new URLSearchParams({ ...params, state: auth.searchParams.get("state") });
    return new Promise((resolve, reject) => {
      http.get(callback, res => {
        res.resume();
        res.on("end", () => res.statusCode === expectedStatus ? resolve(auth) : reject(Error("Synthetic OAuth callback returned " + res.statusCode)));
      }).on("error", reject);
    });
  }
  const complete = code => callbackWith({ code });
  const decline = () => callbackWith({ error: "access_denied" }, 400);
  async function connect(code, options) {
    await oauth.rpc("connect", { provider: "google", ...options });
    return complete(code);
  }
  return { ...h, oauth, invalidations, expire, connect, complete, decline, callbackWith };
}

test("Google full Drive read scope requires this connection's explicit Boolean opt-in", async t => {
  const f = googleFixture(t, (url, init) => {
    if (url === ENDPOINTS.google.user) return { sub: "person" };
    const code = init.body.get("code");
    if (init.body.get("grant_type") === "refresh_token")
      return { access_token: "renewed", expires_in: 3600, scope: driveRead + " " + driveContentRead };
    return {
      access_token: code, refresh_token: "renew-" + code, expires_in: 3600,
      // Model a provider returning the older broad scope on a later normal connect.
      ...(code === "normal" ? { scope: driveRead + " " + driveContentRead } : {}),
    };
  });
  const scopes = auth => auth.searchParams.get("scope").split(" ");
  const defaultScopes = scopes(await f.connect("default"));
  assert.ok(defaultScopes.includes(driveRead));
  assert.ok(!defaultScopes.includes(driveContentRead));
  assert.deepEqual(scopes(await f.connect("false", { driveReadAccess: false })), defaultScopes);

  const optedIn = await f.connect("opt-in", { driveReadAccess: true });
  assert.deepEqual(scopes(optedIn), [...defaultScopes, driveContentRead].sort());
  const broad = await f.oauth.acquireGoogleGrant();
  assert.ok(broad.scopes.includes(driveContentRead));

  assert.deepEqual(scopes(await f.connect("normal")), defaultScopes);
  assert.equal(broad.signal.aborted, true);
  assert.deepEqual((await f.oauth.acquireGoogleGrant()).scopes, [driveRead]);
  f.expire();
  const renewed = await f.oauth.acquireGoogleGrant();
  assert.equal(renewed.accessToken, "renewed");
  assert.deepEqual(renewed.scopes, [driveRead]);
});

test("invalid Drive opt-in values and providers leave the current grant intact", async t => {
  const f = googleFixture(t, (url, init) => url === ENDPOINTS.google.user
    ? { sub: "person" } : { access_token: init.body.get("code"), expires_in: 3600 });
  await f.connect("default");
  const before = await f.oauth.acquireGoogleGrant();
  for (const input of [
    { provider: "google", driveReadAccess: "true" },
    { provider: "google", driveReadAccess: 1 },
    { provider: "google", driveReadAccess: null },
    { provider: "github", driveReadAccess: true },
    { provider: "github", driveReadAccess: false },
  ]) {
    await assert.rejects(f.oauth.rpc("connect", input), /Boolean Google sign-in option/);
  }
  assert.equal(f.opened.length, 1);
  assert.equal(f.invalidations.length, 0);
  assert.equal(f.oauth.isGoogleGrantCurrent(before), true);
});

test("declined Google Drive opt-in and narrower token scopes never add broader access", async t => {
  let exchanges = 0;
  const f = googleFixture(t, (url, init) => {
    if (url === ENDPOINTS.google.user) return { sub: "person" };
    exchanges++;
    return { access_token: init.body.get("code"), scope: driveRead, expires_in: 3600 };
  });
  await f.oauth.rpc("connect", { provider: "google", driveReadAccess: true });
  await f.decline();
  assert.equal(exchanges, 0);
  await assert.rejects(f.oauth.acquireGoogleGrant(), /Connect Google Workspace/);

  const auth = await f.connect("narrowed", { driveReadAccess: true });
  assert.ok(auth.searchParams.get("scope").split(" ").includes(driveContentRead));
  assert.equal(exchanges, 1);
  assert.deepEqual((await f.oauth.acquireGoogleGrant()).scopes, [driveRead]);
});

test("declining Google Drive opt-in preserves the current metadata-only grant", async t => {
  const providerCalls = [];
  const f = googleFixture(t, (url, init) => {
    providerCalls.push(url);
    if (url === ENDPOINTS.google.user) return { sub: "person" };
    assert.equal(url, ENDPOINTS.google.token);
    return { access_token: init.body.get("code"), scope: driveRead, expires_in: 3600 };
  });
  await f.connect("metadata-only");
  const original = await f.oauth.acquireGoogleGrant();
  const savedAccount = structuredClone(f.getState().accounts.google);

  await f.oauth.rpc("connect", { provider: "google", driveReadAccess: true });
  assert.equal(original.signal.aborted, true);
  await assert.rejects(f.oauth.acquireGoogleGrant(), /Connect Google Workspace/);
  await f.decline();

  const restored = await f.oauth.acquireGoogleGrant();
  assert.equal(restored.accessToken, original.accessToken);
  assert.deepEqual(restored.scopes, [driveRead]);
  assert.deepEqual(f.getState().accounts.google, savedAccount);
  assert.equal(f.oauth.isGoogleGrantCurrent(original), false);
  assert.equal(f.oauth.isGoogleGrantCurrent(restored), true);
  assert.notEqual(restored.generation, original.generation);
  assert.deepEqual(providerCalls, [ENDPOINTS.google.token, ENDPOINTS.google.user]);
});

test("fresh Google grants bind verified identity, actual granted scope and fresh consent lifetime", async t => {
  const f = googleFixture(t, (url, init) => {
    if (url === ENDPOINTS.google.token) return {
      access_token: init.body.get("code"), expires_in: 3600,
      ...(init.body.get("code") === "first" ? { refresh_token: "refresh-first", scope: gmailRead } : {}),
    };
    return { sub: init.headers.Authorization.replace("Bearer ", ""), email: "fixture@example.test" };
  });
  const auth = await f.connect("first");
  assert.doesNotMatch(auth.searchParams.get("scope"), /gmail\.send/);
  const first = await f.oauth.acquireGoogleGrant();
  assert.equal(first.accountKey, "first");
  assert.deepEqual(first.scopes, [gmailRead]);
  assert.equal(f.getState().accounts.google.token, "enc:first");
  assert.equal(typeof f.getState().accounts.google.grantId, "string");
  const redact = await f.oauth.rpc("status", { provider: "google" });
  assert.equal(redact.accessToken, undefined);
  assert.equal(redact.refreshToken, undefined);
  assert.equal(redact.grantId, undefined);

  const pending = await f.oauth.rpc("connect", { provider: "google" });
  assert.equal(pending.connected, false);
  assert.equal(first.signal.aborted, true);
  await assert.rejects(f.oauth.acquireGoogleGrant(), /Connect Google Workspace/);
  assert.equal(await f.oauth.token("google"), "");
  const nextAuth = await f.complete("second");
  const second = await f.oauth.acquireGoogleGrant();
  assert.equal(second.accountKey, "second");
  assert.notEqual(second.generation, first.generation);
  assert.deepEqual(second.scopes, nextAuth.searchParams.get("scope").split(" "));
  assert.equal(f.getState().accounts.google.refreshToken, null);
  assert.equal(f.oauth.invalidateGoogleGrant(first), false);
  assert.equal(f.oauth.isGoogleGrantCurrent(second), true);
  f.expire();
  await assert.rejects(f.oauth.acquireGoogleGrant(), /Reconnect Google/);
});

test("a stale refresh cannot repopulate state or delete the next grant's shared refresh", async t => {
  const oldStarted = deferred(), nextStarted = deferred(), oldReply = deferred(), nextReply = deferred();
  const refreshes = [];
  const f = googleFixture(t, (url, init) => {
    if (url === ENDPOINTS.google.user) return { sub: init.headers.Authorization.replace("Bearer ", "") };
    if (init.body.get("grant_type") === "authorization_code") {
      const code = init.body.get("code");
      return { access_token: code, refresh_token: "refresh-" + code, expires_in: 3600, scope: gmailRead };
    }
    const value = init.body.get("refresh_token");
    refreshes.push(value);
    if (value === "refresh-old") { oldStarted.resolve(init.signal); return oldReply.promise; }
    nextStarted.resolve(init.signal);
    return nextReply.promise;
  });
  await f.connect("old");
  f.expire();
  const stale = f.oauth.acquireGoogleGrant();
  const rejectsStale = assert.rejects(stale);
  const oldSignal = await oldStarted.promise;
  await f.connect("new");
  assert.equal(oldSignal.aborted, true);
  f.expire();
  const current = f.oauth.acquireGoogleGrant();
  const currentSignal = await nextStarted.promise;
  oldReply.resolve({ access_token: "stale", refresh_token: "stale-refresh", scope: driveRead, expires_in: 3600 });
  await rejectsStale;
  const duplicate = f.oauth.acquireGoogleGrant();
  assert.equal(currentSignal.aborted, false);
  nextReply.resolve({ access_token: "fresh", expires_in: 3600 });
  assert.deepEqual(await current, await duplicate);
  assert.deepEqual(refreshes, ["refresh-old", "refresh-new"]);
  const live = await f.oauth.acquireGoogleGrant();
  assert.deepEqual(live.scopes, [gmailRead]);
  assert.equal(live.accessToken, "fresh");
  assert.equal(f.getState().accounts.google.refreshToken, "enc:refresh-new");
});

test("narrowed refresh aborts the old grant and caller cancellation does not abort shared refresh", async t => {
  const started = deferred(), refreshed = deferred();
  const f = googleFixture(t, (url, init) => {
    if (url === ENDPOINTS.google.user) return { sub: "person" };
    if (init.body.get("grant_type") === "authorization_code") {
      return { access_token: "old", refresh_token: "refresh", scope: gmailRead + " " + driveRead, expires_in: 3600 };
    }
    started.resolve(init.signal);
    return refreshed.promise;
  });
  await f.connect("old");
  const old = await f.oauth.acquireGoogleGrant();
  f.expire();
  const cancellation = new AbortController();
  const canceled = f.oauth.acquireGoogleGrant(cancellation.signal);
  const rejectsCanceled = assert.rejects(canceled, { name: "AbortError" });
  const refreshSignal = await started.promise;
  const stillWaiting = f.oauth.acquireGoogleGrant();
  const rejectsWaiting = assert.rejects(stillWaiting, /connection changed/);
  cancellation.abort();
  await rejectsCanceled;
  assert.equal(refreshSignal.aborted, false);
  refreshed.resolve({ access_token: "narrowed", scope: driveRead, expires_in: 3600 });
  await rejectsWaiting;
  assert.equal(old.signal.aborted, true);
  const narrowed = await f.oauth.acquireGoogleGrant();
  assert.deepEqual(narrowed.scopes, [driveRead]);
  assert.notEqual(narrowed.generation, old.generation);
  assert.equal(f.invalidations.at(-1).reason, "scopes");
});

test("disconnect invalidates before remote revoke; failure stays disconnected and conditional invalidation stays scoped", async t => {
  const revokeStarted = deferred(), revokeReply = deferred();
  const f = googleFixture(t, (url, init) => {
    if (url === ENDPOINTS.google.revoke) {
      revokeStarted.resolve(init);
      return revokeReply.promise;
    }
    if (url === ENDPOINTS.google.user) return { sub: "person" };
    return { access_token: "access", refresh_token: "refresh", scope: gmailRead, expires_in: 3600 };
  });
  await f.connect("first");
  const old = await f.oauth.acquireGoogleGrant();
  const disconnecting = f.oauth.disconnect("google");
  const revoke = await revokeStarted.promise;
  assert.equal(revoke.body.get("token"), "refresh");
  assert.equal(revoke.redirect, "error");
  assert.equal(old.signal.aborted, true);
  assert.equal(f.oauth.isGoogleGrantCurrent(old), false);
  assert.equal(f.getState().accounts.google, undefined);
  await assert.rejects(f.oauth.rpc("connect", { provider: "google" }), /disconnect to finish/);
  revokeReply.resolve(new Response("private provider message", { status: 503 }));
  const status = await disconnecting;
  assert.equal(status.connected, false);
  assert.match(status.error, /remote revocation could not be confirmed/);
  assert.doesNotMatch(status.error, /private provider message/);
  await f.connect("fresh");
  const current = await f.oauth.acquireGoogleGrant();
  assert.equal(f.oauth.invalidateGoogleGrant(old), false);
  assert.equal(f.oauth.invalidateGoogleGrant(current), true);
  assert.equal(current.signal.aborted, true);
  await assert.rejects(f.oauth.acquireGoogleGrant(), /Connect Google Workspace/);
  assert.deepEqual(f.invalidations.map(event => event.reason), ["disconnect", "unauthorized"]);
});

test("invalid_grant on refresh clears the exact proved grant, and legacy OAuth tokens gain no MCP scope", async t => {
  const f = googleFixture(t, (url, init) => {
    if (url === ENDPOINTS.google.user) return { sub: "person" };
    if (init.body.get("grant_type") === "refresh_token")
      return Response.json({ error: "invalid_grant", error_description: "private provider message" }, { status: 400 });
    return { access_token: "access", refresh_token: "refresh", scope: gmailRead, expires_in: 3600 };
  });
  f.updateState(s => { s.accounts.google = { token: "enc:legacy", account: { id: "person" } }; });
  await assert.rejects(f.oauth.acquireGoogleGrant(), /Connect Google Workspace/);
  await f.connect("fresh");
  const proof = await f.oauth.acquireGoogleGrant();
  f.expire();
  await assert.rejects(f.oauth.acquireGoogleGrant(), /authorization expired/);
  assert.equal(proof.signal.aborted, true);
  assert.equal(f.getState().accounts.google.token, undefined);
  assert.equal(f.invalidations.at(-1).reason, "unauthorized");
});

test("cancel, configure and close invalidate outstanding Google grant proofs", async t => {
  const f = googleFixture(t, url => url === ENDPOINTS.google.user
    ? { sub: "person" } : { access_token: "access", scope: gmailRead, expires_in: 3600 });
  await f.connect("first");
  const first = await f.oauth.acquireGoogleGrant();
  await f.oauth.rpc("cancel", { provider: "google" });
  assert.equal(first.signal.aborted, true);
  const second = await f.oauth.acquireGoogleGrant();
  assert.notEqual(first.generation, second.generation);
  assert.equal(f.oauth.invalidateGoogleGrant(first), false);
  await f.oauth.rpc("configure", { provider: "google", clientId: "other" });
  assert.equal(second.signal.aborted, true);
  await f.connect("fresh");
  const third = await f.oauth.acquireGoogleGrant();
  f.oauth.close();
  assert.equal(third.signal.aborted, true);
  await assert.rejects(f.oauth.acquireGoogleGrant(), /Connect Google Workspace/);
  assert.deepEqual(f.invalidations.map(event => event.reason), ["cancel", "configure", "close"]);
});

test("Google uses a real ephemeral loopback callback with PKCE/state and stores refresh token", async () => {
  let oauth;
  const h = harness(
    (url) => {
      if (url === ENDPOINTS.google.token)
        return {
          access_token: "access",
          refresh_token: "refresh",
          expires_in: 3600,
        };
      if (url === ENDPOINTS.google.user)
        return { sub: "g1", email: "a@example.com" };
      throw Error(`unexpected ${url}`);
    },
    { openExternal: async () => {} },
  );
  oauth = createAccountOAuth({
    ...h,
    encrypt: (v) => `enc:${v}`,
    decrypt: (v) => v.replace(/^enc:/, ""),
  });
  await oauth.rpc("configure", { provider: "google", clientId: "cid" });
  const pending = await oauth.rpc("connect", { provider: "google" });
  assert.equal(pending.status, "pending");
  assert.match(h.opened[0], /code_challenge_method=S256/);
  const opened = new URL(h.opened[0]);
  await new Promise((resolve, reject) =>
    http
      .get(
        `${opened.searchParams.get("redirect_uri")}?code=test-code&state=${opened.searchParams.get("state")}`,
        (response) => {
          response.resume();
          response.on("end", resolve);
        },
      )
      .on("error", reject),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  let googleStatus;
  for (let i = 0; i < 20; i++) {
    googleStatus = await oauth.rpc("status", { provider: "google" });
    if (googleStatus.connected || googleStatus.error) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!googleStatus.connected) throw Error(JSON.stringify(googleStatus));
  assert.equal(await oauth.token("google"), "access");
  assert.equal(h.getState().accounts.google.refreshToken, "enc:refresh");
  h.updateState((state) => {
    state.accounts.google.expiresAt = 0;
  });
  assert.equal(await oauth.token("google"), "access");
  oauth.close();
});

test("Google loopback failures expose a fixed token stage and numeric status without provider details", async t => {
  const secret = "example-PRIVATE_PROVIDER_BODY_TOKEN_9f2a";
  const f = googleFixture(t, (url) => url === ENDPOINTS.google.token
    ? Response.json({ error: "invalid_client", error_description: secret }, { status: 404 })
    : { sub: "unused" });
  await f.oauth.rpc("connect", { provider: "google" });
  await f.callbackWith({ code: "authorization-code" }, 400);
  const status = await f.oauth.rpc("status", { provider: "google" });
  assert.match(status.error, /^Google token exchange failed \(HTTP 404\)\.$/);
  assert.doesNotMatch(status.error, /PRIVATE_PROVIDER_BODY_TOKEN/);
  assert.ok(!status.error.includes(secret));
  assert.equal(f.getState().accounts.google?.token, undefined);
});

test("Google profile and local persistence failures are classified without leaking exception text", async t => {
  const profileSecret = "PRIVATE_PROFILE_RESPONSE_3c1d";
  const profile = googleFixture(t, (url) => url === ENDPOINTS.google.user
    ? Response.json({ error: profileSecret }, { status: 401 })
    : { access_token: "access", refresh_token: "refresh", expires_in: 3600 });
  await profile.oauth.rpc("connect", { provider: "google" });
  await profile.callbackWith({ code: "authorization-code" }, 400);
  const profileStatus = await profile.oauth.rpc("status", { provider: "google" });
  assert.match(profileStatus.error, /^Google account lookup failed \(HTTP 401\)\.$/);
  assert.doesNotMatch(profileStatus.error, /PRIVATE_PROFILE_RESPONSE/);
  assert.equal(profile.getState().accounts.google?.token, undefined);

  const persistenceSecret = "PRIVATE_PERSISTENCE_EXCEPTION_7d9e";
  const saved = googleFixture(t, () => ({ sub: "person", email: "a@example.com", access_token: "access", refresh_token: "refresh", expires_in: 3600 }), {
    updateState: () => { throw Error(persistenceSecret); },
  });
  await saved.oauth.rpc("connect", { provider: "google" });
  await saved.callbackWith({ code: "authorization-code" }, 400);
  const savedStatus = await saved.oauth.rpc("status", { provider: "google" });
  assert.equal(savedStatus.error, "Google sign-in could not save the connection on this computer.");
  assert.doesNotMatch(savedStatus.error, /PRIVATE_PERSISTENCE_EXCEPTION/);
  assert.equal(saved.getState().accounts.google?.token, undefined);
});

test("Google malformed authorization scopes are not reported as persistence failures", async t => {
  const scopeSecret = "PRIVATE_SCOPE_PAYLOAD_2d6a";
  const malformed = googleFixture(t, (url) => url === ENDPOINTS.google.user
    ? { sub: "person", email: "a@example.com" }
    : { access_token: "access", refresh_token: "refresh", expires_in: 3600, scope: scopeSecret.repeat(500) });
  await malformed.oauth.rpc("connect", { provider: "google" });
  await malformed.callbackWith({ code: "authorization-code" }, 400);
  const status = await malformed.oauth.rpc("status", { provider: "google" });
  assert.equal(status.error, "Google authorization scopes were invalid.");
  assert.doesNotMatch(status.error, /PRIVATE_SCOPE_PAYLOAD/);
  assert.doesNotMatch(status.error, /persistence|save/i);
  assert.equal(malformed.getState().accounts.google?.token, undefined);
});

test("Google loopback classifies credential protection and invalid identity failures without leaking secrets", async t => {
  const credentialSecret = "PRIVATE_KEYCHAIN_EXCEPTION_4e8b";
  const protectedGrant = googleFixture(t, () => ({ sub: "person", email: "a@example.com", access_token: "access", refresh_token: "refresh", expires_in: 3600 }), {
    encrypt: () => { throw Error(credentialSecret); },
  });
  await protectedGrant.oauth.rpc("connect", { provider: "google" });
  await protectedGrant.callbackWith({ code: "authorization-code" }, 400);
  const protectedStatus = await protectedGrant.oauth.rpc("status", { provider: "google" });
  assert.equal(protectedStatus.error, "Google sign-in could not protect credentials on this computer.");
  assert.doesNotMatch(protectedStatus.error, /PRIVATE_KEYCHAIN_EXCEPTION/);
  assert.equal(protectedGrant.getState().accounts.google?.token, undefined);

  const identitySecret = "PRIVATE_INVALID_PROFILE_8a1c";
  const invalidIdentity = googleFixture(t, (url) => url === ENDPOINTS.google.user
    ? { sub: "", email: identitySecret }
    : { access_token: "access", refresh_token: "refresh", expires_in: 3600 });
  await invalidIdentity.oauth.rpc("connect", { provider: "google" });
  await invalidIdentity.callbackWith({ code: "authorization-code" }, 400);
  const identityStatus = await invalidIdentity.oauth.rpc("status", { provider: "google" });
  assert.equal(identityStatus.error, "Google account identity was invalid.");
  assert.doesNotMatch(identityStatus.error, /PRIVATE_INVALID_PROFILE/);
  assert.equal(invalidIdentity.getState().accounts.google?.token, undefined);
});

test("Google cancellation and unexpected callback failures use fixed diagnostics", async t => {
  const canceled = googleFixture(t, () => ({ sub: "unused" }));
  await canceled.oauth.rpc("connect", { provider: "google" });
  await canceled.decline();
  assert.equal((await canceled.oauth.rpc("status", { provider: "google" })).error, "Google sign-in was cancelled.");

  const networkSecret = "PRIVATE_NETWORK_FAILURE_1b7f";
  const failed = googleFixture(t, (url) => {
    if (url === ENDPOINTS.google.token) throw Error(networkSecret);
    return { sub: "unused" };
  });
  await failed.oauth.rpc("connect", { provider: "google" });
  await failed.callbackWith({ code: "authorization-code" }, 400);
  const failedStatus = await failed.oauth.rpc("status", { provider: "google" });
  assert.equal(failedStatus.error, "Google token exchange failed.");
  assert.doesNotMatch(failedStatus.error, /PRIVATE_NETWORK_FAILURE/);
});

test("GitHub device flow reads account and cancellation aborts a pending CLI/device session", async () => {
  let calls = 0;
  const h = harness((url) => {
    if (url === ENDPOINTS.github.device)
      return {
        device_code: "d",
        user_code: "U",
        verification_uri: "https://github.com/login/device",
        interval: 0,
        expires_in: 60,
      };
    if (url === ENDPOINTS.github.token)
      return calls++
        ? { access_token: "tok" }
        : { error: "authorization_pending" };
    if (url === ENDPOINTS.github.user) return { id: 7, login: "octo" };
    throw Error(`unexpected ${url}`);
  });
  const oauth = createAccountOAuth({
    ...h,
    cli: null,
    encrypt: (v) => `enc:${v}`,
    decrypt: (v) => v.replace(/^enc:/, ""),
  });
  await oauth.rpc("configure", { provider: "github", clientId: "cid" });
  const result = await oauth.rpc("connect", { provider: "github" });
  assert.equal(result.status, "pending");
  await new Promise((resolve) => setTimeout(resolve, 100));
  let githubStatus;
  for (let i = 0; i < 20; i++) {
    githubStatus = await oauth.rpc("status", { provider: "github" });
    if (githubStatus.connected || githubStatus.error) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!githubStatus.connected) throw Error(JSON.stringify(githubStatus));
  assert.equal(await oauth.token("github"), "tok");
  oauth.close();
});

test("stale Google callback cannot complete after cancel", async () => {
  let captured;
  const h = harness(
    () => {
      throw Error("callback should not reach token exchange");
    },
    {
      openExternal: async (url) => {
        captured = new URL(url);
      },
    },
  );
  const oauth = createAccountOAuth({ ...h, cli: null });
  await oauth.rpc("configure", { provider: "google", clientId: "cid" });
  await oauth.rpc("connect", { provider: "google" });
  await oauth.rpc("cancel", { provider: "google" });
  assert.equal(
    (await oauth.rpc("status", { provider: "google" })).connected,
    false,
  );
  assert.ok(captured.searchParams.get("state"));
  oauth.close();
});

test("a build's own Google client makes Google ready with nothing to paste, and asks for Calendar too", async () => {
  const h = harness(() => ({}));
  const opened = [];
  const oauth = createAccountOAuth({ ...h, env: {}, cli: null, build: { googleClientId: "pub.apps.googleusercontent.com", googleClientSecret: "not-secret-desktop" }, openExternal: async (u) => { opened.push(u); } });
  assert.equal((await oauth.rpc("status", { provider: "google" })).status, "ready");
  await oauth.rpc("connect", { provider: "google" });
  const u = new URL(opened[0]);
  assert.equal(u.searchParams.get("client_id"), "pub.apps.googleusercontent.com");
  assert.match(u.searchParams.get("scope"), /calendar\.readonly/);
  await oauth.rpc("cancel", { provider: "google" });
  const none = createAccountOAuth({ ...harness(() => ({})), env: {}, cli: null });
  assert.equal((await none.rpc("status", { provider: "google" })).status, "not_configured");
});
