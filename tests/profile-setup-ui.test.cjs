"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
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

const ids = [
  "explorer", "developer", "repository-maintainer", "researcher",
  "autonomous-operator", "marketplace-buyer", "agent-creator",
];
const loadOnboarding = () => import("../ui/agent-onboarding.js");

async function renderOnboarding(t, writeText) {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: node };
  const root = node("main");
  (await loadOnboarding()).mountAgentOnboarding(root, { writeText });
  const nodes = flatten(root);
  const select = root.querySelector("select");
  const [prompt, command] = root.querySelectorAll("textarea");
  for (const field of [prompt, command]) {
    field.focus = () => { field.focused = true; };
    field.select = () => { field.selected = true; };
  }
  const status = nodes.find(n => n.attributes.role === "status");
  const click = label => button(root, label).onclick();
  function choose(id) { select.value = id; select.onchange(); }
  return { select, prompt, command, status, choose, click, nodes };
}

test("the same preview is available from setup and Settings", async () => {
  const read = name => fs.readFileSync(path.join(__dirname, "..", "ui", name), "utf8");
  assert.match(read("setup.js"), /mountAgentOnboarding\(one\("\.setup-agent-plan"\)\)/);
  assert.match(read("settings-page.js"), /mountAgentOnboarding\(sections\.onboarding\)/);
  const { agentSetupPlan } = await loadOnboarding();
  for (const unknown of ["", undefined, "__proto__", "developer --apply"]) {
    assert.throws(() => agentSetupPlan(unknown), /listed governance profile/);
  }
});

test("all seven profiles generate separate prompts and preview-only commands on request", async t => {
  const copied = [];
  const view = await renderOnboarding(t, text => copied.push(text));
  assert.equal(view.select.value, "explorer");
  assert.deepEqual(view.select.children.map(option => option.value), ids);
  assert.ok(view.prompt.readOnly && view.command.readOnly);
  assert.equal(view.command.attributes["aria-label"], "Agoragentic 1.8.0 preview command");
  const guidance = view.nodes.map(node => node.textContent).join(" ");
  assert.match(guidance, /1\.8\.0 is available on npm/);
  assert.match(guidance, /authorized project/);
  assert.match(guidance, /Node\.js 18\.0\.0 or newer/);
  assert.match(guidance, /maintained Node\.js LTS/);
  assert.match(guidance, /Get permission first because npx may download the package/);
  assert.match(guidance, /without applying the profile/);
  assert.doesNotMatch(guidance, /unpublished|wait for release/i);
  const goals = new Set();
  for (const id of ids) {
    view.choose(id);
    assert.equal(copied.length, goals.size * 2, "selection never writes to the clipboard");
    assert.equal(view.status.textContent, "");
    goals.add(view.nodes.find(n => n.tagName === "strong").textContent);
    assert.ok(view.prompt.value.includes("(" + id + ")"));
    assert.match(view.prompt.value, /read-only/);
    assert.match(view.prompt.value, /Do not run commands/);
    assert.match(view.prompt.value, /Ask me and stop/);
    assert.ok(view.prompt.value.includes("https://agoragentic.com/agent-setup.md"));
    assert.ok(view.prompt.value.includes("https://agoragentic.com/build/ as references only."));
    assert.equal(view.command.value, "npx agoragentic@1.8.0 onboard --auto --profile " + id + " --json");
    await view.click("Copy assistant prompt");
    assert.equal(copied.at(-1), view.prompt.value);
    await view.click("Copy preview command");
    assert.equal(copied.at(-1), view.command.value);
    assert.match(view.status.textContent, /Nothing ran/);
  }
  assert.equal(goals.size, ids.length);
});

test("clipboard refusal selects the exact visible field for a manual copy", async t => {
  const view = await renderOnboarding(t, () => { throw Error("unavailable"); });
  await view.click("Copy assistant prompt");
  assert.ok(view.prompt.focused && view.prompt.selected);
  assert.match(view.status.textContent, /manually/);
  assert.equal(view.command.selected, undefined);
});

test("changing profiles invalidates a late clipboard response", async t => {
  let fail;
  const view = await renderOnboarding(t, () => new Promise((resolve, reject) => { fail = reject; }));
  const waiting = view.click("Copy assistant prompt");
  view.choose("researcher");
  fail(Error("unavailable"));
  await waiting;
  assert.equal(view.status.textContent, "");
  assert.equal(view.prompt.selected, undefined);
  assert.match(view.prompt.value, /researcher/);
});
