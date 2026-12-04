"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function node(tag) {
  return {
    tag, children: [], dataset: {}, attributes: {}, events: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; this.textContent = ""; },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener(key, callback) { this.events[key] = callback; },
    querySelectorAll() { return flatten(this).filter(item => item.dataset.workKey); },
    focus() {},
  };
}
const flatten = element => typeof element === "string" ? [] : [element, ...element.children.flatMap(flatten)];
const words = element => typeof element === "string" ? element : [element.textContent, ...element.children.map(words)].filter(Boolean).join(" ");

test("the Work view renders actual status and only navigates to the originating chat or goal", async () => {
  const original = global.document;
  let view;
  global.document = { activeElement: null, createElement: node };
  try {
    const filename = path.resolve(__dirname, "../ui/work-overview.js");
    const source = fs.readFileSync(filename).toString("base64");
    const { mountWorkOverview } = await import("data:text/javascript;base64," + source);
    const host = node("main");
    const calls = [];
    let unreachable = false;
    const report = {
      scanWorker: { status: "stale", lastHeartbeatAt: "2026-12-04T14:00:00.000Z" },
      groups: [
        { id: "attention", total: 1, rows: [{ id: "request", kind: "Connector approval", title: "Review request", status: "Outcome unknown",
          owner: null, model: null, lastActivity: null, nextCheckAt: null, conversationId: "source-chat" }] },
        { id: "active", total: 1, rows: [{ id: "goal", kind: "Prime goal", title: "Daily report", status: "Running",
          owner: "Prime", model: null, lastActivity: null, nextCheckAt: null, goalId: "source-goal" }] },
        { id: "scheduled", total: 0, rows: [] },
      ],
    };
    view = mountWorkOverview(host, {
      app: {
        async workInbox(action) { calls.push(["rpc", action]); if (unreachable) throw Error("fixture"); return report; },
        openChat(id) { calls.push(["chat", id]); },
      },
      openGoal(id) { calls.push(["goal", id]); },
    });
    await view.refresh();
    assert.deepEqual(calls, [["rpc", "overview"]]);
    assert.match(words(host), /Scan worker heartbeat stale/);
    assert.match(words(host), /Outcome unknown.*Owner Unknown.*Model Not recorded/);
    const controls = () => flatten(host).filter(item => item.tag === "button");
    controls().find(item => item.textContent === "Open chat").events.click();
    controls().find(item => item.textContent === "Open goal").events.click();
    assert.deepEqual(calls.slice(1), [["chat", "source-chat"], ["goal", "source-goal"]]);
    assert.ok(!controls().some(item => /Approve|Decline|Cancel|Delete/.test(item.textContent)));
    controls().find(item => item.textContent === "Needs attention").events.click();
    assert.match(words(host), /Review request/);
    assert.doesNotMatch(words(host), /Daily report/);
    unreachable = true;
    await view.refresh();
    assert.match(words(host), /Could not refresh Work.*last loaded activity.*Review request/);
    view.dispose();
    const callCount = calls.length;
    await view.refresh();
    assert.equal(calls.length, callCount);
  } finally { view?.dispose(); global.document = original; }
});
