"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createMcpConnectors } = require("../src/mcp-connectors.cjs");
const {
  createAgentBrowser,
  PARTITION,
  partitionFor,
  keyFor,
} = require("../src/agent-browser.cjs");

class FakeWindow extends EventEmitter {
  constructor(options) {
    super();
    this.id = (FakeWindow.last?.id || 0) + 1;
    FakeWindow.last = this;
    this.options = options;
    this.visible = Boolean(options.show);
    this.destroyed = false;
    this.url = "";
    this.webContents = new EventEmitter();
    this.webContents.setWindowOpenHandler = () => {};
    this.webContents.getURL = () => this.url;
    this.webContents.getTitle = () => "Fixture";
    this.webContents.getUserAgent = () => "Electron/45 Chrome";
    this.webContents.isLoading = () => false;
    this.webContents.executeJavaScriptInIsolatedWorld = async () => {
      if (FakeWindow.delay)
        await new Promise((resolve) => setTimeout(resolve, FakeWindow.delay));
      return {
        url: this.url,
        title: "Fixture",
        text: "fixture",
        elements: [{ id: "1", kind: "link", label: this.url, href: this.url + "/next" }],
      };
    };
  }
  async loadURL(url) {
    this.url = url;
    this.webContents.emit("did-navigate", {}, url);
    this.webContents.emit("did-stop-loading");
    return this;
  }
  show() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
  }
  focus() {}
  isVisible() {
    return this.visible;
  }
  isDestroyed() {
    return this.destroyed;
  }
  close() {
    this.destroyed = true;
    this.emit("closed");
  }
  destroy() {
    this.close();
  }
}
function harness(options = {}) {
  const partitions = [];
  const session = {
    fromPartition(partition) {
      partitions.push(partition);
      return {
        setPermissionRequestHandler() {},
        clearStorageData: async () => {},
      };
    },
  };
  const app = createAgentBrowser({
    BrowserWindow: FakeWindow,
    session,
    trustCheck: async () => null,
    queueApproval: () => "approval",
    onChange: () => {},
    ...options,
  });
  return { app, partitions };
}

test("browser approval distinguishes pre-click validation from post-click uncertainty", async () => {
  const who = { agentId: "orbit", agentName: "Orbit", conversationId: "c" };
  const state = { conversations: [{ id: "c", messages: [] }] };
  let app, clicks = 0, buttonVisible = true, failAfterClick = false, explicit = false, allowed = true;
  const mcp = createMcpConnectors({
    getState: () => structuredClone(state),
    updateState: fn => fn(state),
    builtins: { "builtin:browser": (tool, args, identity) => app.runApproved(tool, args, identity) },
  });
  ({ app } = harness({
    queueApproval: mcp.queue, withdrawApproval: mcp.withdraw, heldApproval: mcp.heldApproval,
    runAuthorized: mcp.runAuthorized,
    trustCheck: async () => ({ decision: explicit ? "allow" : "ask" }), allowed: () => allowed,
  }));
  const tools = Object.fromEntries(app.tools(who).map(row => [row.wire, row]));
  await tools.browser_open.execute({ url: "https://synthetic.invalid" });
  FakeWindow.last.webContents.executeJavaScriptInIsolatedWorld = async (_world, [{ code }]) => {
    if (code.includes("e.click()")) {
      clicks++;
      if (explicit) assert.ok(state.mcpConnectors.pending[0].dispatchedAt);
      return true;
    }
    if (failAfterClick && clicks) throw Error("Synthetic renderer failed after submitting");
    return {
      url: FakeWindow.last.url, title: "Fixture", text: "",
      elements: buttonVisible ? [{ id: "1", kind: "button", label: "Post fixture", form: {} }] : [],
    };
  };
  await tools.browser_read.execute({});
  const missing = await tools.browser_click.execute({ id: "1" });
  buttonVisible = false;
  const refused = await mcp.rpc("approve", { pendingId: missing.pendingId });
  assert.equal(refused.status, "failed");
  assert.equal(clicks, 0);

  buttonVisible = true;
  await tools.browser_read.execute({});
  const ready = await tools.browser_click.execute({ id: "1" });
  failAfterClick = true;
  const uncertain = await mcp.rpc("approve", { pendingId: ready.pendingId });
  assert.equal(uncertain.status, "unknown");
  assert.equal(clicks, 1);
  assert.equal((await mcp.rpc("snapshot", { conversationId: "c" })).receipts.find(row => row.id === ready.pendingId).status, "unknown");
  await assert.rejects(mcp.rpc("approve", { pendingId: ready.pendingId }), /already handled/);
  explicit = true;
  assert.equal((await tools.browser_click.execute({ id: "1" })).effectStatus, "unknown");
  assert.equal(clicks, 1);

  await mcp.rpc("reconcile", { pendingId: ready.pendingId, conversationId: "c", outcome: "not_performed" });
  explicit = false;
  const revoked = await tools.browser_click.execute({ id: "1" });
  allowed = false;
  assert.equal((await mcp.rpc("approve", { pendingId: revoked.pendingId })).status, "failed");
  assert.equal(clicks, 1);

  explicit = true;
  allowed = true;
  await assert.rejects(tools.browser_click.execute({ id: "1" }), { effectStatus: "unknown" });
  const trusted = (await mcp.rpc("snapshot", { conversationId: "c" })).receipts.find(row => row.authorization === "trusted-request");
  assert.equal(trusted.status, "unknown");
  assert.equal((await tools.browser_click.execute({ id: "1" })).receiptId, trusted.id);
  assert.equal(clicks, 2);
});

