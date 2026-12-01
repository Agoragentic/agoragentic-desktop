"use strict";
// Isolated UI workbench smoke. Usage: node scripts/smoke-workbench.cjs [path-to-exe]
// It skips heavyweight model downloads and leaves screenshots/fixtures in .smoke-workbench-*.
const { _electron: electron } = require("playwright-core");
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const root = path.join(__dirname, "..");
const dir = fs.mkdtempSync(path.join(root, ".smoke-workbench-"));
const profile = path.join(dir, "profile");
const fixture = path.join(dir, "fixture-project");
const exportPath = path.join(dir, "connection.md");
fs.mkdirSync(path.join(fixture, "docs"), { recursive: true });
fs.writeFileSync(
  path.join(fixture, "README.md"),
  "# Workbench fixture\nOwner: local operator\n",
  "utf8",
);
fs.writeFileSync(
  path.join(fixture, "docs", "notes.md"),
  "A bounded local evidence fixture.\n",
  "utf8",
);
const packaged = process.argv[2]
  ? path.resolve(process.argv[2])
  : require("electron");
const args = process.argv[2] ? [] : [root];
const shot = (name) => path.join(dir, `${name}.png`);
async function main() {
  let desktop;
  const failures = [];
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
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.getByRole("button",{name:"Set up a local model",exact:true}).click();
    await page.getByRole("button", { name: "Quick setup", exact: true }).waitFor();
    // Keep model downloads out of this workbench smoke; explicitly use the
    // bundled starter through the collapsed Customize surface.
    await page.getByText("Customize", { exact: true }).click();
    await page.getByRole("button", { name: "Use included offline starter", exact: true }).click();
    await page.locator('[data-page="settings"]').click(); await page.locator('.settings-nav-link[data-section="models"]').click();
    await page.locator(".hardware-summary").waitFor();
    await page.locator(".model-library .model-row").first().waitFor();
    await page.screenshot({ path: shot("models-recommendation") });
    assert.ok((await page.locator(".hardware-summary").innerText()).trim());
    assert.ok(
      (await page.locator(".model-library .model-row").count()) >= 3,
    );

    // Real public Hugging Face search/files, but do not download a multi-GB file.
    await page.getByText("Browse Hugging Face", { exact: true }).click();
    await page
      .locator('input[aria-label="Hugging Face search"]')
      .fill("Qwen3-8B-GGUF");
    await page.getByRole("button", { name: "Search Hugging Face" }).click();
    await page
      .getByRole("button", { name: /Qwen\/Qwen3-8B-GGUF/ })
      .waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: /Qwen\/Qwen3-8B-GGUF/ }).click();
    await page
      .getByText("Qwen3-8B-Q4_K_M.gguf", { exact: false })
      .waitFor({ timeout: 30000 });
    await page.screenshot({ path: shot("huggingface-files") });

    // Offline Knowledge note/search.
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "New note", exact: true }).first().click();
    await page.getByLabel("Title").fill("Workbench note");
    await page
      .getByLabel("Note", { exact: true })
      .fill("Offline knowledge smoke evidence");
    await page.getByRole("button", { name: "Save note" }).click();
    await page
      .getByPlaceholder(
        "Search notes, conversations, imported documents and handoffs",
      )
      .fill("offline knowledge");
    await page.getByText("Workbench note", { exact: false }).waitFor();
    await page.screenshot({ path: shot("knowledge") });

    // Actual local Lab run against the bundled starter model.
    if (!(await page.locator("#workspace-tools").evaluate((d) => d.open))) await page.locator("#workspace-tools summary").click();
    await page
      .getByRole("button", { name: "Improvement lab", exact: true })
      .click();
    await page.getByRole("button", { name: "Run local evaluation" }).click();
    await page
      .getByText(/running|passed|iteration-limit|no-improvement/, {
        exact: false,
      })
      .first()
      .waitFor({ timeout: 30000 });
    await page
      .locator("section.panel")
      .filter({ hasText: /Baseline/ })
      .waitFor({ timeout: 240000 });
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("section.panel")].some((x) =>
          /baseline-passed|passed|iteration-limit|no-improvement/.test(
            x.textContent || "",
          ),
        ),
      null,
      { timeout: 240000 },
    );
    const labText = await page
      .locator("section.panel")
      .filter({ hasText: /Baseline/ })
      .first()
      .innerText();
    assert.match(labText, /Baseline/);
    assert.match(
      labText,
      /passed|baseline-passed|iteration-limit|no-improvement/,
    );
    assert.match(labText, /\d+\/\d+ passed/);
    await page.screenshot({ path: shot("lab") });
    assert.ok(
      await page
        .locator("section.panel")
        .filter({ hasText: "Improvement goal" })
        .count(),
    );

    // Connections import and cited Markdown export using dialog fixtures.
    await desktop.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = async (_parent, options) => ({
          canceled: false,
          filePaths: options.properties.includes("openFile")
            ? [paths.document]
            : [paths.fixture],
        });
        dialog.showSaveDialog = async (_parent, _options) => ({
          canceled: false,
          filePath: paths.exportPath,
        });
      },
      { fixture, document: path.join(fixture, "README.md"), exportPath },
    );
    await page
      .getByRole("button", { name: "Connectors", exact: true })
      .click();
    const technical = page.locator("details.connections-technical");
    if (await technical.count() && !(await technical.evaluate((d) => d.open))) await technical.locator(":scope > summary").click();
    await page.locator(".connector-layout").waitFor();
    await page.locator('[data-form="folder"] button').click();
    await page.waitForFunction(() => document.querySelectorAll("[data-export]").length > 0, null, { timeout: 30000 });
    for (const d of await page.locator("details.connections-records, details.connections-technical").all())
      if (!(await d.evaluate((x) => x.open))) await d.locator(":scope > summary").click();
    await page.locator("[data-export]").first().waitFor({ timeout: 30000 });
    await page.locator("[data-export]").first().click();
    await page.getByText("Exported to", { exact: false }).waitFor();
    assert.match(
      fs.readFileSync(exportPath, "utf8"),
      /Provenance|local-folder/,
    );
    await page.screenshot({ path: shot("connections") });

    if (!(await page.locator("#workspace-tools").evaluate((d) => d.open))) await page.locator("#workspace-tools summary").click();
    await page
      .getByRole("button", { name: "Agoragentic tools", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "Check a project folder" })
      .waitFor();
    await page
      .getByRole("button", { name: "Preview with Micro ECF" })
      .click();
    await page.locator("[data-export]").first().waitFor({ timeout: 30000 });
    await page
      .getByRole("button", { name: "Save as Markdown" })
      .first()
      .click();
    await page.getByText("Exported to", { exact: false }).waitFor();
    assert.match(
      fs.readFileSync(exportPath, "utf8"),
      /Local ecosystem evidence|local_no_spend/,
    );
    await page.screenshot({ path: shot("ecosystem") });
    assert.deepEqual(errors, [], `renderer errors: ${errors.join("; ")}`);
    console.log(
      JSON.stringify(
        {
          ok: failures.length === 0,
          failures,
          evidenceDir: dir,
          screenshots: fs.readdirSync(dir).filter((x) => x.endsWith(".png")),
        },
        null,
        2,
      ),
    );
    if (failures.length) process.exitCode = 2;
  } finally {
    await desktop?.close().catch(() => {});
  }
}
main().catch((error) => {
  console.error(error);
  console.error(`Evidence directory: ${dir}`);
  process.exitCode = 1;
});
