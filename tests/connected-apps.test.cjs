"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

function fakeNode(tag) {
  return {
    tagName: tag,
    children: [],
    events: {},
    attributes: {},
    className: "",
    classList: { add() {}, remove() {} },
    style: {},
    hidden: false,
    value: "",
    checked: false,
    isConnected: true,
    append(...children) { this.children.push(...children.filter(Boolean)); },
    replaceChildren(...children) { this.children = children.filter(Boolean); },
    setAttribute(key, value) { this.attributes[key] = String(value); },
    addEventListener(key, fn) { this.events[key] = fn; },
    querySelectorAll(selector) {
      const selectors = selector.split(/,\s*/);
      const all = [];
      const visit = node => { for (const child of node.children || []) { all.push(child); visit(child); } };
      visit(this);
      return all.filter(node => selectors.some(item => item.startsWith(".") ? node.className.split(/\s+/).includes(item.slice(1)) : node.tagName === item));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    closest() { return null; },
    focus() {},
  };
}
function flatten(node) { return [node, ...(node.children || []).flatMap(flatten)]; }
function button(root, text) { return flatten(root).find(node => node.tagName === "button" && node.textContent === text); }

test("catalog labels describe actual routes and never grant access", async t => {
  const previous = global.document;
  global.document = { createElement: fakeNode, addEventListener() {}, removeEventListener() {} };
  const { mountConnectedApps } = await import("../ui/connected-apps.js");
  const { CATALOG } = require("../src/composio.cjs");
  const providers = Object.entries(CATALOG).map(([id, item]) => ({
    id, label: id, description: item.summary, connected: false,
    canRead: !item.authorizationOnly && !["gmail", "googlecalendar", "googledrive", "googlemeet"].includes(id),
  }));
  const direct = { google: { configured: true, connected: true, googleServices: ["gmail"] },
    github: { configured: true, connected: true }, notion: { configured: true, connected: true } };
  const root = fakeNode("main"), requests = [];
  const card = id => root.querySelectorAll("article").find(c => c.querySelector("h3").textContent === id);
  const labels = id => card(id).querySelectorAll(".connector-access").map(x => x.textContent);
  const wording = id => card(id).querySelectorAll(".app-desc").map(x => x.textContent).join(" ");
  const find = id => providers.find(p => p.id === id);
  const mount = await mountConnectedApps(root, {
    accounts: async (action, data) => { assert.equal(action, "status"); return direct[data.provider]; },
    managed: async action => {
      if (action !== "snapshot") requests.push(action);
      return { configured: true, providers };
    },
    googleWorkspace: async action => { requests.push(action); },
  });
  t.after(() => { mount.close(); global.document = previous; });
  assert.equal(root.querySelectorAll("article").length, Object.keys(CATALOG).length);
  for (const p of providers) assert.ok(labels(p.id).length > 0, p.id);
  for (const id of ["gmail", "googlecalendar", "googledrive"])
    assert.deepEqual(labels(id), [id === "gmail" ? "Supported" : "Access required", "Unavailable"]);
  assert.match(wording("gmail"), /Send mail/);
  assert.ok(button(card("gmail"), "Open viewer"));
  assert.equal(button(card("googlecalendar"), "Open viewer"), undefined);
  await button(card("gmail"), "Open viewer").events.click();
  assert.ok(button(root, "Start read-only Workspace view"));
  await button(root, "Close viewer").events.click();
  assert.deepEqual(labels("googlemeet"), ["Unavailable"]);
  const blocked = button(card("googlemeet"), "Connect");
  assert.equal(blocked.disabled, true);
  await blocked.events.click();
  assert.deepEqual(labels("github"), ["Supported", "Supported with approval"]);
  assert.deepEqual(labels("notion"), ["Supported", "Unavailable", "Supported with approval"]);
  assert.match(wording("notion"), /Append via hosted sign-in/);
  assert.match(wording("notion"), /separate integration with insert permission/);
  for (const id of ["granola_mcp", "fal_ai", "higgsfield_mcp"]) assert.deepEqual(labels(id), ["Sign-in only"]);
  for (const id of ["outlook", "slack", "discordbot", "onedrive", "microsoft_teams", "linear", "canva", "figma", "facebook", "calendly"])
    assert.deepEqual(labels(id), ["Supported"]);
  direct.google = { configured: false, connected: false };
  for (const name of ["notion", "github", "gmail", "googlemeet", "granola_mcp"]) find(name).connected = true;
  await mount.refresh();
  assert.deepEqual(labels("github"), ["Supported"], "managed GitHub does not grant direct repository comments");
  assert.deepEqual(labels("notion"), ["Supported", "Supported with approval"]);
  assert.match(wording("notion"), /insert permission/);
  assert.deepEqual(labels("gmail"), ["Unavailable"]);
  assert.equal(button(card("gmail"), "Open viewer"), undefined);
  assert.ok(button(card("googlemeet"), "Disconnect"), "an old link can still be disconnected");
  for (const name of ["googlemeet", "granola_mcp"]) assert.equal(button(card(name), "Refresh data"), undefined);
  assert.deepEqual(requests, []);
});

test("Gmail and Calendar show the read-only viewer after direct sign-in and remove it on disconnect", async t => {
  const oldDocument = global.document;
  const oldSetInterval = global.setInterval;
  const oldClearInterval = global.clearInterval;
  const clickHandlers = new Set();
  global.document = { createElement: fakeNode, createTextNode: text => ({ tagName: "#text", children: [], textContent: text }), addEventListener(name, fn) { if (name === 'click') clickHandlers.add(fn); }, removeEventListener(name, fn) { if (name === 'click') clickHandlers.delete(fn); } };
  let poll;
  global.setInterval = fn => { poll = fn; return "timer"; };
  global.clearInterval = () => {};
  t.after(() => { global.document = oldDocument; global.setInterval = oldSetInterval; global.clearInterval = oldClearInterval; });
  const { mountConnectedApps } = await import(pathToFileURL(path.join(__dirname, "../ui/connected-apps.js")).href + "?connected-apps-test");
  const root = fakeNode("main"), calls = [];
  const requested = [];
  let google = { configured: true, status: "pending" }, providers = [];
  const app = {
    accounts: async (action, input) => {
      if (action === "connect") requested.push(input);
      return action === "status" && input.provider === "google" ? google : { configured: false, connected: false };
    },
    managed: async action => action === "snapshot" ? { configured: false, providers } : null,
    googleWorkspace: async (action, input) => { calls.push([action, input]); return action === "start" ? { id: "synthetic-view", expiresAt: Date.now() + 60000 } : true; },
  };
  const mounted = await mountConnectedApps(root, app, { picker: true });
  const viewer = "Open read-only Workspace";
  assert.equal(button(root, viewer), undefined, "pending consent cannot open the viewer");
  google = { configured: true, status: "ready" };
  await mounted.refresh();
  for (const [label, googleService] of [["Gmail", "gmail"], ["Google Calendar", "googlecalendar"], ["Google Drive", "googledrive"]]) {
    const group = flatten(root).find(n => n.attributes?.role === "group" && n.attributes["aria-label"] === label);
    await button(group, "Connect").events.click();
    assert.deepEqual(requested.at(-1), { provider: "google", googleService });
  }
  google = { configured: true, connected: true, status: "connected", googleServices: ["gmail", "googlecalendar"] };
  poll();
  await new Promise(resolve => setImmediate(resolve));
  for (const label of ["Gmail", "Google Calendar"]) {
    const menu = flatten(root).find(node => node.attributes?.role === "dialog" && node.attributes["aria-label"] === "Manage " + label);
    assert.ok(menu, label + " updates after approval without reopening Connectors");
    const open = button(menu, viewer);
    assert.ok(open, label + " must expose its own viewer shortcut");
    await open.events.click();
    assert.ok(button(root, "Start read-only Workspace view"));
    await button(root, "Close viewer").events.click();
    assert.equal(button(root, "Start read-only Workspace view"), undefined);
  }
  const menus = () => flatten(root).filter(n => n.attributes?.role === "dialog" && button(n, viewer)).map(n => n.attributes["aria-label"]);
  assert.deepEqual(menus(), ["Manage Gmail", "Manage Google Calendar"]);
  google.googleServices = ["googledrive"];
  await mounted.refresh();
  assert.deepEqual(menus(), ["Manage Google Drive"]);
  delete google.googleServices;
  await mounted.refresh();
  assert.deepEqual(menus(), [], "account identity alone grants no viewer access");
  google = { configured: true, connected: false, status: "ready" };
  await mounted.refresh();
  assert.equal(button(root, viewer), undefined, "disconnected accounts lose the viewer");
  providers = [{ id: "googlecalendar", label: "Google Calendar", connected: true }];
  await mounted.refresh();
  assert.equal(button(root, viewer), undefined, "managed Calendar cannot use the direct viewer");
  assert.equal(calls.length, 0, "opening the viewer does not start a provider task automatically");
  assert.equal(clickHandlers.size, 1);
  mounted.close();
  assert.equal(clickHandlers.size, 0, 'closing the picker removes the outside click handler');
});

async function accountPanel(t) {
  const saved = global.document;
  global.document = { createElement: fakeNode, createTextNode: text => ({ ...fakeNode("#text"), textContent: text }), addEventListener() {}, removeEventListener() {} };
  let panel;
  t.after(() => { try { panel?.close(); } finally { global.document = saved; } });
  const { mountConnectedApps } = await import("../ui/connected-apps.js");
  const root = fakeNode("main"), calls = [];
  const initial = { configured: true, connected: true, status: "connected", googleServices: ["gmail", "googlecalendar"], account: { id: "sample" } };
  const state = {
    google: () => structuredClone(initial),
    managed: () => ({ configured: true, providers: [
      { id: "gmail", label: "Gmail" }, { id: "googlecalendar", label: "Google Calendar" },
      { id: "googledrive", label: "Google Drive" }, { id: "slack", label: "Slack", connected: true, canRead: true, sharingRef: "chat" },
    ] }),
    policy: () => ({ connectionReports: { chat: true } }),
  };
  panel = await mountConnectedApps(root, {
    accounts: async (action, { provider }) => {
      assert.equal(action, "status");
      return provider === "google" ? state.google() : { configured: false, connected: false };
    },
    managed: async action => { assert.equal(action, "snapshot"); return state.managed(); },
    delegationPolicy: async action => { assert.equal(action, "snapshot"); return state.policy(); },
    googleWorkspace: async action => {
      calls.push(action);
      if (action === "start") return { id: "temporary", expiresAt: Date.now() + 60000, googleServices: ["gmail", "googlecalendar"] };
    },
  });
  const card = label => root.querySelectorAll("article").find(node => node.querySelector("h3").textContent === label);
  const viewers = () => root.querySelectorAll("article").filter(node => button(node, "Open viewer")).map(node => node.querySelector("h3").textContent);
  const words = () => flatten(root).filter(node => !node.hidden).map(node => node.textContent).join(" ");
  assert.deepEqual(viewers(), ["Gmail", "Google Calendar"]);
  return { root, panel, state, card, viewers, initial, calls, words };
}

test("a late status cannot put back a viewer after Google access changes", async t => {
  const { state, panel, initial, viewers } = await accountPanel(t);
  const slow = Promise.withResolvers();
  state.google = () => slow.promise;
  const obsolete = panel.refresh();
  state.google = () => ({ ...initial, googleServices: ["googlecalendar"] });
  await panel.refresh();
  assert.deepEqual(viewers(), ["Google Calendar"]);
  slow.resolve(initial);
  await obsolete;
  assert.deepEqual(viewers(), ["Google Calendar"]);
});

test("managed account outages cannot hide Google revocation or keep stale read buttons", async t => {
  const { state, panel, card, words, viewers } = await accountPanel(t);
  const healthy = state.managed;
  state.google = () => ({ configured: true, connected: false, googleServices: [] });
  state.managed = () => { throw Error("private diagnostic"); };
  await panel.refresh();
  assert.deepEqual(viewers(), []);
  assert.equal(button(card("Slack"), "Refresh data"), undefined);
  assert.match(words(), /managed apps.*Refresh connections/i);
  assert.doesNotMatch(words(), /private diagnostic/);
  state.managed = healthy;
  await panel.refresh();
  assert.ok(button(card("Slack"), "Refresh data"));
  assert.doesNotMatch(words(), /could not check managed apps/i);
});

test("losing the sharing snapshot hides its controls without hiding Google changes", async t => {
  const { state, panel, card, words, viewers, initial } = await accountPanel(t);
  assert.equal(card("Slack").querySelector("input").checked, true);
  state.google = () => ({ ...initial, googleServices: ["googledrive"] });
  state.policy = () => { throw Error("private diagnostic"); };
  await panel.refresh();
  assert.deepEqual(viewers(), ["Google Drive"]);
  assert.equal(card("Slack").querySelector("input"), null);
  assert.match(words(), /sharing settings.*Refresh connections/i);
  state.policy = () => ({ connectionReports: { chat: false } });
  await panel.refresh();
  assert.equal(card("Slack").querySelector("input").checked, false);
});

test("a failed Google status check is distinct from missing publisher setup and recovers on retry", async t => {
  const { root, panel, state, card, viewers, words, initial, calls } = await accountPanel(t);
  for (const bad of [() => { throw Error("private diagnostic"); }, () => null, () => ({})]) {
    state.google = bad;
    await panel.refresh();
    assert.deepEqual(viewers(), []);
    assert.match(words(), /could not check Google.*Refresh connections/i);
    assert.doesNotMatch(words(), /private diagnostic|Publisher setup needed/i);
    assert.equal(card("Gmail").querySelector(".app-connect").disabled, true);
    assert.ok(button(card("Slack"), "Refresh data"));
  }
  state.google = () => ({ configured: false, connected: false });
  await panel.refresh();
  assert.ok(button(card("Gmail"), "Publisher setup needed"));
  state.google = () => initial;
  await button(root, "Refresh connections").events.click();
  assert.deepEqual(viewers(), ["Gmail", "Google Calendar"]);
  assert.deepEqual(calls, []);
});

test("an open viewer clears on loss of a service before unrelated managed apps finish", async t => {
  const { root, panel, state, card, initial, calls, viewers } = await accountPanel(t);
  await button(card("Gmail"), "Open viewer").events.click();
  await button(root, "Start read-only Workspace view").events.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["start"]);
  const slow = Promise.withResolvers(), healthy = state.managed;
  state.managed = () => slow.promise;
  state.google = () => ({ ...initial, googleServices: ["googlecalendar"] });
  const pending = panel.refresh();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(!root.querySelector(".google-workspace-modal"), "the viewer must clear on a narrowed grant");
    assert.deepEqual(viewers(), ["Google Calendar"]);
    assert.deepEqual(calls, ["start", "close"]);
  } finally { slow.resolve(healthy()); await pending; }
});

