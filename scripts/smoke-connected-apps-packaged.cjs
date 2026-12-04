"use strict";
const { containsWorkspacePlaintext, readSmokeWorkspace } = require("./smoke-workspace-storage.cjs");
const { _electron } = require("playwright-core"),
  fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const root = path.resolve(__dirname, ".."),
  exe = path.resolve(
    process.argv[2] ||
      path.join(root, "release/win-unpacked/Agoragentic Desktop.exe"),
  ),
  profile = fs.mkdtempSync(path.join(root, ".smoke-managed-packaged-"));
(async () => {
  const app = await _electron.launch({
    executablePath: exe,
    args: [],
    env: {
      ...process.env,
      AGORAGENTIC_DESKTOP_DATA: profile,
      ELECTRON_RUN_AS_NODE: undefined,
      COMPOSIO_API_KEY: undefined,
    },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole("button",{name:"Set up a local model",exact:true}).click();
    await page
      .getByRole("heading", { name: "Set up Agoragentic" })
      .waitFor();
    await page
      .getByRole("button", { name: "Open workspace without setup" })
      .click();
    await page.getByRole("button", { name: "Connectors", exact: true }).click();
    await app.evaluate(({ app, ipcMain, safeStorage }) => {
      const path = process.getBuiltinModule("node:path"),
        mod = process
          .getBuiltinModule("node:module")
          .createRequire(path.join(app.getAppPath(), "src/main.cjs"));
      const io = mod("./store.cjs").openStore(app.getPath("userData"));
      const test = {
        routes: [],
        opened: null,
        callback: null,
        approved: false,
      };
      globalThis.managedQA = test;
      const client = mod("./managed-accounts.cjs").createManagedAccounts({
        ...io,
        env: {},
        encrypt: (s) => safeStorage.encryptString(s).toString("base64"),
        decrypt: (s) => safeStorage.decryptString(Buffer.from(s, "base64")),
        openExternal: async (url) => {
          test.opened = url;
        },
        fetchImpl: async (url, opts) => {
          if (
            new URL(url).origin !== "https://backend.composio.dev" ||
            opts.headers["x-api-key"] !== "fixture-private-project-key"
          )
            throw Error("Incorrect synthetic broker request.");
          const p = new URL(url).pathname,
            b = opts.body ? JSON.parse(opts.body) : {},
            method = opts.method;
          test.routes.push(method + " " + p);
          let d;
          if (p.endsWith("/auth_configs") && method === "GET")
            d = { items: [] };
          else if (p.endsWith("/auth_configs") && method === "POST")
            d = {
              toolkit: { slug: "slack" },
              auth_config: {
                id: "ac_packaged",
                auth_scheme: "OAUTH2",
                is_composio_managed: true,
              },
            };
          else if (p.endsWith("/link")) {
            if (b.auth_config_id !== "ac_packaged")
              throw Error("Mismatched config.");
            test.user = b.user_id;
            test.callback = b.callback_url;
            d = {
              connected_account_id: "ca_packaged",
              redirect_url: "https://connect.composio.dev/link/fixture",
              expires_at: new Date(Date.now() + 300000).toISOString(),
            };
          } else if (p.endsWith("/connected_accounts/ca_packaged"))
            d = {
              user_id: test.user,
              id: "ca_packaged",
              auth_config: { id: "ac_packaged" },
              toolkit: { slug: "slack" },
              status: test.approved ? "ACTIVE" : "INITIATED",
            };
          else if (p.endsWith("/tools/execute/proxy")) {
            if (
              b.connected_account_id !== "ca_packaged" ||
              b.method !== "GET" ||
              b.endpoint !== "https://slack.com/api/conversations.list?limit=8&exclude_archived=true"
            )
              throw Error("Wrong typed read.");
            d = {
              status: 200,
              data: { ok: true, channels: [{ id: "C0193", name: "release-room", is_member: true }] },
            };
          } else if (p.endsWith("/revoke")) d = { success: true };
          else throw Error("Unexpected fixture route.");
          return Response.json(d);
        },
      });
      ipcMain.removeHandler("desk:managed");
      ipcMain.handle("desk:managed", async (_e, a, p) => {
        try {
          return { ok: true, value: await client.rpc(a, p) };
        } catch (e) {
          return { ok: false, error: e.message };
        }
      });
      app.once("before-quit", () => client.close());
    });
    const panel = page.locator(".connected-apps");
    const card = panel
      .locator(".managed-provider-card")
      .filter({
        has: page.getByRole("heading", { name: "Slack", exact: true }),
      });
    await page.screenshot({ path: path.join(profile, "quick-setup.png") });
    await card.getByRole("button", { name: "Connect", exact: true }).click();
    await panel
      .getByPlaceholder("Composio project API key")
      .fill("fixture-private-project-key");
    await panel.getByRole("button", { name: "Save key", exact: true }).click();
    await card.getByRole("button", { name: "Cancel", exact: true }).waitFor();
    await page.screenshot({ path: path.join(profile, "pending.png") });
    const callback = await app.evaluate(() => ({
      callback: globalThis.managedQA.callback,
      opened: globalThis.managedQA.opened,
    }));
    assert.match(callback.opened, /^https:\/\/connect.composio.dev\//);
    assert.equal(
      (await fetch(new URL("/wrong", callback.callback))).status,
      404,
    );
    await app.evaluate(() => {
      globalThis.managedQA.approved = true;
    });
    assert.equal((await fetch(callback.callback)).status, 200);
    await card.getByRole("button", { name: "Manage Slack" }).click();
    await card
      .getByRole("button", { name: "Refresh data", exact: true })
      .click();
    await panel
      .getByText("Slack refreshed. Open collected records to view the result.")
      .waitFor();
    await page.screenshot({ path: path.join(profile, "connected.png") });
    if (!((await card.getByRole("button", { name: "Manage Slack" }).getAttribute("aria-expanded")) === "true")) await card.getByRole("button", { name: "Manage Slack" }).click();
    await card.getByRole("button", { name: "Disconnect", exact: true }).click();
    await card.getByRole("button", { name: "Connect", exact: true }).waitFor();
    assert.equal(containsWorkspacePlaintext(profile, "fixture-private-project-key"), false);
    const state = readSmokeWorkspace(profile);
    assert.equal(
      state.connections.records[0].data.channels[0].name,
      "release-room",
    );
    assert.equal(state.composio.connections.length, 0);
    const routes = await app.evaluate(() => globalThis.managedQA.routes);
    assert.ok(routes.some((p) => p.endsWith("/revoke")));
    console.log(
      JSON.stringify(
        { ok: true, profile, routes, encryptedAtRest: true },
        null,
        2,
      ),
    );
  } finally {
    await app.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
