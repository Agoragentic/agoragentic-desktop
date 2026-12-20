"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

function statusUpdater() {
  const source = fs.readFileSync(path.join(__dirname, "../ui/connections.js"), "utf8");
  const start = source.indexOf("export function refreshConnectionStatusNodes");
  const end = source.indexOf("export function mountConnections", start);
  assert.ok(start >= 0 && end > start);
  return vm.runInNewContext(source.slice(start, end).replace("export function", "function") + "\nrefreshConnectionStatusNodes;");
}

test("technical status refresh updates only status nodes and ignores detached viewers", () => {
  const update = statusUpdater();
  const viewer = { kind: "mounted-workspace-viewer" };
  const filter = { kind: "active-filter" };
  const google = { dataset: { connectorStatus: "google" }, textContent: "Connected" };
  const github = { dataset: { connectorStatus: "github" }, textContent: "Not connected" };
  const root = { isConnected: true, children: [viewer, filter], querySelectorAll: () => [google, github] };
  assert.equal(update(root, { google: false, github: true }), true);
  assert.equal(google.textContent, "Not connected");
  assert.equal(github.textContent, "Connected");
  assert.deepEqual(root.children, [viewer, filter], "viewer and current catalog/filter remain mounted");
  root.isConnected = false;
  assert.equal(update(root, { google: true, github: false }), false);
  assert.equal(google.textContent, "Not connected", "detached roots receive no late status update");
});

test("mounted Connections observes passive Google status without rebuilding the viewer host", async t => {
  const oldDocument = global.document;
  class FakeNode {
    constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.dataset = {}; this.className = ""; this.classList = { contains: name => this.className.split(/\s+/).includes(name) }; this.isConnected = true; }
    append(...items) { this.children.push(...items.filter(Boolean)); }
    insertBefore(item) { this.children.push(item); }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    querySelectorAll(selector) { const out = []; const visit = node => { for (const child of node.children || []) { if (selector === ".panel.stack" && child.className === "panel stack") out.push(child); if (selector === "[data-connector-status]" && child.dataset?.connectorStatus) out.push(child); visit(child); } }; visit(this); return out; }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    set innerHTML(value) { this.html = value; this.children = []; const catalog = new FakeNode("div"); catalog.className = "connector-catalog"; for (const match of String(value).matchAll(/data-connector-status="([^"]+)"[^>]*>([^<]*)</g)) { const status = new FakeNode("span"); status.dataset.connectorStatus = match[1]; status.textContent = match[2]; catalog.append(status); } this.append(catalog); }
    get innerHTML() { return this.html || ""; }
  }
  global.document = { createElement: tag => new FakeNode(tag), createTextNode: text => ({ tagName: "#text", textContent: text }) };
  t.after(() => { global.document = oldDocument; });
  const { mountConnections } = await import(pathToFileURL(path.join(__dirname, "../ui/connections.js")).href + "?connections-mount-test");
  const root = new FakeNode("main"); let stateListener; let googleConnected = true; let accountSnapshotCalls = 0;
  const app = {
    connections: async action => action === "snapshot" ? { sources: [], records: [], activity: [] } : action === "accountStatus" ? { connected: action === "accountStatus" } : null,
    onState: listener => { stateListener = listener; return () => { stateListener = null; }; },
  };
  const mounted = mountConnections(root, app);
  await mounted.refresh(); await new Promise(resolve => setImmediate(resolve));
  app.accounts = async action => { if (action !== "snapshot") throw Error("unexpected account action"); accountSnapshotCalls++; return { google: { connected: googleConnected, googleServices: ["gmail"] }, github: { connected: false } }; };
  stateListener(); await new Promise(resolve => setImmediate(resolve));
  const statusFor = id => root.querySelectorAll("[data-connector-status]").find(n => n.dataset.connectorStatus === id).textContent;
  assert.equal(statusFor("google"), "Connected");
  assert.equal(statusFor("drive"), "Not connected", "Gmail alone cannot authorize Drive");
  const viewer = { kind: "workspace-viewer" }; root.children.push(viewer);
  const before = root.children.slice(); googleConnected = false; stateListener(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(root.children.at(-1), viewer, "passive status update preserves mounted viewer host");
  assert.equal(root.querySelectorAll("[data-connector-status]").find(node => node.dataset.connectorStatus === "google")?.textContent, "Not connected");
  root.isConnected = false; const callsBeforeDetach = accountSnapshotCalls; stateListener?.(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(accountSnapshotCalls, callsBeforeDetach, "detached root does not request another account snapshot");
  mounted.close();
});
