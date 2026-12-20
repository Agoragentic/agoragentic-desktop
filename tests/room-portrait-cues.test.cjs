"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { roomActivity } = require("../src/room-activity.cjs");

// Exercise the real snapshot, renderer, portrait selection and motion budget.
// Record canvas crops and gesture requests without a browser or media decoder.
class Element {
  constructor(tag) { this.tag = tag; }
  children = [];
  dataset = {};
  className = "";
  classList = { add: name => { this.className += " " + name; } };
  get isConnected() { return this.tag === "main" || !!this.parent?.isConnected; }
  append(...nodes) { for (const node of nodes) node.parent = this; this.children.push(...nodes); }
  prepend(...nodes) { for (const node of nodes) node.parent = this; this.children.unshift(...nodes); }
  replaceChildren(...nodes) {
    for (const node of this.children) node.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  setAttribute(name, value) { this[name] = String(value); }
  toggleAttribute(name, on) { if (on) this[name] = ""; else delete this[name]; }
  getContext() { return { drawImage: (img, ...crop) => { this.crop = crop; } }; }
  animations = 0;
  animate() { this.animations++; return { cancel() {} }; }
  querySelectorAll(selector) {
    const [tag, cls] = selector.split(".");
    const matches = [];
    for (const child of this.children) {
      if ((!tag || tag === child.tag) && (!cls || child.className.split(" ").includes(cls))) matches.push(child);
      matches.push(...child.querySelectorAll(selector));
    }
    return matches;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
}

test("room portrait cues follow the room snapshot and respect playback limits", async t => {
  // Import before installing the DOM so page-wide hover and idle timers never start.
  const { mountRoomActivity } = await import("../ui/room-activity.js");
  const { PORTRAIT_NAMES } = await import("../ui/agent-portraits-100.js");
  const video = await import("../ui/avatar-video.js");
  const media = new EventTarget();
  let motion = "normal";
  const win = Object.assign(new EventTarget(), {
    matchMedia: () => media, localStorage: { getItem: () => motion },
  });
  const doc = Object.assign(new EventTarget(), {
    createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    createTextNode: textContent => Object.assign(new Element("#text"), { textContent }),
  });
  let panel;
  t.after(() => { panel?.dispose(); win.dispatchEvent(new Event("beforeunload")); });
  for (const [name, value] of Object.entries({
    window: win, document: doc, sessionStorage: { getItem: () => "open", setItem() {} },
    Image: class { set src(url) { queueMicrotask(() => this.onload()); } },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }

  const host = new Element("main");
  const owner = { id: "a", name: "Editor", avatarSeed: 1 };
  const goal = { id: "g", roomId: "r", conversationId: "c", objective: "Review", memberAgentIds: ["a"] };
  const state = {
    conversations: [{ id: "c", roomId: "r", messages: [] }],
    roomLibrary: { rooms: [{ id: "r", ownerAgentId: owner.id }] },
    workspace: { agents: [owner, { id: "b", name: "Scout", avatarSeed: 7 }] },
    roomGoals: [],
  };
  let notify;
  const mount = () => mountRoomActivity({ host, roomId: "r", conversationId: "c", api: {
    roomActivity: (_, { conversationId }) => roomActivity(state, conversationId),
    onBrief(fn) { notify = fn; return () => { notify = null; }; },
  } });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  panel = mount();
  await flush();

  async function show(status, extra = {}) {
    state.roomGoals = [{ ...goal, status, ...extra }];
    notify();
    await flush();
    const row = host.querySelector(".room-task-row");
    assert.ok(row, host.querySelector(".room-activity-empty")?.textContent);
    const avatar = row.querySelector(".agent-avatar");
    const label = row.querySelector(".room-task-state");
    const canvas = avatar.querySelector("canvas.generated-avatar");
    assert.equal(avatar.dataset.pose, label.dataset.cue);
    assert.equal(label.dataset.active, String(label.dataset.cue === "working"));
    assert.equal(canvas.dataset.cheer, undefined, "video portraits must not queue procedural cheers");
    return { avatar, label, canvas };
  }

  await t.test("all 100 animals retain the right sheet cell and loop across work and outcomes", async () => {
    assert.equal(PORTRAIT_NAMES.length, 100);
    const outcomes = [
      ["completed", "complete"], ["failed", "error"], ["interrupted", "error"],
      ["unconfirmed", "uncertain"], ["stale", "uncertain"], ["proposed", "review"],
      ["declined", "stopped"], ["stopped", "stopped"], ["cancelled", "stopped"],
      ["skipped", "stopped"], ["cancelling", "stopped"], ["approved", "waiting"],
      ["pending", "waiting"], ["submitting", "waiting"],
      ...[{ code: "foreground-priority" }, { code: "server-busy" }, { reason: "game mode" },
        { reason: "telemetry" }, { reason: "gpu" }, { reason: "engine" }, {}]
        .map(resourceWait => ["running", "waiting", { resourceWait }]),
    ];
    const labels = new Set();
    for (const [i, species] of PORTRAIT_NAMES.entries()) {
      owner.avatarSeed = i + 1;
      const crop = [(i % 10) * 192, Math.floor(i / 10) * 192, 192, 192, 0, 0, 192, 192];
      for (const start of ["running", "sending"]) {
        for (const [status, cue, extra] of outcomes) {
          const active = await show(start);
          assert.equal(active.label.textContent, start === "running" ? "Working" : "Sending");
          assert.equal(active.avatar.dataset.pose, "working");
          assert.equal(active.avatar.dataset.activeRoomAgent, owner.id);
          assert.equal(active.canvas.dataset.avatarLoopState, "working");
          assert.equal(active.avatar.animations, 0);
          const summary = host.querySelector(".room-working").querySelector("canvas.generated-avatar");
          assert.equal(summary.dataset.avatarLoopState, "working");
          const result = await show(status, extra);
          for (const canvas of [active.canvas, summary, result.canvas]) {
            assert.equal(canvas.dataset.avatarLoop, String(i + 1));
            assert.equal(canvas.title, species);
            assert.deepEqual(canvas.crop, crop);
          }
          assert.equal(result.canvas.dataset.avatarLoopState, "idle");
          assert.equal(result.label.dataset.cue, cue);
          labels.add(result.label.textContent);
          assert.equal(result.avatar.animations, status === "completed" ? 1 : 0, species + " / " + status);
          assert.equal(host.querySelector(".room-working").children.length, 0);
        }
      }
    }
    assert.equal(labels.size, 21, "each outcome has a distinct visible status");
  });

  await t.test("history, a different owner and a remounted panel never inherit a nod", async () => {
    await show("running", { memberAgentIds: ["b"] });
    assert.equal((await show("completed")).avatar.animations, 0);
    await show("running");
    panel.dispose();
    host.replaceChildren();
    state.roomGoals = [{ ...goal, status: "completed" }];
    panel = mount();
    await flush();
    assert.equal(host.querySelector(".room-task-row").querySelector(".agent-avatar").animations, 0);
    await show("running");
    assert.equal((await show("completed")).avatar.animations, 1);
    assert.equal((await show("completed", { updatedAt: "later" })).avatar.animations, 0);
  });

  await t.test("hiding the window or losing a snapshot breaks the completion sequence", async () => {
    await show("running");
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    state.roomGoals = [{ ...goal, status: "completed" }];
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await flush();
    const row = host.querySelector(".room-task-row");
    assert.equal(row.querySelector(".room-task-state").textContent, "Completed");
    assert.equal(row.querySelector(".agent-avatar").animations, 0);

    await show("running");
    const rooms = state.roomLibrary.rooms;
    state.roomLibrary.rooms = [];
    notify();
    await flush();
    assert.equal(host.querySelector(".room-activity-glance").textContent, "Unavailable");
    state.roomLibrary.rooms = rooms;
    assert.equal((await show("completed")).avatar.animations, 0);
  });

  await t.test("completion stays legible without motion and suppressed gestures never replay", async () => {
    const details = host.querySelector("details");
    for (const toggle of [
      on => { details.open = !on; },
      on => { motion = on ? "off" : "normal"; },
      on => { media.matches = on; },
      on => video.updateAvatarResourceState({ level: on ? "constrained" : "normal" }),
      on => video.updateAvatarResourceState({ level: on ? "critical" : "normal" }),
      on => video.updateAvatarModelState({ gameMode: { active: on } }),
      on => video.setAvatarVideoResourcePaused(on),
    ]) {
      await show("sending");
      toggle(true);
      const done = await show("completed");
      assert.equal(done.label.textContent, "Completed");
      assert.equal(done.avatar.animations, 0);
      toggle(false);
      assert.equal((await show("completed", { updatedAt: "later" })).avatar.animations, 0);
    }
    await show("sending");
    assert.equal((await show("completed")).avatar.animations, 1);
  });
});
