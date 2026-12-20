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
