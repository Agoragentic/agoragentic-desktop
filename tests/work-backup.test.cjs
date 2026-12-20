"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorkRunner } = require("../src/work-backup.cjs");
const { ResourceWaitError } = require("../src/resource-plan.cjs");

function harness({ kind = "background", provider, backup = "openai", during, error = Error("Offline") } = {}) {
  const shutdown = new AbortController(), parent = new AbortController(), turn = new AbortController();
  const primary = provider ? { provider, model: "chosen" } : null;
  const workModels = { [kind]: primary, backup: { provider: backup, model: "spare" } };
  const calls = [], events = [];
  const open = createWorkRunner({
    getState: () => ({ workModels }),
    providers: { openai: {}, gemini: {} },
    shutdownSignal: shutdown.signal,
    runnerFor: async (signal, model, admission) => {
      assert.equal(admission, "background");
      assert.ok(signal instanceof AbortSignal);
      const second = model?.model === "spare";
      if (second && during === "acquire") turn.abort();
      return {
        model: model?.model || "shared",
        async complete(messages, active) {
          assert.equal(active.aborted, false);
          assert.deepEqual(messages, [{ role: "user", content: "Test" }]);
          calls.push(model?.provider || "shared");
          if (!second) {
            if (during === "shutdown") shutdown.abort();
            if (during === "parent") parent.abort();
            throw error;
          }
          if (during === "reply") turn.abort();
          this.model = "actual";
          return "Answer";
        },
      };
    },
    record: event => { events.push(event); if (during === "record") turn.abort(); },
  });
  return { calls, events, open: () => open(kind, parent.signal),
    run: runner => runner.complete([{ role: "user", content: "Test" }], turn.signal) };
}

for (const kind of ["schedules", "background", "subagents", "selfStarted"]) {
  test(kind + " never sends local work to an external backup", async () => {
    for (const provider of [undefined, "library", "starter", "server"]) {
      for (const backup of ["subscription", "openai", "server"]) {
        const h = harness({ kind, provider, backup });
        await assert.rejects(h.run(await h.open()), /Offline/);
        assert.deepEqual(h.calls, [provider || "shared"]);
        assert.deepEqual(h.events, []);
      }
    }
  });
}

test("resource waits, shutdown and cancellation are not model failures", async () => {
  for (const error of [
    new ResourceWaitError("Waiting"),
    Object.assign(Error("Waiting"), { code: "RESOURCE_WAIT" }),
    Object.assign(Error("Restart"), { code: "DESKTOP_RESOURCE_RESTART" }),
    Object.assign(Error("Cancel"), { name: "AbortError" }),
    Object.assign(Error("Cancel"), { code: "ABORT_ERR" }),
  ]) {
    const h = harness({ error, backup: "starter" });
    await assert.rejects(h.run(await h.open()), reason => reason === error);
    assert.deepEqual(h.calls, ["shared"]);
    assert.deepEqual(h.events, []);
  }
});

test("cancellation at a runner boundary prevents the next call or late answer", async () => {
  for (const during of ["parent", "shutdown", "acquire", "record", "reply"]) {
    const h = harness({ during, backup: "library" });
    await assert.rejects(h.run(await h.open()), /abort|Offline/i);
    assert.deepEqual(h.calls, during === "reply" ? ["shared", "library"] : ["shared"]);
  }
});

test("ordinary local failover and explicitly configured hosted work remain supported", async () => {
  for (const [provider, backup] of [[undefined, "library"], ["server", "starter"], ["openai", "gemini"], ["subscription", "openai"]]) {
    const h = harness({ provider, backup });
    const runner = await h.open();
    assert.equal(await h.run(runner), "Answer");
    assert.deepEqual(h.calls, [provider || "shared", backup]);
    assert.equal(runner.model, "actual");
    assert.equal(h.events.length, 1);
    assert.equal(h.events[0].to, "spare");
  }
});
