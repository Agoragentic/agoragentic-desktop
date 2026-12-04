"use strict";
const { readSmokeWorkspace } = require("./smoke-workspace-storage.cjs");
const { _electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { createHash } = require("node:crypto");
const { installProviderFixtures } = require("./fixtures/provider-transport.cjs");
const { accountKey } = require("../src/delegation-policy.cjs");

const root = path.resolve(__dirname, "..");
const run = fs.mkdtempSync(path.join(root, ".smoke-plan-connectors-"));
const profile = path.join(run, "profile");
fs.mkdirSync(profile);
const exe = process.argv[2] || require("electron");
const roomId = "test-room",
  chatId = "test-room-chat";
const sources = [
  { provider: "github", label: "GitHub · fixture-org/fixture-repo" },
  {
    provider: "gmail",
    label: "Gmail · Fixture design review",
    id: "abc123",
    title: "Fixture design review",
    url: "https://mail.google.com/mail/u/0/#all/abc123",
  },
  {
    provider: "notion",
    label: "Notion · Fixture plan",
    id: "a".repeat(32),
    title: "Fixture plan",
    url: "https://www.notion.so/" + "a".repeat(32),
  },
];
const objective =
  "Prepare exactly three connector steps in this order for our fictional release. First post a short progress comment to GitHub issue #7, then reply to the selected Gmail thread at reviewer@example.test, then append one handoff paragraph to the selected Notion page. For each, draft the exact text for my approval.";
const editedBodies = [
  "The release check passed.\n\nEvidence is ready for review.",
  "The owner is ready.\nPlease confirm a time.",
  "Next steps for the release:\nVerify ownership and the final receipt.",
];
const buttons = ["Approve and post", "Approve and send", "Approve and append"];
const sha = (value) => createHash("sha256").update(value).digest("hex");
const stateFile = path.join(profile, "workspace.json");
const logs = [],
  requests = [],
  launches = [],
  writes = [],
  screens = [];
const expectedVersion = require("../package.json").version;
function seed(config, token) {
  const now = new Date().toISOString(),
    userId = "desktop-smoke-user";
  const agents = [
    { id: "planner", name: "Planner", goal: "Coordinate delivery and updates.", portrait: 0 },
    { id: "reviewer", name: "Reviewer", goal: "Draft clear release communications.", portrait: 1 },
  ];
  const repo = {
    id: 77,
    fullName: "fixture-org/fixture-repo",
    url: "https://github.com/fixture-org/fixture-repo",
    private: true,
  };
  const account = { id: 8, login: "fixture-user" };
  const selected = sources
    .slice(1)
    .map(({ provider, id, title, url }) => ({
      provider,
      id,
      title,
      url,
      accountKey: accountKey("ca_fixture_" + provider),
      entries: [],
      seen: true,
    }));
  const state = {
    version: 1,
    setupComplete: true,
    settings: config.settings,
    modelLibrary: config.modelLibrary,
    agentRuntime: "prime",
    managedUserId: userId,
    workspace: { agents },
    roomLibrary: {
      rooms: [
        {
          id: roomId,
          name: "Release room",
          ownerAgentId: "planner",
          memberAgentIds: agents.map((a) => a.id),
          conversationIds: [chatId],
          createdAt: now,
          updatedAt: now,
        },
      ],
      folders: [],
      pages: [],
      activity: [],
    },
    conversations: [
      { id: chatId, roomId, title: "Release room", messages: [], updated: now },
      {
        id: "selected-work",
        title: "Release sources",
        updated: now,
        messages: [],
        githubRepo: { selectionId: "fixture", repo, account, rows: [], watch: null },
        workSources: { selectionId: "fixture", revision: 1, selected },
      },
    ],
    roomGoals: [],
    roomSkills: [],
    roomSkillRuns: [],
    tailnetPairings: [],
    accounts: { github: { cliLinked: false, token, expiresAt: null, account } },
    composio: {
      pending: [],
      connections: ["gmail", "notion"].map((provider) => ({
        id: "ca_fixture_" + provider,
        userId,
        provider,
        authConfigId: "ac_fixture_" + provider,
        status: "ACTIVE",
      })),
    },
    connections: { sources: [], records: [], activity: [] },
    autopilot: {
      enabled: false,
      everEnabled: true,
      running: false,
      paused: true,
      cadenceMs: 900000,
      steps: [],
      receipts: [],
      events: [],
    },
  };
  fs.writeFileSync(stateFile, JSON.stringify(state));
}
function localFixture() {
  const server = http.createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "plan-test" }] }));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const input = JSON.parse(body.messages.find((m) => m.role === "user").content);
    requests.push(input);
    const steps = input.sources.map((source, i) => ({
      owner: i === 1 ? "A2" : "A1",
      target: "connector",
      instruction: ["Comment on the release issue", "Reply to the release thread", "Append the handoff"][i],
      action: {
        sourceKey: source.key,
        body: "Proposed content for " + source.provider,
        ...(source.provider === "github"
          ? { number: 7 }
          : source.provider === "gmail"
            ? { to: "reviewer@example.test" }
            : {}),
      },
    }));
    res.end(
      JSON.stringify({
        id: "fixture",
        object: "chat.completion",
        model: "plan-test",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: JSON.stringify({ steps }) },
            finish_reason: "stop",
          },
        ],
      }),
    );
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}
function loadModel() {
  if (!process.env.QA_MODEL_CONFIG) return null;
  const c = JSON.parse(fs.readFileSync(process.env.QA_MODEL_CONFIG, "utf8"));
  if (c.settings?.provider !== "library" || !c.modelLibrary?.models?.[c.modelLibrary.selected])
    throw Error("Expected an isolated local model library configuration.");
  return { settings: { provider: "library", model: c.modelLibrary.selected }, modelLibrary: c.modelLibrary };
}
async function main() {
  const actual = loadModel(),
    server = actual ? null : await localFixture();
  const config = actual || {
    settings: {
      provider: "server",
      endpoint: "http://127.0.0.1:" + server.address().port + "/v1",
      model: "plan-test",
    },
    modelLibrary: {},
  };
  const env = {
    ...process.env,
    AGORAGENTIC_DESKTOP_DATA: profile,
    COMPOSIO_API_KEY: "synthetic-only",
    GH_CONFIG_DIR: path.join(run, "empty-gh"),
    ELECTRON_RUN_AS_NODE: undefined,
  };
  for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_ENTERPRISE_TOKEN"])
    delete env[k];
  let desktop, page;
  async function launch() {
    desktop = await _electron.launch({
      executablePath: exe,
      args: process.argv[2] ? [] : [root],
      env,
      timeout: 60000,
    });
    await installProviderFixtures(desktop, root);
    const identity = await desktop.evaluate(({ app }) => ({
      exe: process.execPath,
      version: app.getVersion(),
      pid: process.pid,
    }));
    assert.equal(identity.version, expectedVersion);
    launches.push(identity);
    page = await desktop.firstWindow();
    page.on("pageerror", (e) => logs.push(e.message));
    page.setDefaultTimeout(18000);
  }
  async function close() {
    if (!desktop) return;
    const app = desktop;
    desktop = null;
    assert.deepEqual(await app.evaluate(() => globalThis.__unhandled), []);
    writes.push(...(await app.evaluate(() => globalThis.__writes)));
    await app.close();
  }
  const room = () => page.getByRole("button", { name: "Release room", exact: true }).click();
  const card = () => page.locator("article.room-plan-turn[data-plan-id]").last();
  const plans = () =>
    page.evaluate((id) => window.workspace.roomPlans("snapshot", { conversationId: id }), chatId);
  async function current(predicate, label, timeout = 45000) {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const p = (await plans()).at(-1);
      if (p && predicate(p)) return p;
      const err = await page
        .locator(".room-plan-turn > .status:not(:empty), .room-plan-prompt .status:not(:empty)")
        .allTextContents();
      if (err.some((t) => !t.includes("assigning") && !t.includes("proposed in chat")))
        throw Error(label + " · " + err.join(" · "));
      await new Promise((r) => setTimeout(r, 250));
    }
    throw Error(label);
  }
  async function count() {
    return writes.length + (await desktop.evaluate(() => globalThis.__writes.length));
  }
  async function shot(name) {
    await page.screenshot({ path: path.join(run, name + ".png") });
    screens.push(name + ".png");
  }
  async function stale(p, step, id) {
    const error = await page.evaluate(
      async (input) => {
        try {
          await window.workspace.roomPlans("approveAction", input);
          return "";
        } catch (e) {
          return e.message;
        }
      },
      { conversationId: chatId, id: p.id, revision: p.revision, stepId: step.id, previewId: id },
    );
    assert.match(error, /preview|awaiting|submitted/i);
  }
  try {
    seed(config, null);
    await launch();
    const synthetic = await desktop.evaluate(({ safeStorage }) =>
      safeStorage.encryptString("synthetic-github-token").toString("base64"),
    );
    await close();
    seed(config, synthetic);
    await launch();
    await room();
    await page.getByText("Plan a goal", { exact: true }).click();
    for (const s of sources) {
      const check = page.getByRole("checkbox", { name: s.label, exact: true });
      assert.equal(await check.isChecked(), false);
      await check.check();
    }
    await page.getByRole("textbox", { name: "Goal to plan", exact: true }).fill(objective);
    await page.getByRole("button", { name: "Ask agents to plan", exact: true }).click();
    const proposed = await current((p) => p.status === "proposed", "No source-bound proposal", 240000);
    assert.deepEqual(
      proposed.steps.map((step) => proposed.sources.find((s) => s.key === step.action?.sourceKey)?.provider),
      sources.map((s) => s.provider),
    );
    assert.ok(proposed.steps.every((step) => step.target === "connector" && step.action.body.trim()));
    if (!actual) assert.equal(requests[0].sources.length, 3);
    assert.equal(await count(), 0);
    await card().getByRole("button", { name: "Edit plan", exact: true }).click();
    for (let i = 0; i < 3; i++)
      await card()
        .getByLabel("Step " + (i + 1) + " connector content", { exact: true })
        .fill(editedBodies[i]);
    await card().getByLabel("Step 1 GitHub issue or pull request number", { exact: true }).fill("7");
    await card().getByLabel("Step 2 Gmail recipient", { exact: true }).fill("reviewer@example.test");
    await card().getByRole("button", { name: "Save edits", exact: true }).click();
    const edited = await current((p) => p.revision === 2, "Plan edits did not persist");
    assert.deepEqual(
      edited.steps.map((s) => s.action.body),
      editedBodies,
    );
    await card().getByRole("button", { name: "Approve plan", exact: true }).click();
    const first = await current(
      (p) => p.steps[0].status === "awaiting-approval",
      "First operation did not pause",
    );
    assert.deepEqual(
      first.steps.slice(1).map((s) => s.status),
      ["pending", "pending"],
    );
    assert.equal(await count(), 0);
    const finalBodies = [];
    for (let i = 0; i < 3; i++) {
      const p = await current(
        (p) => p.steps[i].status === "awaiting-approval",
        "Step " + (i + 1) + " did not pause",
      );
      const step = p.steps[i],
        panel = () => card().locator('[data-step-id="' + step.id + '"]');
      await panel().getByRole("button", { name: "Preview action", exact: true }).click();
      const old = await current((p) => !!p.steps[i].preview, "Missing preview");
      assert.equal(await count(), i);
      await panel().getByRole("button", { name: "Edit action", exact: true }).click();
      assert.equal(await panel().getByRole("button", { name: buttons[i], exact: true }).count(), 0);
      const body = editedBodies[i] + "\nApproved wording — " + (i + 1) + ".";
      finalBodies.push(body);
      await panel().getByLabel("Action content", { exact: true }).fill(body);
      if (i === 1)
        await panel().getByLabel("Recipient email", { exact: true }).fill("approved-owner@example.test");
      await panel().getByRole("button", { name: "Preview action", exact: true }).click();
      const fresh = await current(
        (p) => !!p.steps[i].preview && p.steps[i].preview.id !== old.steps[i].preview.id,
        "Edited preview did not replace the original",
      );
      const operation = fresh.steps[i].preview.operation;
      assert.equal(operation.body, body);
      assert.ok(operation.accountLabel && operation.targetUrl);
      assert.equal(operation.provider, sources[i].provider);
      await stale(p, step, old.steps[i].preview.id);
      if (i === 1) {
        assert.equal(operation.to, "approved-owner@example.test");
        await close();
        await launch();
        await room();
        const restored = (await plans()).at(-1);
        assert.equal(restored.steps[i].preview.id, fresh.steps[i].preview.id);
        assert.equal(restored.steps[0].delivery.status, "confirmed");
      }
      const displayed = await panel().locator("dd").allTextContents();
      for (const field of [
        operation.body,
        operation.targetLabel,
        operation.accountLabel,
        operation.targetUrl,
        operation.to,
        operation.subject,
      ].filter(Boolean))
        assert.ok(displayed.includes(field), "Missing displayed field: " + field);
      if (i === 0) {
        await desktop.evaluate(() => {
          globalThis.__mutateIssue = true;
        });
        await panel().getByRole("button", { name: buttons[i], exact: true }).click();
        await page.waitForFunction(
          (id) =>
            document.querySelector('[data-step-id="' + id + '"]')?.textContent.includes("Preview action"),
          step.id,
        );
        assert.equal(await count(), 0);
        await desktop.evaluate(() => {
          globalThis.__mutateIssue = false;
        });
        await panel().getByRole("button", { name: "Preview action", exact: true }).click();
        await panel().getByRole("button", { name: buttons[i], exact: true }).waitFor();
        const refreshed = (await plans()).at(-1).steps[i].preview;
        assert.notEqual(refreshed.id, fresh.steps[i].preview.id);
        assert.deepEqual(refreshed.operation, operation);
      }
      if (i === 1) {
        await panel().scrollIntoViewIfNeeded();
        await shot("gmail-preview");
      }
      assert.equal(await count(), i);
      await panel().getByRole("button", { name: buttons[i], exact: true }).click();
      const done = await current(
        (p) => p.steps[i].delivery?.status === "confirmed",
        "No confirmed " + sources[i].provider + " receipt",
      );
      assert.equal(done.steps[i].delivery.operation.body, body);
      assert.equal(await count(), i + 1);
    }
    const completed = await current((p) => p.status === "completed", "Plan did not finish");
    await close();
    await launch();
    await room();
    const restored = (await plans()).at(-1);
    assert.equal(restored.id, completed.id);
    assert.equal(restored.status, "completed");
    assert.deepEqual(
      restored.steps.map((s) => s.delivery),
      completed.steps.map((s) => s.delivery),
    );
    assert.equal(await count(), 3);
    assert.deepEqual(await desktop.evaluate(() => globalThis.__writes), []);
    const receiptCard = card().locator(".room-plan-operation").last();
    await receiptCard.locator("summary").click();
    await receiptCard
      .locator("dd")
      .filter({ hasText: restored.steps[2].delivery.remoteId })
      .first()
      .waitFor();
    await receiptCard.scrollIntoViewIfNeeded();
    await shot("notion-receipt");
    assert.deepEqual(
      writes.map((w) => w.provider),
      ["github", "gmail", "notion"],
    );
    assert.equal(writes[0].body, finalBodies[0]);
    assert.equal(writes[1].threadId, sources[1].id);
    const [headers, raw] = writes[1].raw.split(/\r?\n\r?\n/);
    assert.match(headers, /^To: approved-owner@example\.test\r?$/im);
    assert.ok(headers.includes("Subject: " + restored.steps[1].delivery.operation.subject));
    assert.ok(headers.includes("In-Reply-To: " + restored.steps[1].delivery.operation.replyId));
    assert.equal(Buffer.from(raw, "base64").toString("utf8").replaceAll("\r\n", "\n"), finalBodies[1]);
    assert.equal(writes[2].body, finalBodies[2]);
    // Close during an actual reserved Gmail POST which the synthetic provider holds open.
    const gmailKey = restored.sources.find((s) => s.provider === "gmail").key;
    const interrupted = await page.evaluate((p) => window.workspace.roomPlans("propose", p), {
      conversationId: chatId,
      sourceKeys: [gmailKey],
      objective:
        "Make exactly one connector step. Reply to the selected Gmail thread at reviewer@example.test with a short fictional handoff.",
    });
    assert.equal(interrupted.steps.length, 1);
    assert.equal(interrupted.steps[0].target, "connector");
    await card().getByRole("button", { name: "Approve plan", exact: true }).click();
    const waiting = await current(
      (p) => p.id === interrupted.id && p.steps[0].status === "awaiting-approval",
      "Interrupted test did not pause",
    );
    const pending = card().locator(".room-plan-connector-approval");
    await pending.getByLabel("Recipient email", { exact: true }).fill("reviewer@example.test");
    await pending.getByRole("button", { name: "Preview action", exact: true }).click();
    await pending.getByRole("button", { name: buttons[1], exact: true }).waitFor();
    await desktop.evaluate(() => {
      globalThis.__dropGmailWrite = true;
    });
    await pending.getByRole("button", { name: buttons[1], exact: true }).click();
    await page.waitForFunction(
      async (id) =>
        (await window.workspace.roomPlans("snapshot", { conversationId: id })).at(-1)?.steps[0]?.delivery
          ?.status === "sending",
      chatId,
    );
    const started = Date.now();
    while (!(await desktop.evaluate(() => globalThis.__attempts.some((a) => a.provider === "gmail")))) {
      if (Date.now() - started > 15000) throw Error("Gmail write did not reach the fixture");
      await new Promise((r) => setTimeout(r, 100));
    }
    const reserved = readSmokeWorkspace(profile)
      .conversations.find((c) => c.id === chatId)
      .messages.find((m) => m.plan?.id === waiting.id).plan.steps[0].delivery;
    assert.equal(reserved.status, "sending");
    await close();
    await launch();
    await room();
    const uncertain = (await plans()).at(-1);
    assert.equal(uncertain.id, waiting.id);
    assert.equal(uncertain.status, "failed");
    assert.equal(uncertain.steps[0].delivery.id, reserved.id);
    assert.equal(uncertain.steps[0].delivery.status, "unconfirmed");
    await card()
      .getByText(/Receipt|Delivery unconfirmed/)
      .first()
      .waitFor({ state: "attached" });
    assert.equal(await count(), 3);
    assert.deepEqual(await desktop.evaluate(() => globalThis.__attempts), []);
    assert.deepEqual(logs, []);
    assert.equal(new Set(launches.map((l) => l.pid)).size, launches.length);
    const evidence = {
      version: expectedVersion,
      model: config.settings.model,
      modelRuntime: "Prime",
      modelMode: actual ? "local GGUF" : "synthetic loopback",
      transport: "isolated synthetic provider HTTP",
      launches,
      planId: restored.id,
      revision: restored.revision,
      status: restored.status,
      sourcesOptedIn: 3,
      zeroWritesAtPlanApproval: true,
      supersededPreviewsRejected: 3,
      restartedWithPendingPreview: true,
      restoredAfterCompletion: true,
      verifiedWrites: writes.length,
      changedProviderTargetBlocked: true,
      interruptedDelivery: { receiptId: reserved.id, status: "unconfirmed", automaticRetries: 0 },
      rendererErrors: logs,
      steps: restored.steps.map((s, i) => ({
        owner: s.agentName,
        provider: s.delivery.operation.provider,
        operation: s.delivery.operation.action,
        account: s.delivery.operation.accountLabel,
        location: s.delivery.operation.targetUrl,
        to: s.delivery.operation.to,
        subject: s.delivery.operation.subject,
        bodySha256: sha(finalBodies[i]),
        remoteId: s.delivery.remoteId,
        receiptId: s.delivery.id,
        status: s.delivery.status,
      })),
      screens,
    };
    const report = path.join(run, "connector-plan.json");
    fs.writeFileSync(report, JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify({ ok: true, report }));
  } finally {
    await close().catch(() => {});
    if (server) {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  }
}
main().catch((e) => {
  console.error(e.stack || e.message);
  process.exitCode = 1;
});
