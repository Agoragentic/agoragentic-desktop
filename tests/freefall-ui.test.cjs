"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

function node(tag = "div") {
  return {
    tag, attrs: {}, children: [], dataset: {}, className: "", textContent: "", value: "",
    checked: false, hidden: false, disabled: false, type: "",
    focus() { global.document.activeElement = this; },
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

test("each tool label follows the saved policy, with failed saves rolled back", async t => {
  const previous = global.document;
  global.document = { createElement: node, createTextNode: textContent => ({ textContent, children: [] }) };
  t.after(() => { global.document = previous; });
  const { mountCustomConnectors } = await import("../ui/mcp-connectors.js");
  const root = node("main");
  const server = { id: "docs", name: "Test", status: "connected", transport: "http",
    tools: [{ name: "list", policy: "allow" }, { name: "save", policy: "ask" }, { name: "remove", policy: "off" }] };
  const saved = Promise.withResolvers();
  let saves = 0;
  await mountCustomConnectors(root, {
    mcpConnectors: async (action, request) => {
      if (action === "snapshot") return { servers: [server, { ...server, id: "bad", status: "error",
        tools: [{name:"stale",policy:"allow"}] }], log: [] };
      assert.equal(action, "setPolicy");
      assert.equal(request.id, server.id);
      if (++saves === 1) return saved.promise;
      if (saves === 2) throw Error("Save failed");
      return { ...server, id: "wrong" };
    },
  });
  const all = n => [n, ...(n.children || []).flatMap(all)];
  const labels = () => all(root).filter(n => n.className?.startsWith("connector-access ")).map(n => n.textContent);
  assert.deepEqual(labels(), ["Supported", "Supported with approval", "Unavailable", "Unavailable"]);
  const sel = root.querySelectorAll("select")[0];
  sel.value = "ask";
  const saving = sel.onchange();
  assert.equal(sel.disabled, true);
  assert.equal(labels()[0], "Supported");
  server.tools[0].policy = "ask";
  saved.resolve(structuredClone(server));
  await saving;
  assert.equal(sel.disabled, false);
  assert.equal(labels()[0], "Supported with approval");
  for (const value of ["off","allow"]) {
    const current = root.querySelectorAll("select")[0];
    current.value = value;
    await current.onchange();
    assert.equal(root.querySelectorAll("select")[0].value, "ask");
    assert.equal(labels()[0], "Supported with approval");
    assert.equal(root.querySelectorAll("select")[0].disabled, false);
  }
  assert.equal(saves, 3);
});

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
    assert.match(text(root), /Supported with approval/);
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

async function toolPanel(t, respond) {
  const previous = global.document;
  global.document = { createElement: node, createTextNode: textContent => ({ textContent, children: [] }) };
  t.after(() => { global.document = previous; });
  const { mountCustomConnectors } = await import("../ui/mcp-connectors.js");
  const root = node("main");
  const server = { id: "notes", name: "Notes", status: "connected", transport: "http",
    tools: [{ name: "read_notes", policy: "allow" }, { name: "add_note", policy: "ask" }] };
  const calls = [];
  await mountCustomConnectors(root, {
    mcpConnectors: async (action, input) => {
      calls.push(action);
      if (calls.length === 1) return { servers: [server] };
      return respond(action, server, input);
    },
  });
  const change = async () => {
    const select = root.querySelectorAll("select")[0];
    select.value = "off";
    await select.onchange();
  };
  return { root, calls, change };
}

test("tool removed during a policy change disappears without a second save", async t => {
  const { root, calls, change } = await toolPanel(t, (action, server) => {
    if (action === "setPolicy") throw Error("That tool is gone. Refresh the connector.");
    return { servers: [{ ...server, tools: server.tools.slice(1) }] };
  });
  await change();
  assert.doesNotMatch(text(root), /read_notes/);
  assert.match(text(root), /add_note.*Supported with approval/);
  assert.match(text(root), /That tool is gone/);
  assert.deepEqual(calls, ["snapshot", "setPolicy", "snapshot"]);
});

test("lost policy acknowledgement displays the current policy from local state", async t => {
  const { root, calls, change } = await toolPanel(t, (action, server) => {
    if (action === "setPolicy") return { ...server, id: "other" };
    return { servers: [{ ...server, tools: [{ name: "read_notes", policy: "off" }] }] };
  });
  await change();
  assert.match(text(root), /read_notes Unavailable/);
  assert.equal(root.querySelectorAll("select")[0].value, "off");
  assert.deepEqual(calls, ["snapshot", "setPolicy", "snapshot"]);
});

test("unreadable policy state removes old access claims and allows a refresh", async t => {
  const { root, calls, change } = await toolPanel(t, (action, server) => {
    if (action === "refresh") return server;
    throw Error("State unavailable");
  });
  await change();
  assert.doesNotMatch(text(root), /Supported/);
  assert.equal(root.querySelectorAll("select").length, 0);
  assert.match(text(root), /Refresh/);
  await findButton(root, "Refresh").onclick();
  assert.match(text(root), /read_notes Supported/);
  assert.deepEqual(calls, ["snapshot", "setPolicy", "snapshot", "refresh"]);
});

test("failed discovery reports the error even when refresh resolves normally", async t => {
  const { root } = await toolPanel(t, (action, server) => {
    const offline = { ...server, status: "error", error: "Unavailable now" };
    return action === "snapshot" ? { servers: [offline] } : offline;
  });
  await findButton(root, "Refresh").onclick();
  assert.doesNotMatch(text(root), /Refreshed\./);
  assert.doesNotMatch(text(root), /Supported/);
  assert.match(text(root), /Unavailable now/);
});

test("confirmed policy updates also reflect disconnected sibling tools", async t => {
  const { root, calls, change } = await toolPanel(t, (action, server) => ({
    ...server, status: "error", error: "Disconnected", tools: [{ name: "read_notes", policy: "off" }, server.tools[1]],
  }));
  await change();
  assert.doesNotMatch(text(root), /Supported/);
  assert.match(text(root), /Disconnected/);
  assert.deepEqual(calls, ["snapshot", "setPolicy"]);
});

test("remove blocks edits and refresh until its one in-flight request completes", async t => {
  const previous = global.confirm;
  global.confirm = () => true;
  t.after(() => { global.confirm = previous; });
  const removal = Promise.withResolvers();
  const { root, calls, change } = await toolPanel(t, (action, server) => {
    if (action === "remove") return removal.promise;
    return action === "snapshot" ? { servers: [] } : server;
  });
  const refresh = findButton(root, "Refresh");
  const removing = findButton(root, "Remove").onclick();
  assert.equal(refresh.disabled, true);
  assert.ok(root.querySelectorAll("select").every(control => control.disabled));
  await refresh.onclick();
  await change();
  assert.deepEqual(calls, ["snapshot", "remove"]);
  removal.resolve(true);
  await removing;
  assert.doesNotMatch(text(root), /read_notes|Supported/);
  assert.deepEqual(calls, ["snapshot", "remove", "snapshot"]);
});

test("failed view reload leaves the last card able to retry", async t => {
  const { root, calls } = await toolPanel(t, (action, server) => {
    if (action === "snapshot") throw Error("Could not read settings");
    return { ...server, tools: [] };
  });
  await findButton(root, "Add connector").onclick();
  assert.match(text(root), /Could not read settings/);
  await findButton(root, "Refresh").onclick();
  assert.doesNotMatch(text(root), /read_notes/);
  assert.deepEqual(calls, ["snapshot", "snapshot", "refresh"]);
});

test("an old card cannot overwrite a replacement view after a delayed response", async t => {
  const waiting = Promise.withResolvers();
  const { root, calls, change } = await toolPanel(t, (action, server) => {
    if (action === "setPolicy") return waiting.promise;
    return { servers: [{ ...server, tools: [] }] };
  });
  const saving = change();
  await findButton(root, "Add connector").onclick();
  waiting.resolve({ id: "notes", status: "connected", tools: [{ name: "read_notes", policy: "off" }] });
  await saving;
  assert.doesNotMatch(text(root), /read_notes|Supported/);
  assert.deepEqual(calls, ["snapshot", "setPolicy", "snapshot"]);
});

test("failed refresh cannot claim that cached tools are still available", async t => {
  const { root, calls } = await toolPanel(t, (action, server) => {
    if (action === "refresh") throw Error("Could not reach connector");
    return { servers: [server] };
  });
  await findButton(root, "Refresh").onclick();
  assert.doesNotMatch(text(root), /Supported/);
  assert.match(text(root), /Could not reach connector/);
  assert.deepEqual(calls, ["snapshot", "refresh"]);
});
