"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDesktopTray, statusLabel } = require("../src/desktop-tray.cjs");

function fakeTray() {
  const events = new Map();
  return {
    tooltips: [], menus: [], popups: 0, destroyed: false,
    on(name, fn) { events.set(name, fn); },
    emit(name, ...args) { events.get(name)?.(...args); },
    setContextMenu(menu) { this.menus.push(menu); },
    setToolTip(value) { this.tooltips.push(value); },
    popUpContextMenu() { this.popups += 1; },
    destroy() { this.destroyed = true; this.emit("destroy"); },
  };
}
function harness(status = {}) {
  const tray = fakeTray(), templates = [], calls = [], errors = [];
  const Menu = { buildFromTemplate(items) { templates.push(items); return { items }; } };
  const actions = Object.fromEntries(["open", "connections", "setPreventSleep", "setKeepAwake", "backgroundOnClose", "logs", "saveDiagnostics", "restartToUpdate", "quit"]
    .map(name => [name, value => { calls.push([name, value]); }]));
  const h = createDesktopTray({ Tray: function Tray() { return tray; }, Menu, nativeImage: { createFromPath: p => ({ path: p }) }, iconPath: "brand.png", platform: "win32", getStatus: () => status, actions, onError: e => errors.push(e) });
  return { ...h, tray, templates, calls, errors, status };
}
const find = (h, label) => h.templates.at(-1).find(item => item.label === label);

test("labels are truthful and status-only refreshes do not rebuild", () => {
  assert.equal(statusLabel({}), "Idle");
  assert.equal(statusLabel({ active: 2 }), "Working");
  assert.equal(statusLabel({ attention: true, active: 2 }), "Working · Needs attention");
  const h = harness({ active: 0, attention: false, preventSleep: false, keepAwake: true });
  assert.equal(h.templates.length, 1);
  h.refresh({ active: 0, attention: false, preventSleep: false, keepAwake: true });
  assert.equal(h.templates.length, 1);
  h.refresh({ active: 1, attention: false, preventSleep: false, keepAwake: true });
  assert.equal(h.templates.length, 2);
  assert.match(h.tray.tooltips.at(-1), /Working/);
  h.refresh({ active: 1, awake: true, keepAwake: true });
  assert.match(h.tray.tooltips.at(-1), /keeping this computer awake/);
  h.refresh({ active: 1, awake: false, keepAwake: true });
  assert.doesNotMatch(h.tray.tooltips.at(-1), /keeping this computer awake/);
});

test("Windows click opens menu and double click opens the app", () => {
  const h = harness();
  h.tray.emit("click");
  h.tray.emit("double-click");
  assert.equal(h.tray.popups, 1);
  assert.deepEqual(h.calls, [["open", undefined]]);
});

test("menu controls invoke scoped actions and optional update", () => {
  const h = harness({ preventSleep: true, keepAwake: false, backgroundOnClose: false, updateReady: true });
  find(h, "Connections…").click();
  find(h, "Prevent sleep until quit").click({ checked: false });
  find(h, "Keep awake while agents work").click({ checked: true });
  find(h, "Keep working when window closes").click({ checked: true });
  find(h, "Show Logs").click();
  find(h, "Save Diagnostics…").click();
  find(h, "Restart to Update").click();
  find(h, "Quit Agoragentic Desktop").click();
  assert.deepEqual(h.calls, [["connections", undefined], ["setPreventSleep", false], ["setKeepAwake", true], ["backgroundOnClose", true], ["logs", undefined], ["saveDiagnostics", undefined], ["restartToUpdate", undefined], ["quit", undefined]]);
});

test("async action errors reach onError and dispose fences actions", async () => {
  const h = harness();
  h.calls.length = 0;
  h.actions = null;
  const first = h.templates[0].find(item => item.label === "Open Agoragentic Desktop");
  // Replace the action through a fresh controller to exercise the async rejection path.
  const errors = [];
  const t = fakeTray();
  const controller = createDesktopTray({ Tray: function Tray() { return t; }, Menu: { buildFromTemplate: items => ({ items }) }, platform: "darwin", getStatus: () => ({}), actions: { open: async () => { throw Error("open failed"); } }, onError: error => errors.push(error) });
  controller.menu.items.find(item => item.label === "Open Agoragentic Desktop").click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(errors[0].message, "open failed");
  controller.dispose();
  controller.refresh({ active: 4 });
  assert.equal(t.destroyed, true);
});

test("macOS uses its native menu and keeps Open and double-click available", () => {
  const tray = fakeTray();
  let opens = 0;
  const controller = createDesktopTray({ Tray: function () { return tray; }, Menu: { buildFromTemplate: items => ({ items }) },
    platform: "darwin", actions: { open: () => opens++ } });
  tray.emit("click");
  assert.equal(tray.popups, 0); // setContextMenu owns the macOS menu interaction.
  assert.equal(opens, 0);
  controller.menu.items.find(item => item.label === "Open Agoragentic Desktop").click();
  tray.emit("double-click");
  assert.equal(opens, 2);
  const oldOpen = controller.menu.items.find(item => item.label === "Open Agoragentic Desktop").click;
  controller.dispose(); oldOpen();
  assert.equal(opens, 2);
});
