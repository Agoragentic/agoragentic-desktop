"use strict";

const { _electron: electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const profile = fs.mkdtempSync(path.join(root, ".smoke-managed-"));
const evidence = path.join(profile, "evidence");
fs.mkdirSync(evidence);

(async () => {
  const desktop = await electron.launch({
    executablePath: require("electron"),
    args: [root],
    timeout: 45000,
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, ELECTRON_RUN_AS_NODE: undefined },
  });
  try {
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(20000);
    await page.getByRole("button",{name:"Set up a local model",exact:true}).click();
    await page.getByRole("heading", { name: "Set up Agoragentic" }).waitFor();
    await page.getByRole("button", { name: "Open workspace without setup" }).click();
    await page.getByRole("button", { name: "Connectors", exact: true }).click();
    const panel = page.locator(".connected-apps");
    await panel.getByRole("heading", { name: "No apps connected" }).waitFor();
    assert.ok((await panel.locator(".managed-provider-card").count()) > 0, "catalog is visible without an extra step");
    await page.screenshot({ path: path.join(evidence, "connections-empty.png"), fullPage: true });
    await panel.locator(".managed-provider-card").first().waitFor();
    await panel.getByRole("searchbox", { name: "Search apps" }).fill("notion");
    assert.equal(await panel.locator(".managed-provider-card").count(), 1);
    assert.equal(await panel.getByRole("heading", { name: "Notion", exact: true }).count(), 1);
    await page.screenshot({ path: path.join(evidence, "connections-search.png"), fullPage: true });

    await page.evaluate(async () => {
      const host = document.createElement("div");
      host.id = "synthetic-managed";
      document.body.append(host);
      const state = { configured: true, providers: [{ id: "github", label: "GitHub", description: "Synthetic", connected: false, status: "available" }] };
      let attempts = 0;
      const app = {
        managed: async (action) => {
          if (action === "connect") { attempts += 1; state.providers[0].status = attempts === 1 ? "pending" : "connected"; state.providers[0].connected = attempts > 1; }
          if (action === "cancel") state.providers[0].status = "available";
          return state;
        },
        notify: () => {},
      };
      const module = await import("./connected-apps.js");
      await module.mountConnectedApps(host, app);
    });
    const synthetic = page.locator("#synthetic-managed");
    await synthetic.getByRole("button", { name: "Connect", exact: true }).click();
    await synthetic.locator(".managed-status.pending").waitFor();
    await synthetic.getByRole("button", { name: "Cancel", exact: true }).click();
    await synthetic.getByRole("button", { name: "Connect", exact: true }).click();
    await synthetic.locator(".managed-status.success").waitFor();
    await page.screenshot({ path: path.join(evidence, "managed-connected.png"), fullPage: true });
    console.log(JSON.stringify({ ok: true, evidence, checks: ["normal onboarding", "skip to Connections", "empty state", "catalog search", "connect", "pending", "cancel", "connected"] }, null, 2));
  } finally { await desktop.close(); }
})().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
