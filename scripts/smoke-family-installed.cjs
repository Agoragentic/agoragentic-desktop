"use strict";

// Exercise the shipping main/preload and recovery code with a synthetic
// loopback owner. No workers, credentials, real mandates or wallet actions.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { _electron } = require("playwright-core");
const { version } = require("../package.json");

const out = process.env.AG_FAMILY_SMOKE_DIR;
if (!out || !path.isAbsolute(out) || fs.existsSync(out)) throw Error("Use a fresh absolute AG_FAMILY_SMOKE_DIR.");
fs.mkdirSync(out, { mode: 0o700 });
const root = path.resolve(__dirname, "..");
const installed = !!process.argv[2];
const executablePath = installed ? path.resolve(process.argv[2]) : require("electron");
if (installed) {
  assert.equal(process.platform, "win32");
  assert.ok(fs.statSync(path.join(path.dirname(executablePath), "installed.flag")).isFile());
}
const token = randomBytes(32).toString("hex");
const hash = value => "sha256:" + createHash("sha256").update(JSON.stringify(value)).digest("hex");
const rootId = randomUUID(), child = randomUUID(), ownerId = "synthetic-owner";
const mandate = { approved: true, requestId: "desktop-" + randomUUID(), model: "extract",
  goal: "Review synthetic text", sources: { sample: "synthetic" }, tools: ["read", "finish"] };
const digest = hash(mandate), requestRef = hash(mandate.requestId);
let submissions = 0, revokes = 0, previews = 0, showReceipt = false, showChild = false, fixtureError;
function detail() {
  return { rootId, ownerId, mandateHash: digest, requestRef,
    receipts: showReceipt ? [{ seq: 1, actor: "owner", action: "deploy", rootId, target: rootId,
      ownerId, authority_source: digest, reconciliation_result: "accepted" }] : [],
    agents: (showChild ? [rootId, child] : [rootId]).map(id => ({ id, parent: id === rootId ? null : rootId,
      state: revokes ? "revoked" : "idle", remaining: revokes ? 0 : 1, workerId: null,
      deploymentState: revokes ? "stopped" : "active" })) };
}
const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.authorization !== "Bearer " + token) throw Error("Wrong synthetic owner.");
    let body = "";
    for await (const chunk of req) {
      if (body.length + chunk.length > 8192) throw Error("Unexpected request size.");
      body += chunk;
    }
    const route = req.method + " " + req.url;
    const send = value => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (route === "GET /v1/families") {
      const families = submissions ? [{ rootId, state: revokes ? "revoked" : "idle" }] : [];
      return send({ families, supervisor: { accepting: true, families: families.length, unavailable: 0 } });
    }
    if (route === "POST /v1/families/preview") {
      assert.deepEqual(JSON.parse(body), { mandate });
      previews++;
      return send({ digest });
    }
    if (route === "POST /v1/families") {
      assert.equal(++submissions, 1);
      assert.equal(previews, 1);
      assert.deepEqual(JSON.parse(body), { mandate, digest });
      return res.destroy(); // Admission succeeded but the reply is lost.
    }
    if (submissions && route === "GET /v1/families/" + rootId) return send(detail());
    if (submissions && route === "POST /v1/families/" + rootId + "/actions") {
      assert.equal(++revokes, 1);
      assert.deepEqual(JSON.parse(body), { action: "revoke", target: rootId });
      return res.destroy(); // The stop is recorded, but its acknowledgement is lost too.
    }
    throw Error("Unexpected owner request.");
  } catch (error) {
    fixtureError ||= error;
    res.destroy();
  }
});

