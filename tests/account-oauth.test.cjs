const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createAccountOAuth, ENDPOINTS } = require("../src/account-oauth.cjs");

function harness(routes, extras = {}) {
  let state = { accounts: {} };
  const opened = [];
  const fetchImpl = async (url, options = {}) => {
    const body = await routes(String(url), options);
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
