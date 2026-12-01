"use strict";

const { _electron: electron } = require("playwright-core");
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const dir = fs.mkdtempSync(path.join(root, ".smoke-integrations-"));
const profile = path.join(dir, "profile");
const fixture = path.join(dir, "fixture-project");
fs.mkdirSync(fixture, { recursive: true });
fs.writeFileSync(
  path.join(fixture, "README.md"),
  "# Isolated integration fixture\n",
  "utf8",
);
const packaged = process.argv[2]
  ? path.resolve(process.argv[2])
  : require("electron");
const args = process.argv[2] ? [] : [root];

async function main() {
  let desktop;
  try {
    desktop = await electron.launch({
      executablePath: packaged,
      args,
      timeout: 45000,
      env: {
        ...process.env,
        AGORAGENTIC_DESKTOP_DATA: profile,
        ELECTRON_RUN_AS_NODE: undefined,
      },
    });
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(20000);
    await page.evaluate(() => window.workspace.autopilot("stop"));
    await page.getByRole("button",{name:"Set up a local model",exact:true}).click();
    await page.getByRole("button", { name: "Quick setup", exact: true }).waitFor();
    const firstRun = await page.getByRole("button", { name: "Quick setup", exact: true }).count();
    if (firstRun) {
      await page.getByText("Customize", { exact: true }).click();
      await page.getByRole("button", { name: "Open workspace without setup", exact: true }).click();
    }

    // Offline note, Ctrl+K source attachment, and real local chat first send.
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "New note", exact: true }).first().click();
    await page.getByLabel("Title", { exact: true }).fill("Integration note");
    await page
      .getByLabel("Note", { exact: true })
      .fill("Isolated local source evidence.");
    await page.getByRole("button", { name: "Save note" }).click();
    await page.screenshot({ path: path.join(dir, "knowledge.png") });
    await page
      .locator('nav button[data-page="chat"]')
      .click();
    await page.keyboard.press("Control+K");
    const search = page.locator(
      'dialog.quick-search input[aria-label="Workspace search query"]',
    );
    await search.fill("Integration note");
    await page.getByRole("button", { name: "Attach excerpt" }).click();
    const compose = page.locator("textarea[aria-label*='Message']");
    await compose.fill("Reply with the word OK.");
    await compose.press("Enter");
    await page
      .locator("article.turn.user")
      .getByText("Reply with the word OK.")
      .waitFor();
    await page.waitForFunction(
      () => !document.body.innerText.includes("Generating a reply…"),
      null,
      { timeout: 180000 },
    );
    const assistantText = await page
      .locator("article.turn.assistant p")
      .last()
      .innerText();
    assert.notEqual(
      assistantText,
      "Generating a reply…",
      "local chat did not finish",
    );

    // Actual Risk Fork classifier: payment maps to wallet_or_payment and persists a verified hash.
    if (!(await page.locator("#workspace-tools").evaluate((d) => d.open))) await page.locator("#workspace-tools summary").click();
    await page
      .getByRole("button", { name: "Agoragentic tools", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "Check a project folder" })
      .waitFor();
    await page.locator("select").selectOption("spend");
    await page
      .getByRole("button", { name: "Classify proposed operation" })
      .click();
    await page.getByRole("status").filter({ hasText: "decision" }).waitFor();
    const riskStatus = await page
      .getByRole("status")
      .filter({ hasText: "decision" })
      .innerText();
    assert.match(riskStatus, /decision sha256:[a-f0-9]{12}/);

    // Account vault boundary: save a synthetic token then disconnect without a remote read.
    await page
      .getByRole("button", { name: "Connectors", exact: true })
      .click();
    await page.screenshot({ path: path.join(dir, "connections-catalog.png") });
    for (const d of await page.locator("details.connections-technical, details.connections-records").all())
      if (!(await d.evaluate((x) => x.open))) await d.locator(":scope > summary").click();
    await page.locator('[data-service="slack"]').click();
    await page
      .locator('[data-form="credential"] input[name="token"]')
      .fill("synthetic-token-123");
    await page
      .locator('[data-form="credential"]')
      .getByRole("button", { name: "Save account token" })
      .click();
    await page.getByText("Token saved securely.", { exact: true }).waitFor();
    await page.locator('[data-disconnect="slack"]').click();
    await page.getByText("slack: disconnected", { exact: true }).waitFor();

    // Risk Fork is deliberately a public-source inspection, not a private runtime claim.
    await page.locator('[data-service="public"]').click();
    await page
      .locator('[data-form="ecosystem"] select[name="source"]')
      .selectOption("risk-fork");
    await page.getByRole("button", { name: "Refresh public source" }).click();
    await page
      .locator(".connections-records")
      .getByText("Risk Fork", { exact: true })
      .first()
      .waitFor({ timeout: 30000 });

    const workspacePath = path.join(profile, "workspace.json");
    const saved = JSON.parse(fs.readFileSync(workspacePath, "utf8"));
    const conversation = saved.conversations.find((item) =>
      item.messages.some(
        (message) => message.content === "Reply with the word OK.",
      ),
    );
    assert.ok(conversation, "local chat was not persisted");
    assert.ok(
      conversation.messages.some(
        (message) =>
          message.source && /Integration note/.test(message.source.title),
      ),
      "source descriptor was not persisted",
    );
    assert.equal(
      saved.ecosystem.decisions[0].normalized_input.capabilities
        .wallet_or_payment,
      true,
    );
    assert.match(
      saved.ecosystem.decisions[0].decision_hash,
      /^sha256:[a-f0-9]{64}$/,
    );
    console.log(
      JSON.stringify(
        {
          ok: true,
          firstRun: Boolean(firstRun),
          ctrlKSourceAttach: true,
          localChat: true,
          tokenSaveDisconnect: true,
          riskForkVerified: true,
          screenshots: ["knowledge.png", "connections-catalog.png"],
          profile,
        },
        null,
        2,
      ),
    );
  } finally {
    await desktop?.close().catch(() => {});
  }
}
main().catch((error) => {
  console.error(error.stack || error.message);
  console.error(`Evidence directory: ${dir}`);
  process.exitCode = 1;
});
