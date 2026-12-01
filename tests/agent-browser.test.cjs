"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  createAgentBrowser,
  PARTITION,
  partitionFor,
  keyFor,
} = require("../src/agent-browser.cjs");

class FakeWindow extends EventEmitter {
  constructor(options) {
    super();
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
      return { url: this.url, title: "Fixture", text: "fixture", elements: [] };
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
function harness() {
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
  });
  return { app, partitions };
}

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
