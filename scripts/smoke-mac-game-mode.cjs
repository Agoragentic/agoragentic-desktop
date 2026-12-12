"use strict";
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");
const { createPolicy } = require("../src/game-mode.cjs");
const root = path.resolve(__dirname, "..");
const fixture = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mac-game-mode-")), "TestGame");

async function until(read, predicate, ms = 20000) {
  const start = performance.now();
  let value;
  do {
    value = await read();
    if (predicate(value)) return value;
    await sleep(300);
  } while (performance.now() - start < ms);
  throw Error("Mac Game Mode timeout: " + JSON.stringify(value));
}

async function withMacGame(page, work, { restartMonitor = false } = {}) {
  execFileSync("xcrun", ["swiftc", "native/mac-game-load/GameLoad.swift", "tests/mac-game-load/main.swift", "-o", fixture],
    { cwd: root, timeout: 90000 });
  const policy = createPolicy();
  const reasons = execFileSync(fixture, [], { encoding: "utf8", timeout: 10000 }).trim()
    .split("\n").map(line => policy({ ...JSON.parse(line), cpu: 5 }));
  assert.deepEqual(reasons, ["", "", "High GPU use", "High GPU use", "High GPU use", "High GPU use", ""]);
  const state = () => page.evaluate(async () => (await window.workspace.settings("modelState")).gameMode);
  assert.equal((await state()).mode, "auto");
  const game = spawn(fixture, ["--fullscreen"], { stdio: ["ignore", "ignore", "inherit"] });
  const exited = once(game, "exit");
  try {
    await until(state, s => s.active && s.reason === "Fullscreen app");
    await work();
    if (restartMonitor) await until(state, s => s.mode === "auto" && s.active && s.reason === "Fullscreen app");
    assert.equal((await state()).reason, "Fullscreen app");
  } finally {
    game.kill();
    await exited;
  }
  await until(state, s => s.reason !== "Fullscreen app");
  console.log("Mac Game Mode passed external fullscreen, work and recovery. GPU policy used synthetic Swift statistics.");
}

async function smoke() {
  const app = await require("playwright-core")._electron.launch({
    executablePath: require("electron"), args: [root], timeout: 45000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGORAGENTIC_DESKTOP_TEST: "1",
      AGORAGENTIC_DESKTOP_DATA: path.join(path.dirname(fixture), "profile") }
  });
  try {
    const page = await app.firstWindow();
    const win = await app.browserWindow(page);
    await page.waitForFunction(() => !!window.workspace);
    await win.evaluate(w => { w.show(); w.focus(); w.setSimpleFullScreen(true); });
    assert.ok(await win.evaluate(w => w.isSimpleFullScreen()));
    for (let i = 0; i < 6; i++) {
      await sleep(900);
      const state = await page.evaluate(() => window.workspace.settings("modelState"));
      assert.notEqual(state.gameMode.reason, "Fullscreen app", "Desktop must ignore its own fullscreen window");
    }
    await win.evaluate(w => w.setSimpleFullScreen(false));
    console.log("Ignored Desktop's own fullscreen window.");
    await withMacGame(page, async () => {
      const off = await page.evaluate(() => window.workspace.settings("gameMode", { mode: "off" }));
      assert.equal(off.gameMode.active, false);
      await page.evaluate(() => window.workspace.settings("gameMode", { mode: "auto" }));
    }, { restartMonitor: true });
    await win.evaluate(w => { w.show(); w.focus(); });
    await page.bringToFront();
    await until(() => page.evaluate(() => document.visibilityState), value => value === "visible");
  } finally {
    await app.close();
  }
}

if (require.main === module) smoke().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { withMacGame };
