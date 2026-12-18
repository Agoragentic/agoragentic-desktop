"use strict";
// Run against a packaged app and a trusted Marketplace checkout. The listener,
// grant reader, executor, replay protection and journal all come from Marketplace.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { _electron } = require("playwright-core");

const [executablePath, marketplace, evidenceRoot = os.tmpdir()] = process.argv.slice(2);
assert.ok(executablePath && path.isAbsolute(executablePath) && fs.statSync(executablePath).isFile(), "Supply an absolute packaged executable path");
assert.ok(marketplace && path.isAbsolute(marketplace), "Supply an absolute Marketplace checkout path");
const { createListener, PORT } = require(path.join(marketplace, "server/routes/agent-os-ptc-v2"));
const { createService } = require(path.join(marketplace, "server/modules/ptc-v2/service"));
const { grantReader } = require(path.join(marketplace, "server/modules/ptc-v2/grants"));
const { openJournal } = require(path.join(marketplace, "server/modules/ptc-v2/journal"));

const output = fs.mkdtempSync(path.join(evidenceRoot, "ptc-gui-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ptc-fixture-"));
const profile = path.join(scratch, "profile");
const grants = path.join(scratch, "grants.json");
const database = path.join(scratch, "runs.sqlite");
const token = crypto.randomBytes(32).toString("base64url");
const actor = "synthetic-ptc-gui";
const calls = [];
const started = performance.now();
let desktop, server, journal, repeatNext = false, prior, version, archive;

function grant(tools) {
  const principals = tools ? [{
    id: actor, token_sha256: crypto.createHash("sha256").update(token).digest("hex"),
    expires_at: new Date(Date.now() + 300000).toISOString(), tools,
  }] : [];
  fs.writeFileSync(grants, JSON.stringify({ principals }), { mode: 0o600 });
}

async function listen() {
  journal = openJournal(database);
  const handle = createService({ journal, resolve: grantReader(grants) });
  server = createListener(async request => {
    // Simulate duplicate delivery at the listener. Reserve the exact same
    // request under the search-only grant, then return the real replay response.
    if (repeatNext && request.method === "POST") {
      repeatNext = false;
      prior = await handle(request);
    }
    const reply = await handle(request);
    calls.push({ method: request.method, path: request.pathname, status: reply.status });
    console.log(request.method, request.pathname.split("/").slice(0, 2).join("/"), reply.status);
    return reply;
  });
  server.listen(PORT, "127.0.0.1");
  await once(server, "listening");
}

