"use strict";
const { _electron: electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const exe = args.find((value) => value.toLowerCase().endsWith(".exe")) || require("electron");
const providedExe = args.some((value) => value.toLowerCase().endsWith(".exe"));
const peerUrl = process.env.PEER_URL?.trim() || "";
const modelConfigPath = process.env.QA_MODEL_CONFIG ? path.resolve(process.env.QA_MODEL_CONFIG) : "";
const gateDir = process.env.QA_GATE_DIR ? path.resolve(process.env.QA_GATE_DIR) : null;
const runDir = fs.mkdtempSync(path.join(root, ".smoke-room-plan-"));
const profile = path.join(runDir, "profile");
const roomId = "plan-room",
  conversationId = "plan-chat";
const agents = [
  { id: "planner-agent", name: "Planner", goal: "Turn goals into an ordered plan.", portrait: 0 },
  { id: "reviewer-agent", name: "Reviewer", goal: "Check evidence and risks.", portrait: 1 },
];
const objective =
  "Prepare a short launch readiness checklist for a fictional desktop app. Use exactly three steps: first draft two checks, second independently review the risk of a lost receipt after an app restart, third combine the results into a three-line checklist." +
  (peerUrl
    ? " Assign the independent review to our paired Blackbox Prime and the other two steps locally. Make the review instruction self-contained."
    : " Perform all three steps locally.");
const errors = [];
function digest(plan) {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify([
        plan.id,
        plan.conversationId,
        plan.roomId,
        plan.revision,
        plan.objective,
        plan.steps.map((s) => [s.id, s.instruction, s.agentId, s.target]),
        plan.steps.some((s) => s.target === "blackbox") ? [plan.peer?.id, plan.peer?.peerId] : null,
      ]),
    )
    .digest("hex");
}

function loadModelConfig() {
  if (!modelConfigPath)
    throw Error(
      "QA_MODEL_CONFIG must point to an isolated local-model JSON file; this E2E never uses a mock model server.",
    );
  const value = JSON.parse(fs.readFileSync(modelConfigPath, "utf8"));
  const allowed = new Set(["settings", "modelLibrary"]);
  for (const key of Object.keys(value))
    if (!allowed.has(key)) throw Error(`QA_MODEL_CONFIG contains unsupported key: ${key}`);
  if (!["library", "server"].includes(value.settings?.provider) || !value.modelLibrary)
    throw Error("QA_MODEL_CONFIG must contain settings and modelLibrary.");
  return value;
}

function stateFor(config) {
  const now = new Date().toISOString();
  return {
    version: 1,
    setupComplete: true,
    agentRuntime: "prime",
    settings: config.settings,
    modelLibrary: config.modelLibrary,
    workspace: { agents },
    roomLibrary: {
      rooms: [
        {
          id: roomId,
          name: "Plan rehearsal",
          ownerAgentId: agents[0].id,
          memberAgentIds: agents.map((agent) => agent.id),
          conversationIds: [conversationId],
          createdAt: now,
          updatedAt: now,
        },
      ],
      folders: [],
      pages: [],
      activity: [],
    },
    conversations: [{ id: conversationId, roomId, title: "Plan rehearsal", messages: [], updated: now }],
    roomGoals: [],
    roomSkills: [],
    roomSkillRuns: [],
    tailnetPairings: [],
    accounts: {},
    connections: { sources: [], records: [], activity: [] },
    autopilot: { enabled: false, running: false, paused: true, steps: [], receipts: [], events: [] },
  };
}

async function readToken() {
  if (!peerUrl) return "";
  if (process.stdin.isTTY) throw Error("PEER_URL requires the pairing key on stdin.");
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const token = Buffer.concat(chunks).toString("utf8").trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw Error("Pairing key was missing or malformed.");
  return token;
}

