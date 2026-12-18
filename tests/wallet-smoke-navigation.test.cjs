"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { openWalletSettings } = require("../scripts/wallet-smoke-navigation.cjs");

// A locator can report visible and enabled even with a hidden native window.
function fixture({ minimized = false, disabled, setupComplete = true, blocked = false } = {}) {
  let shown = false, focused = false, front = false, ready = false;
  const clicks = [], seen = [];
  const win = {
    isMinimized: () => minimized,
    restore() { assert.ok(minimized); minimized = false; },
    show() { shown = true; },
    focus() { focused = !minimized && shown; },
  };
  const workspace = { settings(action) { assert.equal(action, "get"); return { setupComplete }; } };
  const page = {
    bringToFront() { front = focused; },
    waitForFunction(predicate) {
      const check = (hidden, readyState, bridge) => vm.runInNewContext(`(${predicate})()`, {
        document: { hidden, readyState }, window: { workspace: bridge },
      });
      assert.equal(check(true, "complete", workspace), false);
      assert.equal(check(false, "loading", workspace), false);
      assert.equal(check(false, "complete", null), false);
      ready = check(!front, "complete", workspace);
      if (!ready) throw Error("Renderer is still hidden");
    },
    evaluate(fn) {
      assert.ok(ready, "wait for renderer before calling the preload bridge");
      return vm.runInNewContext(`(${fn})()`, { window: { workspace } });
    },
    getByRole(role, { name, exact }) {
      assert.equal(role, "button");
      assert.equal(exact, true);
      return {
        waitFor({ state }) {
          assert.equal(state, "visible");
          assert.equal(name, ["Settings", "Wallet & agent funding", "Other wallets · QR"][clicks.length]);
          seen.push(name);
        },
        isEnabled: () => name !== disabled,
        click(options) {
          assert.ok(ready && !options?.force);
          clicks.push(name);
          if (blocked) throw Error("Input intercepted");
        },
      };
    },
  };
  const desktop = { browserWindow(target) {
    assert.equal(target, page);
    return { evaluate: fn => fn(win) };
  } };
  return { run: () => openWalletSettings(desktop, page), clicks, seen };
}

test("wallet navigation activates each launch's hidden or minimized window before real input", async () => {
  for (const minimized of [false, true]) {
    const app = fixture({ minimized });
    await app.run();
    assert.deepEqual(app.clicks, ["Settings", "Wallet & agent funding"]);
    assert.deepEqual(app.seen, [...app.clicks, "Other wallets · QR"]);
  }
});

test("wallet navigation rejects incomplete setup, disabled buttons and intercepted input without retry", async () => {
  for (const [options, reason, clicks] of [
    [{ setupComplete: false }, /generic setup/, []],
    [{ disabled: "Settings" }, /Settings must be enabled/, []],
    [{ disabled: "Wallet & agent funding" }, /funding must be enabled/, ["Settings"]],
    [{ blocked: true }, /Input intercepted/, ["Settings"]],
  ]) {
    const app = fixture(options);
    await assert.rejects(app.run, reason);
    assert.deepEqual(app.clicks, clicks);
  }
});
