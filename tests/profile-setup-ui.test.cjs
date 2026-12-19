"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

function node(tag) {
  return { tagName: tag, children: [], events: {}, className: "", attributes: {}, dataset: {}, textContent: "", disabled: false, isConnected: true,
    append(...children) { this.children.push(...children.filter(Boolean)); },
    replaceChildren(...children) { this.children = children.filter(Boolean); },
    setAttribute(key, value) { this.attributes[key] = String(value); },
    addEventListener(key, fn) { this.events[key] = fn; },
    querySelectorAll(selector) {
      const items = selector.split(/,\s*/); const all = [];
      const visit = value => { for (const child of value.children || []) { all.push(child); visit(child); } };
      visit(this);
      return all.filter(value => items.some(item => item.startsWith(".") ? value.className.split(/\s+/).includes(item.slice(1)) : value.tagName === item));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
  };
}
const flatten = value => [value, ...(value.children || []).flatMap(flatten)];
const text = root => flatten(root).map(value => value.textContent || "").join(" ");
const button = (root, label) => flatten(root).find(value => value.tagName === "button" && value.textContent === label);
const tick = () => new Promise(resolve => setImmediate(resolve));

test("profile setup reflects live Google pending, success, error and disconnect states", async t => {
  const oldDocument = global.document;
  const oldSetTimeout = global.setTimeout;
  const oldClearTimeout = global.clearTimeout;
  const scheduled = [];
  global.document = { createElement: node, createTextNode: value => ({ tagName: "#text", children: [], textContent: value }) };
  global.setTimeout = callback => { scheduled.push(callback); return scheduled.length; };
  global.clearTimeout = () => {};
  t.after(() => { global.document = oldDocument; global.setTimeout = oldSetTimeout; global.clearTimeout = oldClearTimeout; });
  const { appendProfileSetupCard } = await import(pathToFileURL(path.join(__dirname, "../ui/profile-setup.js")).href + "?profile-setup-test");
  const article = node("article");
  let direct = { provider: "google", configured: true, connected: false, status: "pending", error: null };
  let managedConnected = [];
  let onState;
  let connectCalls = 0;
  const app = {
    profileSetup: async action => action === "status" ? { stage: "apps", connected: managedConnected, apps: ["gmail", "outlook", "googlecalendar"], moreApps: ["github", "notion"] } : { stage: "sources" },
    accounts: async (action, input) => {
      if (action === "status") return direct;
      if (action === "connect") { connectCalls++; direct = { ...direct, status: "pending" }; onState?.(); return direct; }
      throw Error("unexpected account action");
    },
    onState: listener => { onState = listener; return () => { onState = null; }; },
    managed: async () => ({ configured: false }),
  };
  appendProfileSetupCard(article, app, { setup: "apps" });
  scheduled.shift()(); await tick();
  assert.match(text(article), /Connecting…/);
  assert.equal(button(article, "Done").disabled, true);

  direct = { ...direct, connected: true, status: "connected", googleServices: ["gmail"] }; onState(); await tick();
  assert.match(text(article), /Connected/);
  assert.match(text(article), /viewer only/);
  assert.equal(flatten(article).filter(x => x.tagName === "span" && x.textContent.includes("viewer only")).length, 1);
  assert.match(text(article), /not used for profile learning/);
  assert.equal(button(article, "Done").disabled, false);

  direct = { ...direct, connected: false, status: "error", error: "Google was disconnected." }; onState(); await tick();
  assert.match(text(article), /Connection failed — retry/);
  assert.match(text(article), /Google was disconnected\./);
  const retry = button(article, "Retry"); assert.ok(retry); await retry.onclick({ currentTarget: retry });
  assert.equal(connectCalls, 1);

  direct = { ...direct, status: "ready", error: null }; onState(); await tick();
  assert.ok(button(article, "Connect"), "disconnect returns an actionable Connect button");
  managedConnected = [{ id: "outlook", label: "Outlook" }, { id: "notion", label: "Notion" }]; onState(); await tick();
  assert.match(text(article), /Outlook/);
  assert.equal(flatten(article).filter(value => value.tagName === "span" && value.textContent === "Connected").length, 2, "managed rows remain connected without a status field");
  article.isConnected = false; flatten(article).forEach(value => { value.isConnected = false; }); onState(); await tick();
  assert.equal(onState, null, "detached card unsubscribes from state refreshes");
});
