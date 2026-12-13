"use strict";
// Run the shipping helper and policy while a separate Metal process is busy.
const { spawn, execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const { setTimeout: sleep } = require("node:timers/promises");
const { createGameMode } = require("../src/game-mode.cjs");
const path = require("node:path");
const exe = path.join(require("node:fs").mkdtempSync(path.join(require("node:os").tmpdir(), "gpu-load-")), "compute");
execFileSync("xcrun", ["swiftc", "-O", "tests/mac-game-load/MetalLoad.swift", "-o", exe], { timeout: 90000 });
const samples = [], reasons = [];
let meter;
const game = createGameMode({
  binary: process.argv[2],
  onChange: state => reasons.push(state.reason),
  launch(...args) {
    meter = spawn(...args);
    createInterface({ input: meter.stdout }).on("line", line => {
      const sample = JSON.parse(line);
      assert.deepEqual(Object.keys(sample).sort(), ["fullscreen", "gpu"]);
      assert.equal(typeof sample.fullscreen, "boolean");
      assert.ok(sample.gpu === null || (Number.isFinite(sample.gpu) && sample.gpu >= 0 && sample.gpu <= 100));
      samples.push(sample.gpu);
    });
    return meter;
  }
});
(async () => {
  game.setMode("auto");
  const exited = once(meter, "exit");
  try {
    const load = spawn(exe, [], { stdio: "inherit", timeout: 45000 });
    assert.equal((await once(load, "exit"))[0], 0);
    await sleep(4500);
    console.log("Native GPU samples", JSON.stringify(samples), "Game Mode reasons", JSON.stringify(reasons));
    assert.ok(samples.length >= 2, "native helper did not report");
    if (samples.some((v,i) => v >= 80 && samples[i+1] >= 80)) assert.ok(reasons.includes("High GPU use"));
    else console.log("No sustained native GPU counter evidence on this runner.");
  } finally {
    game.stop();
    await exited;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
