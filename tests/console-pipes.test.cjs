"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");

if (["guarded", "unguarded"].includes(process.env.DESKTOP_PIPE_FIXTURE)) {
  if (process.env.DESKTOP_PIPE_FIXTURE === "guarded") require("../src/console-pipes.cjs").guardConsolePipes();
  process.once("message", () => {
    process.emitWarning("Synthetic warning after the console detached");
    process.stdout.write("Synthetic log after the console detached\n");
    setTimeout(() => process.disconnect(), 100);
  });
  process.send("ready");
} else {
  test("a closed launcher pipe cannot crash Desktop when Node emits a warning", { timeout: 10000 }, async (t) => {
    async function run(mode) {
      const child = fork(__filename, [], {
        execArgv: [],
        env: { ...process.env, DESKTOP_PIPE_FIXTURE: mode },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
      const exit = once(child, "exit");
      await once(child, "message");
      child.stderr.destroy();
      child.stdout.destroy();
      child.send("emit-warning");
      const [code] = await exit;
      return code;
    }
    assert.notEqual(await run("unguarded"), 0, "Control must reproduce the original failure");
    assert.equal(await run("guarded"), 0);
  });
}
