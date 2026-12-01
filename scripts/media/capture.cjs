"use strict";

// Capture real Desktop components with fictional, account-free sample data.
// All state and output stays in the caller-supplied scratch directory.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { _electron } = require("playwright-core");
const root = path.resolve(__dirname, "../..");
const output = path.resolve(process.argv[2] || path.join(root, ".media-work"));
const executable = process.argv[3] || require("electron");
fs.mkdirSync(output, { recursive: true });
const now = "2026-12-01T14:00:00.000Z";
const agents = [
  { id: "agent-scout", name: "Scout", goal: "Find blockers and cite the evidence.", avatarSeed: 23, avatarSerial: 2, portrait: 1, status: "available" },
  { id: "agent-editor", name: "Editor", goal: "Draft a concise handoff for the owner.", avatarSeed: 41, avatarSerial: 3, portrait: 2, status: "available" },
  { id: "agent-checker", name: "Checker", goal: "Verify claims against the selected sources.", avatarSeed: 67, avatarSerial: 4, portrait: 3, status: "available" },
];
const message = (id, content, agent) => ({ id, content, role: agent ? "assistant" : "user", ...(agent ? { agentId: agent.id, agentName: agent.name, agentAvatarSeed: agent.avatarSeed, agentAvatarSerial: agent.avatarSerial, agentPortrait: agent.portrait } : {}), created: now });
const plan = {
  id: "sample-plan", conversationId: "sample-plan-chat", roomId: "plan-room", revision: 1, status: "proposed",
  objective: "Prepare an evidence-linked release handoff.",
  roster: agents.map(({ id, name, goal }) => ({ id, name, goal })),
  steps: [
    { id: "step-1", instruction: "Read notes and cite blockers.", agentId: agents[0].id, agentName: "Scout", target: "local", status: "pending", result: "" },
    { id: "step-2", instruction: "Draft the owner handoff.", agentId: agents[1].id, agentName: "Editor", target: "local", status: "pending", result: "" },
  ],
  receipts: [{ at: now, stage: "proposed", description: "Plan proposed for review.", revision: 1 }],
  sources: [],
};
const fixture = {
  version: 1, setupComplete: true, uiTheme: "light", settings: { provider: "starter", model: "" },
  workspace: { agents, projects: [], tasks: [], handoffs: [], activity: [] },
  desktopProfile: { schema: 1, id: "public-media-sample", backgroundOnClose: false },
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false },
  personalAgents: { checkIn: { enabled: false } },
  profileSetup: { stage: "done" }, roomSkills: [], goalRoutines: [],
  roomLibrary: { rooms: [
    { id: "sample-room", name: "Release room", description: "A sample launch handoff.", ownerAgentId: agents[0].id, memberAgentIds: agents.map(a => a.id), conversationIds: ["sample-chat"], createdAt: now, updatedAt: now },
    { id: "plan-room", name: "Plan the handoff", description: "A sample plan.", ownerAgentId: agents[0].id, memberAgentIds: agents.map(a => a.id), conversationIds: ["sample-plan-chat"], createdAt: now, updatedAt: now },
  ], folders: [], pages: [], activity: [] },
  conversations: [
    { id: "sample-chat", title: "Release readiness", roomId: "sample-room", updated: now, messages: [
      message("ask", "What still needs an owner before the release?"),
      message("scout", "One item needs an owner: the rollback check. The launch notes still mark it as open. Assign a test owner before the go / no-go review.", agents[0]),
      message("editor", "I can draft the handoff with an owner, next action and closing condition for each blocker. You can edit it here before anything is sent.", agents[1]),
      message("checker", "I’ll compare the completed checklist with the installer receipt and flag any claim that still needs evidence.", agents[2]),
    ] },
    { id: "sample-plan-chat", title: "Plan the handoff", roomId: "plan-room", updated: now, messages: [
      message("plan-ask", "Plan a release handoff for Scout and Editor. Let me review it first."),
      { id: "plan", role: "assistant", kind: "room-plan", content: "Room plan · Prepare the handoff · proposed", created: now, plan },
    ] },
    { id: "sample-estimate", title: "Estimate effort", updated: now, messages: [
      message("estimate-ask", "Create an interactive estimate for 4 reviews at 15 minutes each, with 10 minutes of setup."),
      { id: "estimate", role: "assistant", content: "Adjust the review count to compare the effort.", created: now, generatedSurface: { schema: "agoragentic.generated-surface.v1", origin: "model", kind: "calculator", title: "Review effort", quantity: 4, unitAmount: 15, fixedAmount: 10, quantityLabel: "Reviews", unitAmountLabel: "Minutes per review", fixedAmountLabel: "Setup minutes", totalLabel: "Total time", units: "minutes", source: "Illustrative assumptions: 4 reviews × 15 minutes + 10 minutes setup." } },
    ] },
  ],
};
const report = { kind: "actual-ui-with-fictional-fixtures", externalActions: false, captures: [], assertions: [] };
async function launch(profile, fresh = false) {
  fs.mkdirSync(profile, { recursive: true });
  if (!fresh) fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(fixture));
  const app = await _electron.launch({ executablePath: executable, args: process.argv[3] ? [] : [root], env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, TEMP: output, TMP: output, ELECTRON_RUN_AS_NODE: undefined }, timeout: 45000 });
  const page = await app.firstWindow(); page.setDefaultTimeout(20000);
  report.version = await app.evaluate(({ app }) => app.getVersion());
  const cdp = await page.context().newCDPSession(page);
  const resize = async (width, height = 740) => cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
  await resize(1280);
  await page.evaluate(() => window.agoragenticTheme?.set("light"));
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  await page.evaluate(() => document.fonts.ready);
  return { app, page, resize };
}
async function shot(page, locator, name) {
  await locator.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(150);
  const box = await locator.boundingBox();
  assert(box?.width > 0 && box?.height > 0);
  await locator.screenshot({ path: path.join(output, name + ".png"), animations: "disabled", caret: "hide" });
  report.captures.push({ name, width: Math.round(box.width * 2), height: Math.round(box.height * 2) });
}
async function roomCaptures() {
  const { app, page, resize } = await launch(path.join(output, "room-profile"));
  try {
    await page.evaluate(() => Array.from(document.querySelectorAll('[data-page="chat"]')).find(element => element.offsetParent !== null)?.click());
    fs.writeFileSync(path.join(output, "startup.txt"), await page.locator('body').innerText());
    await page.locator('#history').getByRole("button", { name: "Release room", exact: true }).click();
    const content = page.getByRole("region", { name: "Workspace content" });
    await shot(page, content, "room");
    await resize(940);
    await shot(page, content, "room-focused");
    await resize(940);
    const composer = page.locator("textarea").last();
    await composer.fill("@Sc");
    await shot(page, content, "mention-1");
    await composer.fill("@Scout review the release notes");
    await shot(page, content, "mention-2");
    await composer.fill("");
    await shot(page, content, "mention-0");
    await resize(1280, 1100);
    await page.locator('#history').getByRole("button", { name: "Plan the handoff", exact: true }).click();
    const card = page.locator('.room-plan-card').last();
    await shot(page, card, "plan-0");
    await card.getByRole("button", { name: "Edit plan", exact: true }).click();
    await card.getByLabel("Step 2 owner", { exact: true }).selectOption("agent-checker");
    await card.getByLabel("Step 2 instruction", { exact: true }).fill("Verify the release checklist.");
    await card.getByLabel("Step 2 instruction", { exact: true }).blur();
    await shot(page, card, "plan-1");
    await shot(page, card.locator('.room-plan-editor'), "plan-editor");
    const controls = await card.locator('textarea,input,select,button').evaluateAll(nodes => nodes.map(n => ({ tag: n.tagName, type: n.type, text: n.textContent?.slice(0,100), label: n.getAttribute('aria-label'), value: n.value })));
    fs.writeFileSync(path.join(output, "plan-controls.json"), JSON.stringify(controls, null, 2));
    await card.getByRole("button", { name: "Save edits", exact: true }).click();
    await card.getByText("Room plan · Revision 2", { exact: true }).waitFor();
    await shot(page, card, "plan-2");
    report.assertions.push("Edited the second step and owner, saved revision 2 without approving or running it.");
    await resize(940);
    await page.locator('#history').getByRole("button", { name: "Estimate effort", exact: true }).click();
    const calc = page.locator('[data-generated-surface="calculator"]').last();
    await shot(page, calc, "estimate-0");
    assert.match(await calc.getByRole("status").innerText(), /70 minutes/);
    await calc.locator('input[type="number"]').first().fill("5");
    await calc.locator('input[type="number"]').first().blur();
    assert.match(await calc.getByRole("status").innerText(), /85 minutes/);
    await shot(page, calc, "estimate-1");
    report.assertions.push("Interactive estimate changed from 70 to 85 minutes.");
    fs.writeFileSync(path.join(output, "room-page.txt"), await page.locator('body').innerText());
  } finally { await app.close(); }
}
async function providerCaptures() {
  const { app, page, resize } = await launch(path.join(output, "provider-profile"), true);
  try {
    await resize(960);
    await page.getByRole("button", { name: "Set up a local model", exact: true }).click();
    await page.getByText("Use existing Codex, Claude or an API", { exact: true }).click();
    const form = page.locator('.setup-inference .desktop-inference');
    await form.locator('.status').filter({ hasText: "detected" }).waitFor({ timeout: 30000 });
    const select = form.getByLabel("Chat provider");
    for (const [i, value] of ["codex", "claude", "api"].entries()) {
      await select.selectOption(value); await select.blur();
      if (value === "api") {
        await form.getByLabel("Chat model").fill("qwen3-8b");
        await form.getByLabel("Completion endpoint").fill("http://localhost:1234/v1/chat/completions");
        await form.getByLabel("Completion endpoint").blur();
      }
      await shot(page, form, `provider-${i}`);
    }
    report.assertions.push("Provider choices captured without saving settings or performing sign-in. Read-only detection reports the existing machine's Codex sign-in and installed Claude CLI; no account identity or credentials are captured.");
  } finally { await app.close(); }
}
(async () => {
  await roomCaptures(); await providerCaptures();
  fs.writeFileSync(path.join(output, "capture-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