async function main() {
  const modelConfig = loadModelConfig();
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(stateFor(modelConfig), null, 2));
  const token = await readToken();
  let app, page;
  const launches = [];
  const launch = async () => {
    app = await electron.launch({
      executablePath: exe,
      args: providedExe ? [] : [root],
      timeout: 60000,
      env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, ELECTRON_RUN_AS_NODE: undefined },
    });
    launches.push(
      await app.evaluate(({ app }) => ({
        version: app.getVersion(),
        exe: process.execPath,
        pid: process.pid,
      })),
    );
    assert.equal(launches.at(-1).version, require("../package.json").version);
    page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.workspace?.roomPlans));
  };
  const plans = () =>
    page.evaluate((id) => window.workspace.roomPlans("snapshot", { conversationId: id }), conversationId);
  const chat = () => page.evaluate((id) => window.workspace.chat("get", { id }), conversationId);
  const waitFor = async (check, label, timeout = 180000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const value = await check();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    throw Error(label);
  };
  try {
    await launch();
    if (peerUrl) {
      const linked = await page.evaluate(
        ({ url, token, roomId }) =>
          window.workspace.tailnet("connect", {
            roomId,
            url,
            name: "Blackbox Prime",
            token,
            allowAutomatic: true,
          }),
        { url: peerUrl, token, roomId },
      );
      assert.ok(
        linked.links.some((link) => link.roomId === roomId && link.allowAutomatic),
        "isolated room pairing was not persisted",
      );
    }
    await page.getByRole("button", { name: "Plan rehearsal", exact: true }).click();
    await page.getByText("Plan a goal", { exact: true }).click();
    await page.getByRole("textbox", { name: "Goal to plan", exact: true }).fill(objective);
    await page.getByRole("button", { name: "Ask agents to plan", exact: true }).click();
    const proposed = await waitFor(
      async () => {
        const plan = (await plans()).find((plan) => plan.status === "proposed");
        const notice = await page
          .locator(".room-plan-prompt .status")
          .textContent()
          .catch(() => "");
        if (!plan && notice && !notice.includes("assigning")) throw Error(notice);
        return plan;
      },
      "room plan was not proposed",
      300000,
    );
    assert.equal(proposed.steps.length, 3);
    assert.equal(proposed.steps.filter((step) => step.target === "local").length, peerUrl ? 2 : 3);
    assert.equal(proposed.steps.filter((step) => step.target === "blackbox").length, peerUrl ? 1 : 0);
    assert.equal((await chat()).messages.filter((message) => message.kind === "room-plan").length, 1);
    await page.locator("article.room-plan-turn table tbody tr").first().waitFor();
    await page.locator("article.room-plan-turn .room-plan-heading").last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(runDir, "proposed-plan.png") });
    const card = page.locator("article.room-plan-turn[data-plan-id]").last();
    await card.getByRole("button", { name: "Edit plan", exact: true }).click();
    const editIndex = proposed.steps.findIndex((step) => step.target === (peerUrl ? "blackbox" : "local"));
    const changedOwner = agents.find((agent) => agent.id !== proposed.steps[editIndex].agentId);
    const instruction =
      "Identify one way a desktop app could lose a receipt after restart. Include a specific acceptance check for recovery when the original request succeeded but the acknowledgement was interrupted. Keep your answer under 50 words.";
    await card
      .getByRole("textbox", { name: `Step ${editIndex + 1} instruction`, exact: true })
      .fill(instruction);
    await card.locator("select.room-plan-owner").nth(editIndex).selectOption(changedOwner.id);
    const newIndex = editIndex === 0 ? 1 : editIndex - 1;
    await card
      .getByRole("button", { name: editIndex === 0 ? "↓" : "↑", exact: true })
      .nth(editIndex)
      .click();
    await card.getByRole("button", { name: "Save edits", exact: true }).click();
    const edited = await waitFor(
      async () => {
        const p = (await plans()).find((p) => p.id === proposed.id);
        return p?.revision > proposed.revision && p;
      },
      "The plan edit was not saved",
      30000,
    );
    assert.equal(edited.steps[newIndex].id, proposed.steps[editIndex].id);
    assert.equal(edited.steps[newIndex].instruction, instruction);
    assert.equal(edited.steps[newIndex].agentId, changedOwner.id);
    assert.equal(edited.status, "proposed");
    assert.equal(edited.approvedDigest, undefined);
    assert.ok(edited.receipts.some((r) => r.stage === "edited"));
    await card.locator(".room-plan-exact summary").click();
    const displayed = card.locator(".room-plan-exact-step p").filter({ hasText: instruction });
    await displayed.waitFor({ state: "visible" });
    assert.equal(await displayed.innerText(), instruction);
    await card.locator(".room-plan-exact summary").click();
    await page.screenshot({ path: path.join(runDir, "edited-plan.png") });
    const stale = await page.evaluate(
      async (input) => {
        try {
          await window.workspace.roomPlans("approve", input);
          return "";
        } catch (e) {
          return e.message;
        }
      },
      { conversationId, id: edited.id, revision: proposed.revision },
    );
    assert.match(stale, /revision changed/);
    if (gateDir) {
      fs.mkdirSync(gateDir, { recursive: true });
      const remote = edited.steps.find((step) => step.target === "blackbox");
      fs.writeFileSync(
        path.join(gateDir, "proposed.json"),
        JSON.stringify(
          {
            planId: edited.id,
            revision: edited.revision,
            stepId: remote?.id || null,
            instruction: remote?.instruction || null,
          },
          null,
          2,
        ),
      );
      await waitFor(
        () => fs.existsSync(path.join(gateDir, "approve.flag")),
        "waiting for approve.flag",
        120000,
      );
    }
    await page
      .locator("article.room-plan-turn[data-plan-id]")
      .last()
      .getByRole("button", { name: "Approve plan", exact: true })
      .click();
    const approved = await waitFor(
      async () => {
        const current = (await plans()).find((plan) => plan.id === edited.id);
        return ["approved", "running", "completed"].includes(current?.status) ? current : null;
      },
      "plan was not approved",
      30000,
    );
    assert.ok(approved);
    assert.equal(approved.approvedRevision, edited.revision);
    assert.equal(approved.approvedDigest, digest(approved));
    await page.screenshot({ path: path.join(runDir, "approved-plan.png") });
    const accepted = await waitFor(
      async () => {
        const current = (await plans()).find((plan) => plan.id === edited.id);
        const remote = current?.steps.find((step) => step.target === "blackbox");
        return !remote || ["queued", "running", "completed"].includes(remote.status) ? current : null;
      },
      "the approved step was not accepted before restart",
      360000,
    );
    await app.close();
    app = null;
    if (gateDir) {
      fs.writeFileSync(
        path.join(gateDir, "closed.json"),
        JSON.stringify({ stepId: accepted.steps.find((s) => s.target === "blackbox")?.id }),
      );
      await waitFor(
        () => fs.existsSync(path.join(gateDir, "resume.flag")),
        "waiting for peer witness",
        90000,
      );
    }
    await launch();
    await page.getByRole("button", { name: "Plan rehearsal", exact: true }).click();
    if (peerUrl) {
      const linked = await page.evaluate(
        ({ conversationId }) => window.workspace.tailnet("snapshot", { conversationId }),
        { conversationId },
      );
      assert.ok(
        linked.links.some((link) => link.roomId === roomId),
        "pairing did not survive restart",
      );
    }
    const restored = await waitFor(
      async () => (await plans()).find((plan) => plan.id === edited.id),
      "plan did not restore after restart",
    );
    assert.ok(["approved", "running", "completed"].includes(restored.status));
    const completed = await waitFor(
      async () => {
        const current = (await plans()).find((plan) => plan.id === edited.id);
        if (current?.status === "failed") throw Error(current.receipts.at(-1).description);
        return current?.status === "completed" &&
          current.steps.every((s) => s.target !== "blackbox" || s.receiptSyncedAt)
          ? current
          : null;
      },
      "plan did not complete",
      720000,
    );
    assert.equal(
      completed.steps.every((step) => step.status === "completed"),
      true,
    );
    assert.ok(completed.receipts.some((receipt) => receipt.stage === "completed"));
    const remoteDone = completed.steps.find((step) => step.target === "blackbox");
    if (remoteDone) assert.ok(remoteDone.receiptSyncedAt, "peer receipt was not acknowledged");
    assert.equal(
      (await chat()).messages.filter(
        (message) => message.kind === "room-plan" && message.plan.id === edited.id,
      ).length,
      1,
    );
    assert.deepEqual(errors, []);
    // Look in the plan card itself; the room activity panel also says "Completed" but may be hidden.
    const article = page.locator("article.room-plan-turn").last();
    await article.getByText("Completed", { exact: true }).first().waitFor();
    assert.equal(await article.locator("tbody tr").count(), completed.steps.length);
    await article.locator(".room-plan-receipts summary").click();
    await article.locator(".room-plan-heading").scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(runDir, "completed-plan.png") });
    assert.notEqual(launches[0].pid, launches[1].pid);
    const report = {
      launches,
      ok: true,
      mode: peerUrl ? "paired" : "local",
      exe,
      runDir,
      profile,
      roomId,
      conversationId,
      planId: completed.id,
      revisions: [proposed.revision, edited.revision],
      status: completed.status,
      steps: completed.steps.map((step) => ({
        id: step.id,
        agentId: step.agentId,
        target: step.target,
        instruction: step.instruction,
        status: step.status,
        receiptSyncedAt: step.receiptSyncedAt || null,
        resultSha256: step.result ? crypto.createHash("sha256").update(step.result).digest("hex") : null,
      })),
      receipts: completed.receipts.map((receipt) => receipt.stage),
      approvedDigest: completed.approvedDigest,
      expectedDigest: digest(completed),
      agentRuntime: "prime",
      model: modelConfig.modelLibrary?.selected || modelConfig.settings.model,
      beforeRestart: accepted.steps.map((s) => s.status),
      afterRestart: restored.steps.map((s) => s.status),
      onePlanCard: true,
      rendererErrors: errors,
    };
    fs.writeFileSync(path.join(runDir, "room-plan.json"), JSON.stringify(report, null, 2));
    console.log(
      JSON.stringify({ ok: true, report: path.join(runDir, "room-plan.json"), status: completed.status }),
    );
  } finally {
    await app?.close().catch(() => {});
    const statePath = path.join(profile, "workspace.json");
    if (fs.existsSync(statePath)) {
      const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
      state.tailnetPairings = [];
      fs.writeFileSync(statePath, JSON.stringify(state));
    }
  }
}
main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
