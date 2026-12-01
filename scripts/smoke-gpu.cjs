"use strict";
// Usage: node scripts/smoke-gpu.cjs <path-to-exe> <model-folder> [--installed]
// Pass --installed to activate the real installed workspace without sending a chat.
// The model must already exist on the selected drive to reuse the file.
const { _electron: electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const exe = process.argv[2] && path.resolve(process.argv[2]);
const modelFolder = process.argv[3] && path.resolve(process.argv[3]);
const installed = process.argv.includes("--installed");
if (!exe || !modelFolder) {
  console.error(
    "Usage: node scripts/smoke-gpu.cjs <exe> <model-folder> [--installed]",
  );
  process.exit(2);
}
if (!fs.existsSync(exe) || !fs.statSync(exe).isFile())
  throw new Error(`Executable not found: ${exe}`);
if (!fs.existsSync(modelFolder) || !fs.statSync(modelFolder).isDirectory())
  throw new Error(`Model folder not found: ${modelFolder}`);

const root = path.join(__dirname, "..");
const evidence = fs.mkdtempSync(path.join(root, ".smoke-gpu-"));
const profile = path.join(evidence, "profile");
const screenshot = (name) => path.join(evidence, `${name}.png`);

async function main() {
  let desktop;
  try {
    const launchEnv = { ...process.env, ELECTRON_RUN_AS_NODE: undefined };
    if (installed) delete launchEnv.AGORAGENTIC_DESKTOP_DATA;
    else launchEnv.AGORAGENTIC_DESKTOP_DATA = profile;
    desktop = await electron.launch({
      executablePath: exe,
      args: process.argv.includes("--source") ? [root] : [],
      timeout: 45000,
      env: launchEnv,
    });
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(30000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));

    // Drive/folder selection is intercepted only for this disposable process.
    await desktop.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async (_parent, options) => ({
        canceled: false,
        filePaths: options.properties?.includes("openDirectory")
          ? [selected]
          : [],
      });
    }, modelFolder);

    const initial = await page.evaluate(() => window.workspace.settings("get"));
    if (initial.setupComplete) {
      await page.locator('[data-page="settings"]').click(); await page.locator('.settings-nav-link[data-section="models"]').click();
    } else {
      await page.getByRole("button",{name:"Set up a local model",exact:true}).click();
      await page.getByRole("button", { name: "Quick setup", exact: true }).waitFor();
      await page.getByText("Customize", { exact: true }).click();
      await page.getByRole("button", { name: "Choose drive or folder" }).click();
      await page.waitForFunction(async folder=>(await window.workspace.library("list")).directory.toLowerCase()===folder.toLowerCase(),modelFolder);
      const recommended=await page.evaluate(()=>window.workspace.library("recommend"));
      console.log("Quick setup recommendation",JSON.stringify({id:recommended?.id,label:recommended?.label,bytes:recommended?.bytes}));
      await page.getByRole("button", { name: "Quick setup", exact: true }).click();
      await page.locator('nav button[data-page="chat"]').waitFor({timeout:300000});
      if(process.argv.includes("--quick-only")){
        await page.evaluate(()=>window.workspace.autopilot("stop"));
        const result=await page.evaluate(async()=>({settings:await window.workspace.settings("get"),hardware:await window.workspace.library("hardware"),library:await window.workspace.library("list")}));
        assert.equal(result.settings.provider,"library");assert.equal(path.normalize(result.library.directory),modelFolder);
        fs.writeFileSync(path.join(evidence,"quick-setup-receipt.json"),JSON.stringify({version:await page.evaluate(async()=>(await window.workspace.setup("inspect")).version),...result},null,2));
        console.log(JSON.stringify({verified:true,provider:result.settings.provider,model:result.settings.model,drive:result.library.directory,device:result.hardware.vulkanDevice?.name,evidence}));return;
      }
      await page.locator('[data-page="settings"]').click(); await page.locator('.settings-nav-link[data-section="models"]').click();
    }
    await page.locator(".model-library").waitFor();

    const option = page
      .locator(".model-library .model-row", { hasText: /Qwen3 14B|14B.*Q4/i })
      .first();
    await option.waitFor({ timeout: 30000 });
    await option.click();
    assert.equal(await option.getAttribute("aria-checked"), "true");
    await page.screenshot({ path: screenshot("gpu-model-selected") });

    const recommendation = await page.evaluate(() =>
      window.workspace.library("recommend"),
    );
    assert.equal(
      recommendation?.id,
      "qwen3-14b-q4km",
      "Expected this laptop to recommend the 14B model",
    );
    const hardware = await page.evaluate(() =>
      window.workspace.library("hardware"),
    );
    const panel = page.locator(".model-library");
    await panel.getByRole("button", { name: /^(Download and test|Test model)$/ }).click();
    await page.waitForFunction(
      () => {
        const status = document.querySelector(
          ".model-library [role=status]",
        )?.textContent;
        const visible = [
          ...document.querySelectorAll(".model-library button"),
        ].find((x) => x.textContent === "Use verified model" && !x.hidden);
        const idle = [
          ...document.querySelectorAll(".model-library button"),
        ].find((x) => /^(Download and test|Test model)$/.test(x.textContent) && !x.disabled);
        return visible || (idle && status);
      },
      null,
      { timeout: 300000 },
    );
    const activation = await panel.getByRole("status").innerText();
    assert.match(activation, /Verified on Vulkan\d+/i);
    assert.match(activation, /\d+\/\d+ layers on GPU/i);
    await page.screenshot({ path: screenshot("gpu-activation") });
    await panel.getByRole("button", { name: "Use verified model" }).click();
    await page.waitForFunction(
      async () => {
        const settings = await window.workspace.settings("get");
        return (
          settings.provider === "library" && settings.model === "qwen3-14b-q4km"
        );
      },
      null,
      { timeout: 30000 },
    );
    const current = await page.evaluate(() => window.workspace.library("list"));
    assert.equal(current.selected, recommendation.id);
    assert.equal(path.normalize(current.directory), modelFolder);
    const measured = {
      recommendation: recommendation.label,
      gpu: hardware.vulkanDevice,
      ramMiB: hardware.ramMiB,
      activation,
      selected: current.selected,
      activatedModel: current.model || current.selected,
      activationScore: current.score ?? current.activationScore ?? null,
    };
    // The scheduler must start without a Run button click.
    await page.locator("#workspace-tools").evaluate((n) => { n.open = true; });
    await page.getByRole("button", { name: "Agent activity", exact: true }).click();
    let activity;
    const deadline = Date.now() + 480000;
    do {
      activity = await page.evaluate(() =>
        window.workspace.autopilot("snapshot"),
      );
      if (activity.receipts[0] && activity.receipts[0].status !== "running")
        break;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    } while (Date.now() < deadline);
    const receipt = activity.receipts[0];
    assert.ok(
      receipt && receipt.receiptKey,
      "Scheduler did not return a receipt key",
    );
    const team = activity.children.filter(
      (c) => c.receiptKey === receipt.receiptKey,
    );
    const metrics = await desktop.evaluate(({ app }) =>
      app.getAppMetrics().map((row) => ({ pid: row.pid })),
    );
    const metricPids = new Set((metrics || []).map((m) => m.pid));
    const childrenEvidence = team.map((c) => {
      assert.ok(c.model, `Missing model for ${c.role}`);
      assert.ok(
        c.risk?.hash && c.risk?.action,
        `Missing Risk Fork decision for ${c.role}`,
      );
      assert.ok(
        c.isolation?.preloadSha256,
        `Missing preload hash for ${c.role}`,
      );
      assert.ok(c.isolation?.pid > 0, `Missing renderer PID for ${c.role}`);
      assert.ok(
        Date.parse(c.startedAt) <= Date.parse(c.finishedAt),
        `Invalid timing for ${c.role}`,
      );
      assert.equal(typeof c.output, "string", `Missing output for ${c.role}`);
      return {
        id: c.id,
        parentId: c.parentId,
        role: c.role,
        model: c.model,
        status: c.status,
        startedAt: c.startedAt,
        finishedAt: c.finishedAt,
        durationMs: Date.parse(c.finishedAt) - Date.parse(c.startedAt),
        outputSha256: crypto
          .createHash("sha256")
          .update(c.output)
          .digest("hex"),
        isolation: c.isolation,
        risk: c.risk,
        rendererObservedAfterRun: metricPids.has(c.isolation.pid),
      };
    });
    fs.writeFileSync(
      path.join(evidence, "activity-summary.json"),
      JSON.stringify(
        {
          id: receipt.id,
          status: receipt.status,
          partial: receipt.partial,
          error: receipt.error,
          model: measured.activatedModel,
          activationScore: measured.activationScore,
          timings: {
            startedAt: receipt.startedAt,
            finishedAt: receipt.finishedAt,
            durationMs:
              Date.parse(receipt.finishedAt) - Date.parse(receipt.startedAt),
          },
          memoryId:
            receipt.steps.find((s) => s.name === "Update knowledge and memory")
              .result?.memoryId || null,
          steps: receipt.steps.map((s) => ({
            name: s.name,
            status: s.status,
            error: s.error,
          })),
          agents: childrenEvidence,
        },
        null,
        2,
      ),
    );
    assert.equal(receipt.status, "completed", receipt.error);
    assert.equal(receipt.steps.length, 6);
    assert.ok(receipt.scheduled);
    assert.equal(receipt.partial, false);
    assert.equal(team.length, 4);
    assert.equal(
      team.find((c) => c.role === "verifier").parentId,
      team.find((c) => c.role === "researcher").id,
    );
    assert.ok(
      team.every(
        (c) =>
          c.isolation?.kind === "chromium-sandbox" && c.status === "completed",
      ),
    );
    assert.ok(
      team.every(
        (c) =>
          c.model &&
          c.output &&
          c.isolation?.preloadSha256 &&
          c.risk?.hash &&
          c.risk?.action,
      ),
    );
    assert.ok(
      childrenEvidence.every((c) => !c.rendererObservedAfterRun),
      "A child renderer PID remained after the run",
    );
    assert.ok(
      receipt.steps.find((s) => s.name === "Update knowledge and memory").result
        .memoryId,
    );
    await page.screenshot({ path: screenshot("agent-activity") });
    measured.agentReceipt = receipt.id;
    measured.children = team.length;
    if (installed) {
      console.log(
        JSON.stringify(
          {
            ok: errors.length === 0,
            mode: "installed-activation-only",
            modelFolder,
            activation,
            ...measured,
            evidence,
            screenshots: fs
              .readdirSync(evidence)
              .filter((x) => x.endsWith(".png")),
          },
          null,
          2,
        ),
      );
      assert.deepEqual(errors, []);
      return;
    }

    await page
      .locator('nav button[data-page="chat"]')
      .click();
    const box = page.getByRole("textbox", {
      name: /Message your local model/i,
    });
    await box.fill("What is 17 plus 25? Reply with the number alone.");
    const started = Date.now();
    await page.getByRole("button", { name: /Send/ }).click();
    await page.waitForFunction(
      () => {
        const node = document.querySelector(".turn.assistant p");
        return (
          node &&
          node.textContent &&
          !/Generating|Loading/.test(node.textContent)
        );
      },
      null,
      { timeout: 300000 },
    );
    const latencyMs = Date.now() - started;
    const answer = await page.locator(".turn.assistant p").last().innerText();
    assert.match(answer.trim(), /^42[.!]?$/);
    await page.screenshot({ path: screenshot("gpu-chat") });
      await page.locator('[data-page="settings"]').click(); await page.locator('.settings-nav-link[data-section="models"]').click();
    await page.getByRole("button", { name: "Unload running model" }).click();
    await page
      .locator(".model-library [role=status]")
      .filter({ hasText: "Model unloaded" })
      .waitFor({ timeout: 60000 });
    const idle = await page.evaluate(() => window.workspace.library("list"));
    assert.equal(idle.running, null);
    assert.equal(idle.selected, recommendation.id);
    console.log(
      JSON.stringify(
        {
          ok: errors.length === 0,
          mode: "isolated-synthetic-chat",
          modelFolder,
          activation,
          answer,
          latencyMs,
          ...measured,
          evidence,
          screenshots: fs
            .readdirSync(evidence)
            .filter((x) => x.endsWith(".png")),
        },
        null,
        2,
      ),
    );
    assert.deepEqual(errors, []);
  } finally {
    await desktop?.close().catch(() => {});
  }
}
main().catch((error) => {
  console.error(error);
  console.error(`Evidence directory: ${evidence}`);
  process.exitCode = 1;
});