test("closing the panel discards in-flight results", async t => {
  const { state, panel, words } = await accountPanel(t);
  const before = words(), slow = Promise.withResolvers();
  state.google = () => slow.promise;
  const pending = panel.refresh();
  panel.close();
  slow.resolve({ configured: true, connected: false, googleServices: [] });
  await pending;
  assert.equal(words(), before);
});

test("Google read badges follow each service through partial consent, cancellation and expiry", async t => {
  const { state, panel, initial, viewers, card } = await accountPanel(t);
  for (const [status, services] of [["pending", []], ["ready", []], ["connected", ["gmail"]], ["error", ["gmail"]], ["connected", []], ["connected", ["googledrive"]]]) {
    state.google = () => ({ ...initial, status, connected: status !== "ready" && status !== "pending", googleServices: services });
    await panel.refresh();
    const names = { gmail: "Gmail", googlecalendar: "Google Calendar", googledrive: "Google Drive" };
    for (const [id, label] of Object.entries(names)) {
      assert.deepEqual(card(label).querySelectorAll(".connector-access").map(x => x.textContent),
        [services.includes(id) ? "Supported" : "Access required", "Unavailable"], status + " " + id);
    }
    assert.deepEqual(viewers(), services.map(id => names[id]));
  }
});

test("a declined extra Google service keeps the prior grant until a real local invalidation", async t => {
  const { createAccountOAuth, ENDPOINTS } = require("../src/account-oauth.cjs");
  const http = require("node:http");
  const { state, panel, viewers, card, calls } = await accountPanel(t);
  const provider = { provider: "google" };
  let saved = { accounts: {} }, redirect;
  const source = {
    getState: () => saved,
    updateState: change => { const next = structuredClone(saved); change(next); saved = next; },
    openExternal: async url => { redirect = new URL(url); },
    env: {}, cli: null, build: { googleClientId: "synthetic" },
    fetchImpl: async (url, options) => {
      if (url === ENDPOINTS.google.user) return { ok: true, json: async () => ({ sub: "sample" }) };
      assert.equal(url, ENDPOINTS.google.token);
      if (options.body.get("grant_type") === "refresh_token")
        return { ok: false, status: 400, json: async () => ({ error: "invalid_grant" }) };
      return { ok: true, json: async () => ({ access_token: "fixture", refresh_token: "local", expires_in: 3600 }) };
    },
  };
  let oauth = createAccountOAuth(source);
  t.after(() => oauth.close());
  state.google = () => oauth.rpc("status", provider);
  async function consent(googleService, approve) {
    await oauth.rpc("connect", { ...provider, googleService });
    const callback = new URL(redirect.searchParams.get("redirect_uri"));
    assert.equal(callback.hostname, "127.0.0.1");
    callback.searchParams.set("state", redirect.searchParams.get("state"));
    callback.searchParams.set(approve ? "code" : "error", approve ? "test" : "access_denied");
    const response = await new Promise((resolve, reject) => http.get(callback, res => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    }).on("error", reject));
    assert.equal(response, approve ? 200 : 400);
    await panel.refresh();
  }
  await consent("gmail", true);
  await consent("googlecalendar", false);
  assert.equal((await state.google()).status, "error", "a consent error can coexist with a usable grant");
  assert.deepEqual(viewers(), ["Gmail"]);
  assert.equal(card("Google Calendar").querySelector(".connector-access").textContent, "Access required");
  oauth.close();
  saved = JSON.parse(JSON.stringify(saved));
  oauth = createAccountOAuth(source);
  await panel.refresh();
  assert.deepEqual(viewers(), ["Gmail"]);
  saved.accounts.google.expiresAt = 1;
  await assert.rejects(oauth.acquireGoogleGrant(), /expired/);
  await panel.refresh();
  assert.deepEqual(viewers(), []);
  assert.equal(card("Gmail").querySelector(".connector-access").textContent, "Access required");
  assert.deepEqual(calls, [], "no automatic viewer reads");
});

test("an unanswered Google status times out and its late result is ignored", async t => {
  const { state, panel, viewers, initial, card } = await accountPanel(t);
  const slow = Promise.withResolvers();
  state.google = () => slow.promise;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const waiting = panel.refresh();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(8000);
  await waiting;
  assert.deepEqual(viewers(), []);
  assert.equal(card("Gmail").querySelector(".connector-access").textContent, "Status unknown");
  slow.resolve(initial);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(viewers(), []);
});
