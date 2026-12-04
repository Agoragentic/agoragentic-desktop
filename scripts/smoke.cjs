"use strict";
const { containsWorkspacePlaintext } = require("./smoke-workspace-storage.cjs");
// Run with node scripts/smoke.cjs [path-to-packaged-exe]. Only the public catalog is contacted.
const { _electron: electron } = require("playwright-core");
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const root = path.join(__dirname, "..");
const dir = fs.mkdtempSync(path.join(root, ".smoke-"));
const profile = path.join(dir, "profile");
const fixture = path.join(dir, "Sample project");
const handoff = path.join(dir, "handoff.md");
fs.mkdirSync(fixture);
const executablePath = process.argv[2]
  ? path.resolve(process.argv[2])
  : require("electron");
const args = process.argv[2] ? [] : [root];
async function open() {
  return electron.launch({
    executablePath,
    args,
    timeout: 35000,
    env: {
      ...process.env,
      AGORAGENTIC_DESKTOP_DATA: profile,
      ELECTRON_RUN_AS_NODE: undefined,
    },
  });
}
(async () => {
  let desktop;
  try {
    desktop = await open();
    const p = await desktop.firstWindow();
    p.setDefaultTimeout(15000);
    // Specialist pages live under the Workspace tools menu in the rail.
    const go = async (name) => {
      const target = p.locator("#workspace-tools").getByRole("button", { name, exact: true });
      if (!(await target.isVisible())) await p.locator("#workspace-tools summary").click();
      await target.click();
    };
    const errors = [];
    await p.evaluate(() => window.workspace.autopilot("stop"));
    p.on("pageerror", (e) => errors.push(e.message));
    await p.getByRole("button",{name:"Set up a local model",exact:true}).click();
    await p.getByRole("button", { name: "Quick setup", exact: true }).waitFor();
    await p.getByText("Customize", { exact: true }).click();
    await p.getByRole("button", { name: "Use included offline starter", exact: true }).waitFor();
    await p.screenshot({ path: path.join(dir, "setup.png") });
    await p.getByRole("button", { name: "Use included offline starter", exact: true }).click();
    // Setup finishes on a new conversation with the composer ready.
    await p.getByRole("textbox", { name: "Message your local model" }).waitFor();
    await p.screenshot({ path: path.join(dir, "desktop.png") });
    await p
      .getByRole("textbox", { name: "Message your local model" })
      .fill("Answer with the one-word result only. What is two plus two?");
    await p.getByRole("button", { name: "Send ↑" }).click();
    await p.waitForFunction(
      () =>
        document.querySelector(".turn.assistant p") &&
        !document
          .querySelector(".turn.assistant p")
          .textContent.includes("Generating"),
      {},
      { timeout: 180000 },
    );
    const answer = await p.locator(".turn.assistant p").last().innerText();
    assert.ok(answer.trim());
    console.log("Bundled model replied:", answer.slice(0, 180));
    await p.getByRole("button", { name: "Settings", exact: true }).click();
    await p.getByText("Marketplace account", { exact: true }).waitFor();

    // With no key saved, the key field and Save sit under "Already have a key?".
    const haveKey = p.getByText("Already have a key?", { exact: true });
    if (await haveKey.count()) await haveKey.click();
    await p.getByRole("button", { name: "Save settings", exact: true }).click();
    await p.getByText("Settings saved.").waitFor();
    // Models lives in Settings now (as in Linger).
    await p.locator('[data-page="settings"]').first().click();
    await p.getByRole("button", { name: "Models", exact: true }).click();
    const cloud = p.locator(".cloud-settings").filter({ hasText: "Hosted models" });
    await cloud.getByLabel("Provider", { exact: true }).waitFor();
    assert.equal(
      await cloud
        .getByLabel("Provider", { exact: true })
        .locator("option")
        .count(),
      4,
    );
    await cloud
      .getByLabel("Provider", { exact: true })
      .selectOption("anthropic");
    await cloud
      .getByLabel("API key", { exact: true })
      .fill("synthetic-test-key-for-ui");
    await cloud.getByRole("button", { name: "Save key", exact: true }).click();
    await p.waitForFunction(
      () =>
        document.querySelector(".cloud-settings input[type=password]").value ===
        "",
    );
    await cloud.getByLabel("Model", { exact: true }).fill("fixture-model");
    await cloud.getByRole("button", { name: "Use this provider" }).click();
    await p.waitForFunction(async () => (await window.workspace.settings("get"))?.provider === "anthropic");
    assert.equal(containsWorkspacePlaintext(profile, "synthetic-test-key-for-ui"), false);
    await desktop.evaluate(
      ({ dialog }, testPaths) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [testPaths.fixture],
        });
        dialog.showSaveDialog = async () => ({
          canceled: false,
          filePath: testPaths.handoff,
        });
      },
      { fixture, handoff },
    );
    await go("Projects & agents");
    await p.locator('[data-form="import"] button').click();
    await p.getByText(fixture, { exact: true }).waitFor();
    await p.getByText("Add an outside agent", { exact: true }).click();
    await p
      .locator('[data-form="agent"] [name="name"]')
      .fill("Fixture operator");
    await p.locator('[data-form="agent"] button').click();
    await p.getByText("Fixture operator", { exact: true }).first().waitFor();
    const task = p.locator('[data-form="task"]');
    await task.locator('[name="title"]').fill("Review rollout");
    await task
      .locator('[name="description"]')
      .fill("Verify the workspace handoff.");
    await task
      .locator('[name="assigneeId"]')
      .selectOption({ label: "Fixture operator" });
    await task.getByRole("button").click();
    await p.locator('[data-form="status"]').waitFor();
    const off = p.locator('[data-form="handoff"]');
    await off.locator('[name="title"]').fill("Rollout handoff");
    await off
      .locator('[name="objective"]')
      .fill("Verify the workspace handoff.");
    await off.locator('[name="acceptance"]').fill("Record evidence");
    await off.getByRole("button").click();
    await p.getByRole("button", { name: "Export Markdown" }).click();
    await p.waitForFunction(() =>
      document.querySelector("#notice")?.textContent.includes("handoff.md"),
    );
    assert.match(fs.readFileSync(handoff, "utf8"), /Record evidence/);
    await go("Marketplace");
    await p
      .getByRole("button", { name: "Review capability" })
      .first()
      .waitFor({ timeout: 30000 });
    await p.locator("#notice").waitFor({ state: "hidden", timeout: 10000 });
    await p.screenshot({ path: path.join(dir, "marketplace.png") });
    await p.getByRole("button", { name: "Review capability" }).first().click();
    await p.getByLabel("Provider input (JSON)").waitFor();
    if (await p.getByRole("button", { name: "Execution on hold" }).count())
      assert.ok(
        await p.getByRole("button", { name: "Execution on hold" }).isDisabled(),
      );
    // Replace only the gateway transport in this disposable instance. All external
    // effects of the following purchase are fixtures, including the credential.
    await desktop.evaluate(({ app, ipcMain }) => {
      const module = process.getBuiltinModule("node:module");
      const path = process.getBuiltinModule("node:path");
      const localRequire = module.createRequire(
        path.join(app.getAppPath(), "src", "main.cjs"),
      );
      const { createMarket } = localRequire("./market.cjs");
      const market = createMarket({
        getToken: () => "test-account",
        fetchImpl: async (url, options) => {
          const route = new URL(url).pathname;
          let reply;
          if (route === "/api/listings")
            reply = {
              capabilities: [
                {
                  id: "fixture",
                  name: "Synthetic Echo",
                  category: "devtools",
                  input_schema: { properties: { text: { type: "string" } } },
                },
              ],
              total: 1,
            };
          else if (route === "/api/commerce/quotes")
            reply = {
              quote: {
                capability: { id: "fixture", name: "Synthetic Echo" },
                quote_id: "local-quote",
                quoted_price_usdc: 0.02,
                execution_ready: true,
              },
            };
          else if (route === "/api/commerce/procurement/check")
            reply = { procurement_check: { decision: { status: "allowed" } } };
          else if (route === "/api/execute") {
            const body = JSON.parse(options.body);
            if (
              body.quote_id !== "local-quote" ||
              body.input.text !== "test input"
            )
              throw Error("Unexpected locked request");
            reply = {
              invocation_id: "test-invocation",
              status: "completed",
              result: { text: body.input.text },
            };
          } else throw Error("Unexpected synthetic route " + route);
          return Response.json(reply);
        },
      });
      ipcMain.removeHandler("desk:market");
      ipcMain.handle("desk:market", async (_event, action, payload) => ({
        ok: true,
        value: await market(action, payload),
      }));
    });
    await go("Marketplace");
    await p.getByRole("button", { name: "Review capability" }).first().click();
    await p.getByLabel("Provider input (JSON)").fill('{"text":"test input"}');
    await p.getByRole("button", { name: "Request quote" }).click();
    await p
      .getByRole("button", { name: "Confirm and run for 0.02 USDC" })
      .click();
    await p.getByRole("heading", { name: "Execution receipt" }).waitFor();
    assert.match(await p.locator(".panel pre").innerText(), /test-invocation/);
    console.log(
      "Synthetic Marketplace purchase, locked input and receipt passed.",
    );
    assert.deepEqual(errors, []);
    console.log(
      "Projects, assigned task, handoff export, Settings and Marketplace navigation passed.",
    );
    await desktop.close();
    desktop = await open();
    const resumed = await desktop.firstWindow();
    await resumed.locator("#history").getByRole("button", { name: /two plus two/i }).first().click();
    await resumed.locator(".thread .turn.assistant").filter({ hasText: answer.trim() }).first().waitFor();
    const workspace = await resumed.evaluate(() =>
      window.workspace.projects("snapshot"),
    );
    assert.equal(workspace.projects.length, 1);
    assert.equal(workspace.handoffs.length, 1);
    console.log("Chat and workspace survived restart. Evidence:", dir);
  } finally {
    await desktop?.close().catch(() => {});
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