async function stop() {
  if (server?.listening) {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  journal?.close();
  journal = null;
}

async function launch(width) {
  const env = {
    AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1", AGORAGENTIC_PTC_V2_TOKEN: token,
    TEMP: scratch, TMP: scratch, TMPDIR: scratch, HOME: scratch, USERPROFILE: scratch, CI: "1",
    // Electron also resolves Windows known folders relative to USERPROFILE.
    APPDATA: path.join(scratch, "AppData", "Roaming"), LOCALAPPDATA: path.join(scratch, "AppData", "Local"),
  };
  for (const key of ["SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "OS", "SystemDrive", "ProgramFiles",
    "ProgramFiles(x86)", "CommonProgramFiles", "ProgramData", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
    "LANG", "DISPLAY", "XAUTHORITY"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  for (const dir of [env.APPDATA, env.LOCALAPPDATA]) fs.mkdirSync(dir, { recursive: true });
  env.PATH = process.platform === "win32"
    ? [env.SystemRoot, path.join(env.SystemRoot, "System32"), path.dirname(process.execPath)].join(path.delimiter)
    : "/usr/bin:/bin:/usr/sbin:/sbin";
  const args = ["--user-data-dir=" + profile, "--lang=en-US", "--disable-background-networking", "--disable-component-update", "--disable-sync",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"];
  console.log("Launching packaged Desktop at width", width);
  desktop = await _electron.launch({ executablePath, args, env, timeout: 180000 });
  const page = await desktop.firstWindow({ timeout: 90000 });
  const identity = await desktop.evaluate(({ app }) => ({
    packaged: app.isPackaged, version: app.getVersion(), data: app.getPath("userData"),
    archive: app.getAppPath(), executable: process.execPath,
  }));
  assert.equal(identity.packaged, true);
  assert.equal(fs.realpathSync(identity.data), fs.realpathSync(profile));
  assert.equal(fs.realpathSync(identity.executable), fs.realpathSync(executablePath));
  assert.equal(path.basename(identity.archive), "app.asar");
  version = identity.version;
  archive = identity.archive;
  console.log("Verified packaged profile", version, Math.round(performance.now() - started) + "ms");
  page.setDefaultTimeout(30000);
  await desktop.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 800), width);
  const settings = await page.evaluate(() => window.workspace.settings("get"));
  if (!settings.setupComplete) {
    await page.getByRole("button", { name: "Set up a local model", exact: true }).click();
    await page.getByRole("button", { name: "Open workspace without setup" }).click();
  }
  await page.locator("#workspace-tools > summary").click();
  await page.locator('button[data-page="assistant"]').click();
  const card = page.locator("article").filter({ hasText: "External supply search · PTC V2" });
  const query = card.getByLabel("External supply search");
  const refresh = card.getByRole("button", { name: "Refresh receipt" });
  const status = card.getByRole("status");
  const details = card.locator("details").filter({ hasText: "Result and audit details" });
  const data = card.locator("pre");
  const button = name => card.getByRole("button", { name, exact: true });
  await query.waitFor();
  console.log("Opened Assistant tools");
  const ready = () => card.locator("input:enabled").first().waitFor();
  async function read() {
    await ready();
    assert.ok(await details.isVisible(), "Missing result or receipt details: " + await status.textContent());
    if (!await data.isVisible()) await details.locator("summary").click();
    const text = await data.textContent();
    const visible = await card.textContent();
    assert.ok(!visible.includes(actor) && !visible.includes(token), "private data in the panel");
    const result = JSON.parse(text);
    if (result.receipt) {
      assert.equal(result.receipt.custody, "frozen");
      assert.equal(result.receipt.spent_usdc, 0);
      assert.equal(result.receipt.payments_enabled, false);
      assert.equal(result.receipt.actor, undefined);
    }
    return result;
  }
  async function search(value, enter = false) {
    await query.fill(value);
    if (enter) await query.press("Enter");
    else await button("Search").click();
    await ready();
  }
  async function recover(id, byId = false) {
    const before = calls.length;
    if (byId) {
      await card.getByText("Find a receipt by run ID", { exact: true }).click();
      await card.getByLabel("Previous run ID").fill(id);
      await button("Look up receipt").click();
    } else {
      await refresh.click();
    }
    const { receipt } = await read();
    assert.equal(receipt.run_id, id);
    assert.deepEqual(calls.slice(before), [{ method: "GET", path: "/runs/" + id, status: 200 }]);
    return receipt;
  }
  async function noReceipt(message) {
    await ready();
    assert.match(await status.textContent(), message);
    assert.equal(await refresh.isVisible(), false);
    assert.equal(await details.isVisible(), false);
    assert.equal(await data.textContent(), "");
  }
  const capture = name => card.screenshot({ path: path.join(output, name + ".png") });
  return { read, search, recover, noReceipt, capture, status, refresh };
}

async function check() {
  fs.mkdirSync(profile);
  // Disable automatic updates before the first window even on a slow cold start.
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
    version: 1, conversations: [], settings: { provider: "starter", model: "" },
    updates: { auto: false }, usageReporting: { enabled: false },
    autopilot: { enabled: false, everEnabled: true, paused: true },
  }));
  grant(["list_external_supply_sources", "search_external_marketplaces", "inspect_external_supply_candidate"]);
  await listen();
  let panel = await launch(1280);
  await panel.search("mcp", true);
  const success = await panel.read();
  assert.ok(success.result.id && success.result.summary);
  assert.equal(success.receipt.status, "completed");
  assert.equal(success.receipt.calls.filter(event => event.decision === "allow").length, 2);
  assert.deepEqual(await panel.recover(success.receipt.run_id), success.receipt);
  await panel.search("");
  assert.ok((await panel.read()).result.sources.length);
  await panel.search("absent_fixture_journal_xyz");
  const empty = await panel.read();
  assert.equal(empty.receipt.reason, "missing_reference");
  assert.match(await panel.status.textContent(), /No matching candidate/);
  assert.deepEqual(await panel.recover(empty.receipt.run_id), empty.receipt);

  grant(["search_external_marketplaces"]);
  await panel.search("mcp");
  const denied = await panel.read();
  assert.equal(calls.at(-1).status, 403);
  assert.equal(denied.receipt.status, "denied");
  assert.equal(denied.receipt.reason, "tool_denied");
  assert.equal(denied.result, null);
  assert.equal(denied.receipt.calls.some(event => event.phase === "call"), false);
  assert.notEqual(denied.receipt.run_id, success.receipt.run_id);
  assert.match(await panel.status.textContent(), /denied/i);
  await panel.capture("denied");
  assert.deepEqual(await panel.recover(denied.receipt.run_id), denied.receipt);

  repeatNext = true;
  await panel.search("mcp");
  const replay = await panel.read();
  assert.equal(calls.at(-1).status, 409);
  assert.equal(prior.status, 403);
  assert.equal(replay.run_id, prior.body.receipt.run_id);
  assert.notEqual(replay.run_id, denied.receipt.run_id);
  assert.equal(replay.receipt, null);
  assert.match(await panel.status.textContent(), /duplicate/i);
  await panel.capture("duplicate");
  const original = await panel.recover(replay.run_id);
  assert.equal(original.status, "denied");
  assert.equal(original.calls.some(event => event.phase === "call"), false);

  await desktop.close();
  desktop = null;
  await stop();
  await listen();
  panel = await launch(900);
  assert.equal(await panel.refresh.isVisible(), false);
  assert.deepEqual(await panel.recover(replay.run_id, true), original);
  await panel.capture("reopened");
  assert.deepEqual(await panel.recover(replay.run_id), original);
  grant(null);
  await panel.search("mcp");
  await panel.noReceipt(/HTTP 401/);
  await stop();
  await panel.search("mcp");
  await panel.noReceipt(/unavailable/);
  await panel.capture("offline");
  await desktop.close();
  desktop = null;
  return { platform: process.platform, version, packaged: true, elapsedMs: Math.round(performance.now() - started),
    asarSha256: crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex"),
    cases: ["success", "sources", "no match", "denial", "duplicate delivery", "app and journal restart", "revoked", "offline"],
    calls, custody: original.custody, spent_usdc: original.spent_usdc, payments_enabled: original.payments_enabled };
}

console.log("Packaged PTC evidence:", output);
check().then(report => {
  fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(report, null, 2));
  console.log("Packaged PTC checks passed", report.platform, report.version, report.elapsedMs + "ms");
}).catch(error => {
  console.error(String(error.stack || error.message).replaceAll(token, "[redacted]"));
  process.exitCode = 1;
}).finally(async () => {
  try { await desktop?.close(); }
  finally {
    await stop();
    assert.equal(path.dirname(fs.realpathSync(scratch)), fs.realpathSync(os.tmpdir()));
    assert.ok(path.basename(scratch).startsWith("ptc-fixture-"));
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
});