test("keeps the legacy default profile but deterministically isolates agent profiles", () => {
  assert.equal(keyFor({}), "default");
  assert.equal(keyFor({ agentId: "orbit" }), "agent:orbit");
  assert.equal(partitionFor("default"), PARTITION);
  assert.match(
    partitionFor("agent:orbit"),
    /^persist:agoragentic-agent-browser-[0-9a-f]{20}$/,
  );
  assert.notEqual(partitionFor("agent:orbit"), partitionFor("agent:quill"));
});

test("creates one persistent window per agent and exposes control state", async () => {
  const h = harness();
  await h.app.rpc("show", { agentId: "orbit" });
  await h.app.rpc("show", { agentId: "quill" });
  const state = await h.app.rpc("status");
  assert.equal(state.agents.length, 2);
  assert.deepEqual(state.agents.map((a) => a.agentId).sort(), [
    "orbit",
    "quill",
  ]);
  assert.equal(new Set(h.partitions).size, 2);
  assert.equal(
    state.agents.every((a) => a.control === "agent"),
    true,
  );
});

test("takeover blocks agent browser actions until the user returns control", async () => {
  const h = harness();
  const who = { agentId: "orbit", agentName: "Orbit", conversationId: "c1" };
  await h.app.rpc("show", { agentId: "orbit" });
  await h.app.rpc("takeover", { agentId: "orbit" });
  await assert.rejects(
    () => h.app.tools(who)[0].execute({ url: "https://example.test" }),
    /taken over/,
  );
  const returned = await h.app.rpc("returnControl", { agentId: "orbit" });
  assert.equal(
    returned.agents.find((a) => a.agentId === "orbit").control,
    "agent",
  );
});

test("takeover fences an in-flight page read instead of allowing a late result", async () => {
  const h = harness();
  const who = { agentId: "orbit", agentName: "Orbit", conversationId: "c1" };
  FakeWindow.delay = 30;
  const opening = h.app.tools(who)[0].execute({ url: "https://example.test" });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await h.app.rpc("takeover", { agentId: "orbit" });
  await assert.rejects(opening, /control changed|taken over/);
  FakeWindow.delay = 0;
});

