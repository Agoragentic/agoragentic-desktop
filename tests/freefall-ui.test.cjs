"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

function node(tag = "div") {
  return {
    tag, attrs: {}, children: [], dataset: {}, className: "", textContent: "", value: "",
    checked: false, hidden: false, disabled: false, type: "",
    setAttribute(name, value) { this.attrs[name] = String(value); },
    append(...children) { this.children.push(...children.filter(Boolean)); },
    replaceChildren(...children) { this.children = children.filter(Boolean); },
    querySelectorAll(selector) {
      const out = [];
      const visit = (child) => {
        if (!child || typeof child !== "object") return;
        if (selector === "button" && child.tag === "button") out.push(child);
        if (selector === "input" && child.tag === "input") out.push(child);
        if (selector === "select" && child.tag === "select") out.push(child);
        for (const nested of child.children || []) visit(nested);
      };
      for (const child of this.children) visit(child);
      return out;
    },
  };
}

function text(element) {
  return [element.textContent, ...(element.children || []).map(text)].filter(Boolean).join(" ");
}

function findButton(root, label) {
  return root.querySelectorAll("button").find(button => button.textContent === label);
}

test("Freefall setup is opt-in and connects the local MCP server to Prime", async () => {
  const previous = global.document;
  global.document = {
    createElement(tag) { return node(tag); },
    createTextNode(value) { return { textContent: String(value), children: [] }; },
  };
  try {
    const { mountCustomConnectors } = await import("../ui/mcp-connectors.js");
    const calls = [];
    const root = node("main");
    let connected = false;
    const app = {
      mcpConnectors: async (action, payload) => {
        calls.push([action, payload]);
        if (action === "snapshot") return { servers: connected ? [{ freefall: true, id: "ff", name: "Freefall", status: "connected", transport: "command", command: "freefall", args: ["mcp"], tools: [{ name: "freefall_run_task", policy: "ask", description: "Preview" }] }] : [], log: [] };
        if (action === "addFreefall") { connected = true; return { name: "Freefall", tools: [{ name: "freefall_run_task" }] }; }
        throw new Error("Unexpected MCP action: " + action);
      },
    };
    const mac = node("main");
    await mountCustomConnectors(mac, { ...app, platform: "darwin" });
    assert.match(text(mac), /macOS 14 or later on Apple silicon/);
    assert.doesNotMatch(text(mac), /Windows|Linux|in preview/);
    calls.length = 0;
    await mountCustomConnectors(root, { ...app, platform: "win32" });
    assert.match(text(root), /support on this platform is in preview/);
    assert.doesNotMatch(text(root), /macOS/);
    assert.match(text(root), /Freefall/);
    assert.match(text(root), /opt-in/i);
    for (const view of [mac, root]) assert.match(text(view), /Screen destination unverified.*model provider in Freefall.*cloud-based/);
    const consent = root.querySelectorAll("input").find(input => input.type === "checkbox");
    const executable = root.querySelectorAll("input").find(input => input.type === "text");
    assert.ok(consent, "Freefall requires an explicit consent checkbox");
    assert.ok(executable, "Freefall exposes an optional executable field");
    executable.value = "C:\\Tools\\freefall.exe";
    const connect = findButton(root, "Connect Freefall to Prime");
    assert.ok(connect, "Freefall setup has a Prime connection button");
    assert.equal(connect.disabled, true);
    await connect.onclick();
    assert.equal(calls.length, 1);
    consent.checked = true;
    consent.onchange();
    assert.equal(connect.disabled, false);
    await connect.onclick();
    assert.deepEqual(calls.at(-2), ["addFreefall", { executable: "C:\\Tools\\freefall.exe", consent: true }]);
    assert.match(text(root), /freefall mcp/);
    assert.equal(root.querySelectorAll("select").length, 1);
    assert.equal(root.querySelectorAll("select").some(select => select.children.some(option => option.textContent === "Allow")), false,
      "Freefall must not expose an Allow policy option");
  } finally { global.document = previous; }
});

test("Freefall approval warns about background screen work and cannot be always allowed", async () => {
  const previous = global.document;
  global.document = {
    createElement(tag) { return node(tag); },
    createTextNode(value) { return { textContent: String(value), children: [] }; },
  };
  try {
    const { appendMcpApprovals } = await import("../ui/mcp-connectors.js");
    const pending = { id: "pending-ff", freefall: true, serverId: "ff", serverName: "Freefall", tool: "freefall_run_task", status: "waiting",
      created: new Date().toISOString(), args: { text: "Some text", mode: "background" } };
    const calls = [];
    const container = node("main");
    await appendMcpApprovals(container, { mcpConnectors: async (action, payload) => { calls.push([action, payload]); return { pending: [pending], receipts: [] }; } }, "c1");
    const card = container.children[0];
    assert.match(text(card), /Background/i);
    assert.match(text(card), /Some text/);
    assert.match(text(card), /Screen destination unverified.*model provider in Freefall.*cloud-based/);
    assert.match(text(card), /dry-run/i);
    assert.equal(findButton(card, "Always allow freefall_run_task"), undefined);
    const approve = findButton(card, "Approve once");
    assert.ok(approve);
    await approve.onclick();
    assert.deepEqual(calls.at(-1), ["approve", { pendingId: "pending-ff" }]);
    const decline = findButton(card, "Decline");
    assert.ok(decline);
  } finally { global.document = previous; }
});
