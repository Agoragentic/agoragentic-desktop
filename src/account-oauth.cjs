"use strict";
const crypto = require("node:crypto"),
  http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path");
const { execFile, spawn } = require("node:child_process"),
  { promisify } = require("node:util"),
  { setTimeout: wait } = require("node:timers/promises");
const ENDPOINTS = {
  github: {
    device: "https://github.com/login/device/code",
    token: "https://github.com/login/oauth/access_token",
    user: "https://api.github.com/user",
  },
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    user: "https://www.googleapis.com/oauth2/v3/userinfo",
  },
};
const GOOGLE_SCOPE =
  "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive.metadata.readonly https://www.googleapis.com/auth/calendar.readonly";
const GITHUB_MAX_OUTPUT = 4 * 1024 * 1024;
function isGithubReadRoute(route) {
  if (route === "user") return true;
  if (/^user\/repos\?sort=updated&direction=desc&per_page=(?:[1-9]|[1-4][0-9]|50)&page=(?:[1-9][0-9]{0,2}|1000)$/.test(route)) return true;
  const match = /^repos\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)(?:\/(?:issues\?state=open&per_page=50|issues\?state=all&sort=updated&direction=desc&per_page=30|pulls\?state=open&per_page=50|issues\/[1-9][0-9]{0,9}|pulls\/[1-9][0-9]{0,9}))?$/.exec(route);
  return Boolean(match && ![".",".."].includes(match[2]));
}
function systemGh({ exe: bundledExe } = {}) {
  // The bundled gh first, then an installed one (Program Files on Windows, Homebrew on macOS).
  const candidates = require("./platform.cjs").ghCandidates({ bundled: bundledExe });
  const exe = candidates.find((item) => fs.existsSync(item));
  if (!exe || !fs.existsSync(exe)) return null;
  const env = {
    ...process.env,
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
  };
  for (const k of [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "GH_HOST",
  ])
    delete env[k];
  const read = async (route, signal) => {
    if (!isGithubReadRoute(route)) throw Error("Unknown GitHub lookup.");
    try {
      const out = await promisify(execFile)(exe, ["api", "--hostname", "github.com", "--method", "GET", route],
        { env, windowsHide: true, timeout: 20000, maxBuffer: GITHUB_MAX_OUTPUT, signal });
      return JSON.parse(out.stdout);
    } catch {
      signal?.throwIfAborted();
      throw Error("GitHub CLI could not read this resource. Check your GitHub sign-in, repository access and rate limits.");
    }
  };
  return {
    read,
    async approvalToken(login,signal) {
      if(!/^[a-z0-9-]{1,39}$/i.test(login))throw Error("GitHub account is unavailable.");
      try{
        const out=await promisify(execFile)(exe,["auth","token","--hostname","github.com","--user",login],
          {env,windowsHide:true,timeout:15000,maxBuffer:16384,signal});
        return out.stdout.trim();
      }catch{throw Error("Reconnect this GitHub CLI account to approve a comment.");}
    },
    async login(signal, onCode) {
      return new Promise((resolve, reject) => {
        const p = spawn(
          exe,
          [
            "auth",
            "login",
            "--hostname",
            "github.com",
            "--git-protocol",
            "https",
            "--web",
          ],
          { env, signal, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
        );
        let tail = "";
        for (const stream of [p.stdout, p.stderr])
          stream.on("data", (b) => {
            tail = (tail + b.toString()).slice(-512);
            const m = tail.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/);
            if (m) onCode(m[1]);
          });
        p.once("error", () =>
          reject(Error("GitHub CLI sign-in did not finish.")),
        );
        p.once("exit", (code) =>
          code === 0
            ? resolve()
            : reject(Error("GitHub CLI sign-in did not finish.")),
        );
      });
    },
  };
}
function createAccountOAuth({
  getState,
  updateState,
  encrypt = (x) => x,
  decrypt = (x) => x,
  openExternal = async () => {},
  fetchImpl = fetch,
  ghExecutable,
  bundledGh,
  cli = systemGh({ exe: bundledGh || ghExecutable }),
  env = process.env,
  sleep = wait,
  // The publisher's own OAuth clients, set at build time in package.json "agoragentic"."oauth" (see docs/CONNECTORS.md):
  // with them, people click Connect and sign in with Google or GitHub in the browser, with nothing to paste.
  // A Google "Desktop app" client's secret is not confidential (Google's own guidance), so it may ship in the app.
  build = {},
}) {
  const sessions = new Map(),
    errors = new Map(),
    refreshes = new Map(),
    generations = { google: 0, github: 0 };
  const read = (p) => getState().accounts?.[p] || {};
  const save = (p, data) =>
    updateState((s) => {
      s.accounts ??= {};
      s.accounts[p] = { ...(s.accounts[p] || {}), ...data };
    });
  const config = (p) => {
    const a = read(p);
    return {
      id:
        a.clientId ||
        (p === "github" ? build.githubClientId : build.googleClientId) ||
        env[
          p === "github"
            ? "AGORAGENTIC_GITHUB_CLIENT_ID"
            : "AGORAGENTIC_GOOGLE_CLIENT_ID"
        ] ||
        "",
      secret: a.clientSecret
        ? decrypt(a.clientSecret)
        : p === "google"
          ? (a.clientId ? "" : build.googleClientSecret) || env.AGORAGENTIC_GOOGLE_DESKTOP_CLIENT_SECRET
          : "",
    };
  };
  function status(p) {
    const a = read(p),
      pending = sessions.get(p),
      connected = !!(a.token || a.cliLinked),
      configured = !!config(p).id || (p === "github" && !!cli);
    return {
      provider: p,
      configured,
      connected,
      status: pending
        ? "pending"
        : errors.has(p)
          ? "error"
          : connected
            ? "connected"
            : configured
              ? "ready"
              : "not_configured",
      method:
        p === "github" && !config(p).id
          ? "GitHub CLI"
          : p === "github"
            ? "GitHub device sign-in"
            : "Google desktop sign-in",
      account: a.account || null,
      userCode: pending?.code || null,
      error: errors.get(p) || null,
    };
  }
  function end(p) {
    const s = sessions.get(p);
    if (!s) return;
    sessions.delete(p);
    clearTimeout(s.timer);
    s.controller.abort();
    s.server?.close();
  }
  function begin(p) {
    end(p);
    const s = {
      generation: ++generations[p],
      controller: new AbortController(),
    };
    errors.delete(p);
    sessions.set(p, s);
    s.timer = setTimeout(() => {
      if (sessions.get(p) === s) {
        errors.set(p, "Sign-in expired. Connect again.");
        end(p);
      }
    }, 600000);
    s.timer.unref();
    return s;
  }
  function current(p, s) {
    if (s.generation !== generations[p] || s.controller.signal.aborted)
      throw Error("Sign-in cancelled.");
  }
  async function fetchJson(url, init = {}, signal) {
    const res = await fetchImpl(url, {
      ...init,
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Error("Provider returned HTTP " + res.status + ".");
    const json = await res.json();
    if (json == null || typeof json !== "object")
      throw Error("Provider returned an invalid response.");
    return json;
  }
  const form = (params) => ({
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== ""),
    ),
  });
  const authHeaders = (token) => ({
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/json",
      "User-Agent": "Agoragentic-Desktop",
    },
  });
  function storeTokens(p, token, account, gen) {
    if (gen !== generations[p]) throw Error("Account connection changed.");
    if (typeof token.access_token !== "string" || !token.access_token)
      throw Error("Provider did not return an access token.");
    save(p, {
      token: encrypt(token.access_token),
      ...(token.refresh_token
        ? { refreshToken: encrypt(token.refresh_token) }
        : {}),
      expiresAt: token.expires_in
        ? Date.now() + Number(token.expires_in) * 1000
        : null,
      ...(account ? { account } : {}),
      cliLinked: false,
    });
  }
  async function google(s, c) {
    s.state = crypto.randomBytes(32).toString("base64url");
    s.verifier = crypto.randomBytes(48).toString("base64url");
    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      const out = (n, msg) => {
        res.writeHead(n, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        });
        res.end(msg);
      };
      if (
        req.method !== "GET" ||
        u.pathname !== "/oauth/google/callback" ||
        req.headers.host !== "127.0.0.1:" + server.address()?.port
      )
        return out(404, "Unknown callback.");
      if (u.searchParams.get("state") !== s.state || s.busy)
        return out(400, "Sign-in state did not match.");
      s.busy = true;
      try {
        const code = u.searchParams.get("code");
        if (!code || code.length > 4096 || u.searchParams.has("error"))
          throw Error("Google sign-in was cancelled.");
        const t = await fetchJson(
          ENDPOINTS.google.token,
          form({
            grant_type: "authorization_code",
            client_id: c.id,
            client_secret: c.secret,
            code,
            code_verifier: s.verifier,
            redirect_uri: s.redirect,
          }),
          s.controller.signal,
        );
        if (!t.access_token)
          throw Error("Google did not issue a usable token.");
        const profile = await fetchJson(
          ENDPOINTS.google.user,
          authHeaders(t.access_token),
          s.controller.signal,
        );
        current("google", s);
        storeTokens(
          "google",
          t,
          { id: profile.sub, email: profile.email },
          s.generation,
        );
        out(200, "Google is connected. Return to Agoragentic Desktop.");
      } catch (e) {
        if (sessions.get("google") === s) errors.set("google", e.message);
        out(400, "Sign-in did not finish. Return to Agoragentic Desktop.");
      } finally {
        if (sessions.get("google") === s) end("google");
      }
    });
    s.server = server;
    await new Promise((ok, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", ok);
    });
    current("google", s);
    s.redirect =
      "http://127.0.0.1:" + server.address().port + "/oauth/google/callback";
    const u = new URL(ENDPOINTS.google.authorize);
    u.search = new URLSearchParams({
      client_id: c.id,
      redirect_uri: s.redirect,
      response_type: "code",
      scope: GOOGLE_SCOPE,
      code_challenge_method: "S256",
      code_challenge: crypto
        .createHash("sha256")
        .update(s.verifier)
        .digest("base64url"),
      state: s.state,
      access_type: "offline",
      prompt: "consent",
    });
    await openExternal(u.href);
  }
  async function github(s, c) {
    const signal = s.controller.signal;
    if (!c.id) {
      if (!cli)
        throw Error("Configure a GitHub application or install GitHub CLI.");
      let user;
      try {
        user = await cli.read("user", signal);
      } catch {
        current("github", s);
        await cli.login(signal, (code) => (s.code = code));
        user = await cli.read("user", signal);
      }
      current("github", s);
      if (!user?.login)
        throw Error("GitHub did not return a signed-in account.");
      save("github", {
        cliLinked: true,
        account: { id: user.id, login: user.login },
      });
      return;
    }
    const d = await fetchJson(
      ENDPOINTS.github.device,
      form({ client_id: c.id, scope: "read:user" }),
      signal,
    );
    if (
      d.verification_uri !== "https://github.com/login/device" ||
      !d.device_code ||
      !d.user_code
    )
      throw Error("GitHub returned an invalid device authorization.");
    s.code = d.user_code;
    await openExternal(d.verification_uri);
    const interval = Number(d.interval);
    let delay = (Number.isFinite(interval) ? Math.max(0, interval) : 5) * 1000;
    const endAt =
      Date.now() + Math.min(600, Number(d.expires_in) || 600) * 1000;
    while (Date.now() < endAt) {
      await sleep(delay, undefined, { signal });
      current("github", s);
      const t = await fetchJson(
        ENDPOINTS.github.token,
        form({
          client_id: c.id,
          device_code: d.device_code,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        }),
        signal,
      );
      if (t.access_token) {
        const u = await fetchJson(
          ENDPOINTS.github.user,
          authHeaders(t.access_token),
          signal,
        );
        current("github", s);
        storeTokens("github", t, { id: u.id, login: u.login }, s.generation);
        return;
      }
      if (t.error === "slow_down") {
        delay += 5000;
        continue;
      }
      if (t.error !== "authorization_pending")
        throw Error("GitHub sign-in was declined or expired.");
    }
    throw Error("GitHub sign-in expired.");
  }
  async function token(p) {
    if (!Object.hasOwn(ENDPOINTS, p)) return "";
    const a = read(p);
    if (!a.token) return "";
    if (!a.expiresAt || a.expiresAt > Date.now() + 60000)
      return decrypt(a.token);
    if (!a.refreshToken) throw Error("Reconnect " + p + " to renew access.");
    if (!refreshes.has(p)) {
      const gen = generations[p],
        c = config(p);
      refreshes.set(
        p,
        (async () => {
          const t = await fetchJson(
            ENDPOINTS[p].token,
            form({
              client_id: c.id,
              client_secret: c.secret,
              grant_type: "refresh_token",
              refresh_token: decrypt(a.refreshToken),
            }),
          );
          storeTokens(p, t, null, gen);
          return t.access_token;
        })().finally(() => refreshes.delete(p)),
      );
    }
    return refreshes.get(p);
  }
  async function disconnect(p) {
    generations[p]++;
    end(p);
    errors.delete(p);
    updateState((s) => {
      if (s.accounts) delete s.accounts[p];
      if (p === "github") {
        for (const chat of s.conversations || []) {
          const watch=chat.githubRepo?.watch;
          if (!watch?.enabled) continue;
          Object.assign(watch,{enabled:false,nextCheckAt:null,lastError:null});
          chat.updated=new Date().toISOString();
          chat.messages.push({role:"assistant",content:"GitHub was disconnected. I stopped watching this repository.",kind:"github-watch-status",created:chat.updated});
        }
      }
    });
    return status(p);
  }
  async function rpc(action, p = {}) {
    if (action === "snapshot")
      return { google: status("google"), github: status("github") };
    const provider = p.provider;
    if (!Object.hasOwn(ENDPOINTS, provider))
      throw Error("Unknown sign-in provider.");
    if (action === "status") return status(provider);
    if (action === "disconnect") return disconnect(provider);
    if (action === "cancel") {
      generations[provider]++;
      end(provider);
      errors.delete(provider);
      return status(provider);
    }
    if (action === "configure") {
      let conf = { client_id: p.clientId, client_secret: p.clientSecret };
      if (p.clientJson) {
        const j =
          typeof p.clientJson === "string"
            ? JSON.parse(p.clientJson)
            : p.clientJson;
        if (provider !== "google" || !j.installed)
          throw Error("Import a Google Desktop OAuth client JSON.");
        conf = j.installed;
      }
      if (
        typeof conf.client_id !== "string" ||
        !/^[\w.-]{1,512}$/.test(conf.client_id)
      )
        throw Error("Enter a valid OAuth client ID.");
      if (
        conf.client_secret &&
        !/^[\x21-\x7e]{1,1024}$/.test(conf.client_secret)
      )
        throw Error("Invalid OAuth client secret.");
      await disconnect(provider);
      save(provider, {
        clientId: conf.client_id,
        ...(conf.client_secret
          ? { clientSecret: encrypt(conf.client_secret) }
          : {}),
      });
      return status(provider);
    }
    if (action === "connect") {
      if (sessions.has(provider)) return status(provider);
      const c = config(provider);
      if (!c.id && !(provider === "github" && cli))
        throw Error("Configure a publisher OAuth client for " + provider + ".");
      const s = begin(provider);
      if (provider === "github") {
        void github(s, c)
          .catch((e) => {
            if (sessions.get(provider) === s) errors.set(provider, e.message);
          })
          .finally(() => {
            if (sessions.get(provider) === s) end(provider);
          });
      } else {
        try {
          await google(s, c);
        } catch (e) {
          end(provider);
          throw e;
        }
      }
      return status(provider);
    }
    throw Error("Unknown sign-in action.");
  }
  async function githubRepos() {
    const a = read("github");
    if (!a.cliLinked || !cli)
      throw Error("GitHub CLI account is disconnected.");
    const u = await cli.read("user");
    if (String(u.id) !== String(a.account.id))
      throw Error("GitHub CLI account changed. Reconnect GitHub.");
    return cli.read("user/repos?sort=updated&direction=desc&per_page=12&page=1");
  }
  async function githubApi(route, signal) {
    const account = read("github"), generation = generations.github;
    if (!account.cliLinked || !cli || !isGithubReadRoute(route)) throw Error("GitHub CLI connection or route is unavailable.");
    const user = await cli.read("user", signal);
    if (String(user.id) !== String(account.account?.id) || generation !== generations.github) throw Error("GitHub account changed. Choose your repository again.");
    const data = route === "user" ? user : await cli.read(route, signal);
    if (generation !== generations.github || !read("github").cliLinked) throw Error("GitHub was disconnected.");
    return data;
  }
  return {
    rpc,
    token,
    disconnect,
    githubRepos,
    githubApi,
    async githubApprovalToken(expectedAccount,signal){
      const current=read("github"),generation=generations.github;
      if(!current.cliLinked || String(current.account?.id)!==String(expectedAccount.id))throw Error("The signed-in GitHub account changed.");
      const token=await cli.approvalToken(current.account.login,signal);
      if(!token || generation!==generations.github || !read("github").cliLinked)throw Error("Reconnect the GitHub account.");
      return token;
    },
    cliLinked: () => !!read("github").cliLinked,
    close() {
      for (const p of Object.keys(ENDPOINTS)) {
        generations[p]++;
        end(p);
      }
    },
  };
}
module.exports = { createAccountOAuth, ENDPOINTS, systemGh, isGithubReadRoute };