function fresh(name) {
  const directory = path.join(out, name);
  fs.mkdirSync(directory, { mode: 0o700 });
  fs.writeFileSync(path.join(directory, "workspace.json"), JSON.stringify({ version: 1,
    setupComplete: true, settings: { provider: "starter" }, conversations: [],
    autopilot: { enabled: false, paused: true, everEnabled: true }, usageReporting: { enabled: false } }));
  return directory;
}
const profile = fresh("profile");
let desktop;
async function launch(directory, expected) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGORAGENTIC_DESKTOP_DATA: directory,
    AGORAGENTIC_DESKTOP_TEST: "1", AGORAGENTIC_FAMILY_TOKEN: token, AGORAGENTIC_FAMILY_RUNTIME: undefined };
  if (installed) delete env.NODE_PATH;
  desktop = await _electron.launch({ executablePath, args: installed ? [] : [root], env, timeout: 45000 });
  const page = await desktop.firstWindow({ timeout: 45000 });
  await page.waitForFunction(() => Boolean(window.workspace?.agentFamilies));
  const proof = await desktop.evaluate(({ app }) => ({
    packaged: app.isPackaged, exe: process.execPath, version: app.getVersion(),
    user: app.getPath("userData"), session: app.getPath("sessionData"),
    tokenRemoved: !process.env.AGORAGENTIC_FAMILY_TOKEN,
  }));
  assert.equal(proof.packaged, installed);
  assert.equal(proof.version, version);
  assert.equal(proof.tokenRemoved, true);
  const real = file => fs.realpathSync.native(file);
  assert.equal(real(proof.exe), real(executablePath));
  assert.equal(real(proof.user), real(expected));
  assert.equal(real(proof.session), real(expected));
  if (installed) assert.equal(await page.evaluate(async () => (await window.workspace.settings("get")).canRunInTray), true);
  return page;
}
async function close() { await desktop.close(); desktop = null; }
function rpc(page, action, payload = {}) {
  return page.evaluate(([name, data]) => window.workspace.agentFamilies(name, data), [action, payload]);
}
async function submit(page) {
  // Supply only the synthetic native decision. Require the full preview,
  // default-to-cancel behavior and exact test mandate before answering.
  await desktop.evaluate(({ dialog }, expected) => {
    const original = dialog.showMessageBox;
    dialog.showMessageBox = async (_window, options) => {
      dialog.showMessageBox = original;
      if (options?.title !== "Confirm governed family deployment" || options.defaultId !== 1 ||
          options.cancelId !== 1 || options.buttons[0] !== "Deploy family" ||
          options.detail !== JSON.stringify(expected, null, 2)) throw Error("Unexpected native confirmation.");
      return { response: 0 };
    };
  }, { mandate, digest });
  return rpc(page, "deploy", { mandate });
}

