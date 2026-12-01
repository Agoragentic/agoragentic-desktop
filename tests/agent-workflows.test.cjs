"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { createAgentMemory } = require("../src/agent-memory.cjs");
const { riskFor } = require("../src/agent-team.cjs");
const { createAutopilot } = require("../src/autopilot.cjs");
test("production store restart preserves autopilot pause and receipts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-agent-"));
  const first = openStore(dir);
  const api = createAutopilot({
    ...first,
    steps: { local: async () => ({ ok: true }) },
  });
  await api("configure", {
    goal: "local check",
    steps: ["local"],
    running: false,
  });
  await api("runNow");
  const second = openStore(dir);
  const restored = second.getState();
  assert.equal(restored.autopilot.running, false);
  assert.equal(restored.autopilot.receipts[0].status, "completed");
});
test("workspace child risk gate fails closed for unknown high-risk assignment", async () => {
  await assert.rejects(
    () => riskFor("unknown", "fixture-run"),
    /Unknown agent assignment/,
  );
  const decision = await riskFor("coordinator", "fixture-run");
  assert.equal(decision.action, "RISK_FORK_REQUIRED");
  assert.equal(decision.boundary, "chromium-sandbox");
  await assert.rejects(
    () =>
      require("../src/agent-team.cjs").runTeam({
        goal: "test",
        receiptKey: "test",
        evidence: [],
        runner: { model: "test" },
        signal: new AbortController().signal,
      }),
    /requires an isolated renderer/,
  );
});
test("official Memory SQLite checkpoint persists a bounded receipt", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-memory-"));
  const memory = createAgentMemory(dir);
  const result = await memory.checkpoint({
    receiptKey: "fixture-receipt",
    summary: "fixture completed",
    nextAction: "review",
  });
  assert.ok(result.memoryId);
  assert.equal(result.database, "Agoragentic Memory/agoragentic-memory.sqlite");
  await memory.close();
  assert.ok(
    fs.existsSync(
      path.join(dir, "Agoragentic Memory", "agoragentic-memory.sqlite"),
    ),
  );
});