test("browser identities bind reads and page-local element ids to host navigation context", async () => {
  const h = harness();
  const who = { agentId: "orbit", agentName: "Orbit", conversationId: "c1" };
  const tools = Object.fromEntries(h.app.tools(who).map((tool) => [tool.wire, tool]));
  await tools.browser_open.execute({ url: "https://one.test" });
  const firstRead = tools.browser_read.identity({});
  const firstClick = tools.browser_click.identity({ id: "1" });
  assert.equal(tools.browser_read.trustedReadOnly, true);
  await tools.browser_open.execute({ url: "https://two.test" });
  const secondRead = tools.browser_read.identity({});
  const secondClick = tools.browser_click.identity({ id: "1" });
  assert.notDeepEqual(firstRead, secondRead);
  assert.notDeepEqual(firstClick, secondClick);
  assert.equal(firstClick.elementId, secondClick.elementId);
  assert.notEqual(firstClick.page, secondClick.page);
  assert.equal(tools.browser_click.trustedReadOnly, false);
});

test("spontaneous navigation invalidates element ids until a fresh read", async () => {
  const h = harness();
  const tools = Object.fromEntries(h.app.tools({ agentId: "orbit" }).map(t => [t.wire, t]));
  await tools.browser_open.execute({ url: "https://one.test" });
  await FakeWindow.last.loadURL("https://two.test");
  assert.throws(() => tools.browser_click.identity({ id: "1" }), /Read the page again/);
  await assert.rejects(tools.browser_click.execute({ id: "1" }), /Read the page again/);
  await tools.browser_read.execute({});
  assert.equal(tools.browser_click.identity({ id: "1" }).page, "https://two.test");
});

test("navigation during a page read cannot publish a stale snapshot", async () => {
  const h = harness();
  const tools = Object.fromEntries(h.app.tools({ agentId: "orbit" }).map(t => [t.wire, t]));
  await tools.browser_open.execute({ url: "https://one.test" });
  FakeWindow.delay = 30;
  try {
    const reading = tools.browser_read.execute({});
    await new Promise(resolve => setTimeout(resolve, 5));
    await FakeWindow.last.loadURL("https://two.test");
    await assert.rejects(reading, /page changed while reading/);
    assert.throws(() => tools.browser_click.identity({ id: "1" }), /Read the page again/);
  } finally { FakeWindow.delay = 0; }
});

test("a trust-check delay cannot apply a click to a newly navigated page", async () => {
  const h = harness({ trustCheck: async () => {
    await FakeWindow.last.loadURL("https://two.test");
    return { decision: "allow", quote: "Send it" };
  } });
  const tools = Object.fromEntries(h.app.tools({ agentId: "orbit" }).map(t => [t.wire, t]));
  await tools.browser_open.execute({ url: "https://one.test" });
  const win = FakeWindow.last;
  let effects = 0;
  win.webContents.executeJavaScriptInIsolatedWorld = async (_world, scripts) => {
    if (scripts[0].code.includes(".click()")) { effects++; return true; }
    return { url: win.url, title: "Fixture", text: "fixture", elements: [{ id: "1", kind: "button", label: "Send", submits: true }] };
  };
  await tools.browser_read.execute({});
  await assert.rejects(tools.browser_click.execute({ id: "1" }), /Read the page again/);
  assert.equal(effects, 0);
});

test("a task cannot return another window or reuse stale browser ownership", async () => {
  const h=harness();
  await h.app.rpc("show",{agentId:"orbit"});
  const state=await h.app.rpc("show",{agentId:"quill"});
  const first=state.agents.find(a=>a.agentId==="orbit");
  const route={agentId:"orbit",windowId:first.windowId,controlEpoch:first.controlEpoch};
  const taken=await h.app.rpc("takeover",route);
  assert.equal(taken.agents.find(a=>a.agentId==="quill").control,"agent");
  await assert.rejects(h.app.rpc("returnControl",route),/ownership changed/);
  await assert.rejects(h.app.rpc("returnControl",{...route,agentId:"quill"}),/ownership changed/);
  const current=taken.agents.find(a=>a.agentId==="orbit");
  assert.equal(current.control,"user");
  await h.app.rpc("returnControl",{...route,controlEpoch:current.controlEpoch});
});