async function exercise() {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 47831, exclusive: true }, resolve);
  });
  const first = await launch(profile, profile);
  await first.waitForFunction(async () => {
    const status = await window.workspace.settings("backupStatus");
    if (status.lastError) throw Error(status.lastError);
    return !!status.lastBackup;
  }, undefined, { polling: 200, timeout: 45000 });
  const backups = path.join(profile, "backups");
  const snapshot = path.join(backups, fs.readdirSync(backups).find(name => name.endsWith(".sqlite")));
  await assert.rejects(submit(first), /Unconfirmed family deployment/);
  const pending = (await rpc(first, "supervisorStatus")).pendingDeployment;
  assert.equal(pending.requestRef, requestRef);
  assert.equal(pending.mode, "external");
  assert.equal(submissions, 1);
  const stop = { action: "revoke", rootId, target: rootId,
    familyIntent: { identity: ["sqlite", null, null, null, ownerId], rootId, target: rootId, knownIds: [rootId, child] } };
  await assert.rejects(rpc(first, "control", stop), /unresolved/);
  assert.equal(revokes, 1);
  await close();

  const marker = directory => path.join(directory, "agent-families", "deployment-pending.json");
  const original = fs.readFileSync(marker(profile));
  const stopFile = directory => path.join(directory, "family-revoke-pending.json");
  const originalStops = fs.readFileSync(stopFile(profile));
  const database = path.join(profile, "workspace.sqlite");
  fs.writeFileSync(database, "synthetic damage");
  // The damaged profile stays closed. Run the actual recovery helper from
  // the application in a separate, disposable process, without a file picker.
  const driver = fresh("driver");
  await launch(driver, driver);
  const recovered = await desktop.evaluate(({ app }, { profile, snapshot }) => {
    const path = process.getBuiltinModule("path");
    const fromApp = process.getBuiltinModule("module").createRequire(path.join(app.getAppPath(), "package.json"));
    const recovery = fromApp("./src/workspace-recovery.cjs");
    return recovery.recoverHistory(profile, snapshot).directory;
  }, { profile, snapshot });
  await close();
  assert.equal(path.dirname(recovered), profile);
  assert.deepEqual(fs.readFileSync(marker(recovered)), original);
  assert.deepEqual(fs.readFileSync(stopFile(recovered)), originalStops);
  const page = await launch(profile, recovered);
  assert.deepEqual((await rpc(page, "supervisorStatus")).pendingDeployment, pending);
  const warning = await page.evaluate(async () => {
    const { mountAgentFamilies } = await import("./agent-families.js");
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = await mountAgentFamilies(host, window.workspace);
    try {
      return { text: host.textContent,
        blocked: host.querySelector(".agent-families-hero button")?.disabled,
        listed: !!host.querySelector(".agent-family-row") };
    } finally { dispose(); host.remove(); }
  });
  assert.ok(warning.text?.includes("Deployment unconfirmed") && warning.text.includes(requestRef));
  assert.ok(warning.blocked && warning.listed);
  assert.ok(warning.text.includes("Revoke outcome unresolved"));
  const pendingStops = await rpc(page, "familyRevokeState");
  assert.deepEqual(pendingStops.rows.map(row => row.knownIds), [[rootId, child]]);
  const resume = { action: "resume", rootId, target: rootId };
  await assert.rejects(rpc(page, "control", resume), /unresolved/);
  await assert.rejects(submit(page), /Resolve the previous family deployment/);
  assert.equal(submissions, 1);
  const input = { attempt: pending.attempt, requestRef, rootId, ownerId };
  await assert.rejects(rpc(page, "reconcileDeployment", input), /evidence changed/);
  assert.equal((await rpc(page, "supervisorStatus")).pendingDeployment.attempt, pending.attempt);
  showReceipt = true;
  assert.equal((await rpc(page, "reconcileDeployment", input)).cleared, true);
  // Resolving deployment or seeing only the root stopped cannot clear the branch.
  await rpc(page, "snapshot", { rootId });
  await assert.rejects(rpc(page, "control", resume), /unresolved/);
  showChild = true;
  const stopped = await rpc(page, "snapshot", { rootId });
  assert.deepEqual(stopped.agents, detail().agents);
  assert.deepEqual((await rpc(page, "familyRevokeState")).rows, []);
  await close();
  if (fixtureError) throw fixtureError;
  assert.equal(submissions, 1);
  assert.equal(revokes, 1);
  assert.equal(fs.existsSync(marker(recovered)), false);
  assert.deepEqual(fs.readFileSync(marker(profile)), original);
  assert.deepEqual(fs.readFileSync(stopFile(profile)), originalStops);
  assert.deepEqual(JSON.parse(fs.readFileSync(stopFile(recovered))).rows, []);
  assert.equal(fs.readFileSync(database, "utf8"), "synthetic damage");
  const receipt = { schema: "agoragentic.family-recovery-smoke.v1", version,
    revision: process.env.GITHUB_SHA || null, platform: process.platform, installed,
    owner: "synthetic-loopback", nativeDecision: "synthetic", recovery: "application-helper",
    submissions, revokes, warningRestored: true, duplicateRefused: true, missingReceiptBlocked: true,
    receiptMatched: true, originalPreserved: true, workersStarted: 0,
    revokeWarningRestored: true, resumeBlocked: true, missingDescendantBlocked: true, branchReconciled: true };
  fs.writeFileSync(path.join(out, "receipt.json"), JSON.stringify(receipt, null, 2), { flag: "wx" });
  console.log(JSON.stringify(receipt));
}
exercise().catch(error => {
  console.error(fixtureError || error);
  process.exitCode = 1;
}).finally(async () => {
  try { if (desktop) await close(); }
  finally { server.close(); server.closeAllConnections(); }
});
