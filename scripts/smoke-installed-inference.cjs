"use strict";
const { _electron } = require("playwright-core");
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http");
const root = path.resolve(__dirname, ".."),
  artifact = fs.mkdtempSync(path.join(root, ".installed-inference-smoke-")),
  profile = path.join(artifact, "profile");
fs.mkdirSync(profile);
const requestedExe = process.argv
  .slice(2)
  .find((a) => a.toLowerCase().endsWith(".exe"));
const sourceMode = !requestedExe,
  exe = requestedExe || require("electron");
const hits = [];
let server1, server2;
function server() {
  return http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits.push({
        port: req.socket.localPort,
        auth: req.headers.authorization,
        body: JSON.parse(body),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: "synthetic loopback reply" } }],
        }),
      );
    });
  });
}
function seed() {
  const stamp = new Date().toISOString();
  fs.writeFileSync(
    path.join(profile, "workspace.json"),
    JSON.stringify({
      version: 1,
      setupComplete: true,
      settings: { provider: "starter", endpoint: "", model: "starter" },
      managedUserId: "inference-smoke",
      accounts: {
        github: {
          cliLinked: false,
          token: null,
          expiresAt: null,
          account: null,
        },
      },
      providerKeys: {},
      connections: { sources: [], records: [], activity: [] },
      composio: { connections: [], pending: [] },
      autopilot: {
        enabled: false,
        everEnabled: false,
        running: false,
        paused: true,
        steps: [],
        receipts: [],
        events: [],
      },
      conversations: [
        { id: "chat", title: "Inference smoke", messages: [], updated: stamp },
      ],
      workspace: { agents: [] },
      roomLibrary: { rooms: [], pages: [], folders: [], activity: [] },
      modelLibrary: { directory: profile, models: [], selected: null },
    }),
  );
}
async function listen(s) {
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  return s.address().port;
}
async function launch() {
  return _electron.launch({
    executablePath: exe,
    args: sourceMode ? [root] : [],
    env: {
      ...process.env,
      AGORAGENTIC_DESKTOP_DATA: profile,
      ELECTRON_RUN_AS_NODE: undefined,
    },
    timeout: 45000,
  });
}
async function openModels(page) {
  page.setDefaultTimeout(20000);
  if (!(await page.getByRole("heading", { name: "Conversations" }).count())) {
    if (
      await page
        .getByRole("button", { name: "Set up a local model", exact: true })
        .count()
    )
      await page
        .getByRole("button", { name: "Set up a local model", exact: true })
        .click();
    if (
      await page
        .getByRole("button", { name: "Quick setup", exact: true })
        .count()
    )
      await page
        .getByRole("button", { name: "Quick setup", exact: true })
        .click();
    else if (
      await page
        .getByRole("button", {
          name: "Use included offline starter",
          exact: true,
        })
        .count()
    )
      await page
        .getByRole("button", {
          name: "Use included offline starter",
          exact: true,
        })
        .click();
  }
  await page.locator('[data-page="settings"]').click(); await page.locator('.settings-nav-link[data-section="models"]').click();
  await page.getByRole("heading", { name: "Models", exact: true }).waitFor();
}
async function saveApi(page, endpoint, model, key) {
  await page
    .getByRole("button", { name: "Save inference provider", exact: true })
    .waitFor({ state: "visible" });
  await page.getByLabel("Chat provider").selectOption("api");
  await page.getByLabel("Chat model").fill(model);
  await page.getByLabel("Completion endpoint").fill(endpoint);
  await page.getByLabel("Endpoint API key").fill(key);
  await page
    .getByRole("button", { name: "Save inference provider", exact: true })
    .click();
  await page.getByRole("heading", { name: "Models", exact: true }).waitFor();
  await page.waitForFunction(async expected => {
    const state=await window.workspace.desktopInference("snapshot");
    return state.provider==="api" && state.model===expected;
  },model,{timeout:15000});
  const snapshot = await page.evaluate(() =>
    window.workspace.desktopInference("snapshot"),
  );
  assert.equal(snapshot.provider, "api");
  assert.equal(snapshot.model, model);
}
async function send(page, id = "chat") {
  const settings = await page.evaluate(() => window.workspace.settings("get"));
  assert.equal(settings.provider, "desktop-inference");
  const before = hits.length;
  await page.evaluate((id) => {
    void window.workspace.chat("send", {
      id,
      text: "ordinary synthetic inference message",
    });
  }, id);
  const stop = Date.now() + 15000;
  while (Date.now() < stop) {
    if (hits.length > before)
      return page.evaluate((id) => window.workspace.chat("get", { id }), id);
    await page.waitForTimeout(100);
  }
  throw Error("chat send timed out; loopback requests=" + hits.length);
}
(async () => {
  seed();
  server1 = server();
  server2 = server();
  const p1 = await listen(server1),
    p2 = await listen(server2),
    url1 = `http://127.0.0.1:${p1}/v1/chat/completions`,
    url2 = `http://127.0.0.1:${p2}/v1/chat/completions`;
  let desktop = await launch();
  try {
    const page = await desktop.firstWindow();
    await openModels(page);
    await saveApi(page, url1, "smoke-model-1", "key-one");
    const first = await send(page);
    assert.equal(first.messages.at(-1).content, "synthetic loopback reply");
    assert.equal(hits.at(-1).auth, "Bearer key-one");
    assert.equal(hits.at(-1).body.model, "smoke-model-1");
    const raw = fs.readFileSync(path.join(profile, "workspace.json"), "utf8");
    assert.doesNotMatch(raw, /key-one/);
    assert.doesNotMatch(raw, /key-two/);
    await desktop.close();
    desktop = await launch();
    const page2 = await desktop.firstWindow();
    await openModels(page2);
    await saveApi(page2, url2, "smoke-model-2", "key-two");
    const fresh = await page2.evaluate(() => window.workspace.chat("new"));
    const second = await send(page2, fresh.id);
    assert.equal(second.messages.at(-1).content, "synthetic loopback reply");
    assert.equal(hits.at(-1).port, p2);
    assert.equal(hits.at(-1).auth, "Bearer key-two");
    assert.equal(hits.at(-1).body.model, "smoke-model-2");
    assert.equal(
      hits.filter((h) => h.port === p1).at(-1).auth,
      "Bearer key-one",
    );
    const persisted = fs.readFileSync(
      path.join(profile, "workspace.json"),
      "utf8",
    );
    assert.doesNotMatch(persisted, /key-one|key-two/);
    const receipt = {
      ok: true,
      exe,
      artifact,
      firstEndpoint: p1,
      secondEndpoint: p2,
      requests: hits.length,
      assistantTextVerified: true,
      models: [hits[0].body.model, hits[1].body.model],
      encryptedAtRest: true,
      keyContainment: true,
    };
    fs.writeFileSync(
      path.join(artifact, "inference.json"),
      JSON.stringify(receipt, null, 2),
    );
    console.log(
      JSON.stringify({
        ...receipt,
        receipt: path.join(artifact, "inference.json"),
      }),
    );
  } finally {
    await desktop?.close().catch(() => {});
    server1.close();
    server2.close();
  }
})().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
