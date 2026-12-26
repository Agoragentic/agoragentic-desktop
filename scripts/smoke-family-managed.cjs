"use strict";

// Opt-in Windows acceptance against a trusted installed build and a separately
// provisioned Triptych OS runtime. All profiles and inputs here are disposable.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { _electron } = require("playwright-core");
const { version } = require("../package.json");

const hash = value => "sha256:" + createHash("sha256").update(JSON.stringify(value)).digest("hex");
const real = file => fs.realpathSync.native(file);
const scenario = {
  approved: true, model: "extract", goal: "Reconcile inventory", tools: ["read", "finish", "spawn", "manage"],
  sources: { source1: "45", source2: "-6", source3: "2", source4: "3" },
  dailyUnits: 40, maxDepth: 2, maxChildren: 4, ttlSeconds: 86400, reviewSpawns: false,
  requiredTerms: [], maxDailyCostMicros: 0, turnCostMicros: 0, objective: "sum",
};

function fixture(executablePath, out, binding) {
  assert.equal(process.platform, "win32");
  assert.ok(path.isAbsolute(executablePath) && path.isAbsolute(out));
  assert.ok(fs.statSync(path.join(path.dirname(executablePath), "installed.flag")).isFile());
  assert.ok(fs.statSync(executablePath).isFile());
  assert.equal(real(path.dirname(out)).toLowerCase(), path.dirname(out).toLowerCase());
  fs.mkdirSync(out, { mode: 0o700 });
  // Windows resolves known folders relative to USERPROFILE before Desktop
  // selects its own workspace. Electron needs both directories to exist.
  const roaming = path.join(out, "AppData", "Roaming");
  const local = path.join(out, "AppData", "Local");
  for (const dir of [roaming, local]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  function fresh(name) {
    assert.match(name, /^[a-z]+$/);
    const dir = path.join(out, name);
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.writeFileSync(path.join(dir, "workspace.json"), JSON.stringify({ version: 1,
      setupComplete: true, settings: { provider: "starter" }, conversations: [],
      autopilot: { enabled: false, paused: true, everEnabled: true },
      usageReporting: { enabled: false }, updates: { auto: false } }), { flag: "wx" });
    return dir;
  }
  const profile = fresh("p");
  let desktop, page;
  async function launch(directory = profile, expected = directory) {
    assert.ok(!desktop && path.dirname(real(directory)).toLowerCase() === real(out).toLowerCase());
    const env = { ...binding, CI: "1", AGORAGENTIC_DESKTOP_TEST: "1", AGORAGENTIC_DESKTOP_DATA: directory,
      TEMP: out, TMP: out, TMPDIR: out, HOME: out, USERPROFILE: out, APPDATA: roaming, LOCALAPPDATA: local,
      PATH: path.join(process.env.SystemRoot, "System32") + ";" + process.env.SystemRoot };
    for (const key of ["SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"])
      if (process.env[key]) env[key] = process.env[key];
    const at = Date.now();
    desktop = await _electron.launch({ executablePath, cwd: out, env, timeout: 30000,
      args: ["--user-data-dir=" + directory, "--disable-background-networking", "--disable-component-update",
        "--disable-sync", "--no-first-run", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
    page = await desktop.firstWindow({ timeout: 10000 });
    page.setDefaultTimeout(10000);
    await page.waitForFunction(() => Boolean(window.workspace?.agentFamilies));
    const proof = await desktop.evaluate(({ app }) => [app.isPackaged, app.getVersion(), process.execPath,
      app.getPath("userData"), app.getPath("sessionData"),
      !process.env.AGORAGENTIC_FAMILY_TOKEN && !process.env.AGORAGENTIC_FAMILY_RUNTIME]);
    assert.deepEqual([proof[0], proof[1], ...proof.slice(2, 5).map(real), proof[5]],
      [true, version, real(executablePath), real(expected), real(expected), true]);
    assert.equal(await page.evaluate(async () => {
      const settings = await window.workspace.settings("setUpdates", { auto: false });
      return settings?.auto === false && (await window.workspace.settings("get")).canRunInTray &&
        typeof window.process === "undefined" && typeof window.require === "undefined" && !window.workspace.token;
    }), true);
    return { page, desktop, readyMs: Date.now() - at };
  }
  async function close() {
    if (!desktop) return;
    const child = desktop.process();
    await desktop.close();
    for (let i = 0; child.exitCode === null && i < 40; i++) await delay(50);
    assert.equal(child.exitCode, 0);
    desktop = page = null;
  }
  function rpc(action, data = {}) {
    return page.evaluate(([name, payload]) => window.workspace.agentFamilies(name, payload), [action, data]);
  }
  return { launch, close, fresh, profile, rpc };
}

// Supply a test decision only for a byte-for-byte match. First cancel the
// UI-generated mandate and compare a fresh preview before accepting that same request and digest.
async function decision(desktop, mandate, digest) {
  await desktop.evaluate(({ dialog }, expected) => {
    const original = dialog.showMessageBox;
    dialog.showMessageBox = async (_window, options) => {
      dialog.showMessageBox = original;
      const shown = JSON.parse(options.detail);
      const requestId = shown.mandate.requestId;
      const check = { mandate: { ...expected.mandate, requestId: expected.mandate.requestId || requestId },
        digest: expected.digest || shown.digest };
      if (options.title !== "Confirm governed family deployment" || options.defaultId !== 1 || options.cancelId !== 1 ||
          JSON.stringify(options.buttons) !== '["Deploy family","Cancel"]' ||
          !/^desktop-[a-f0-9]{32}$/.test(requestId) || !/^sha256:[a-f0-9]{64}$/.test(shown.digest) ||
          options.detail !== JSON.stringify(check, null, 2)) throw Error("Unexpected family confirmation.");
      if (!expected.digest) globalThis.cancelledPreview = shown;
      return { response: expected.digest ? 0 : 1 };
    };
  }, { mandate, digest });
}

function verifyCompleted(data, requestId) {
  assert.equal(data.requestRef, hash(requestId));
  assert.equal(data.model, "extract");
  assert.equal(data.workerPlacement, "local");
  assert.equal(data.estimatedCostMicros, 0);
  const { agents, receipts, rootId } = data;
  assert.equal(agents[0].id, rootId);
  assert.equal(agents[0].result.report, "44");
  assert.equal(agents[0].parent, null);
  assert.equal(agents[0].depth, 0);
  assert.deepEqual(agents[0].tools, scenario.tools);
  assert.deepEqual(agents[0].scopes, Object.keys(scenario.sources));
  assert.equal(agents[0].dailyUnits, scenario.dailyUnits);
  assert.equal(receipts[0].seq, 1);
  assert.match(data.mandateHash, /^sha256:[a-f0-9]{64}$/);
  assert.ok(agents.length === 5 && Math.max(...agents.map(a => a.depth)) === 2);
  assert.equal(new Set(agents.map(a => a.id)).size, agents.length);
  assert.equal(receipts.filter(r => r.action === "deploy").length, agents.length);
  assert.ok(receipts.every(r => r.rootId === rootId && r.ownerId === data.ownerId &&
    r.authority_source === data.mandateHash && r.external_effect === "none" && r.settlement_effect === "none"));
  for (const agent of agents) {
    assert.ok(agent.state === "completed" && agent.verification === "verified" &&
      agent.verificationScope === "exact_sum" && agent.workerId === null);
    const parent = agents.find(a => a.id === agent.parent);
    if (agent.id !== rootId) {
      assert.ok(parent && agent.depth === parent.depth + 1 && agent.dailyUnits <= parent.dailyUnits &&
        agent.tools.every(t => parent.tools.includes(t)) && agent.scopes.every(s => parent.scopes.includes(s)));
    }
    assert.ok(receipts.some(r => r.action === "deploy" && r.actor === (parent?.id || "owner") &&
      r.target === agent.id && r.reconciliation_result === "accepted"));
    assert.ok(receipts.some(r => r.action === "turn" && r.tool === "finish" && r.actor === agent.id && r.checks?.workerId &&
      r.reconciliation_result === "sum_recomputed" && receipts.some(reservation =>
        reservation.action === "reserve_turn" && reservation.actor === agent.id &&
        reservation.workerId === r.checks.workerId && reservation.seq < r.seq)));
  }
}

function verifyStopped(data, ids) {
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes(data.rootId));
  assert.deepEqual(data.agents.map(a => a.id).sort(), [...ids].sort());
  assert.ok(ids.length > 1 && data.agents.every(a => a.state === "revoked" && a.deploymentState === "stopped" &&
    a.remaining === 0 && a.workerId === null && a.nextRunAt === null));
  assert.ok(data.receipts.some(r => r.action === "revoke" && r.actor === "owner" && r.target === data.rootId &&
    r.reconciliation_result === "revoked" && ids.every(id => r.affected?.includes(id))));
}

async function run(executablePath, out, runtime) {
  assert.ok(path.isAbsolute(runtime) && path.basename(runtime) === "agent-os-local-runtime.mjs");
  assert.ok(fs.statSync(runtime).isFile());
  assert.ok(path.join(out, "p", "agent-families").length <= 110, "Use a shorter scratch directory.");
  const { launch, close, rpc } = fixture(executablePath, out, { AGORAGENTIC_FAMILY_RUNTIME: runtime });
  let receipt;
  try {
    const { desktop, page, readyMs } = await launch();
    const initial = await rpc("supervisorStatus");
    assert.equal(initial.mode, "local");
    assert.equal(initial.state, "stopped");
    assert.equal(initial.pendingDeployment, null);
    const started = Date.now();
    const service = await rpc("supervisorStart");
    const startMs = Date.now() - started;
    assert.match(service.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const empty = await rpc("list");
    assert.equal(empty.supervisor.maxWorkers, 1);
    assert.deepEqual(empty.families, []);
    await page.locator("#workspace-tools summary").click();
    await page.locator('#workspace-tools [data-page="families"]').click();
    const panel = page.locator(".agent-families-page");
    const button = name => panel.getByRole("button", { name, exact: true });
    await button("Deploy family").click();
    await panel.locator("[name=goal]").fill(scenario.goal);
    await panel.locator("[name=sources]").fill(Object.values(scenario.sources).join("\n"));
    await panel.locator("[name=objective]").selectOption("sum");
    await panel.locator("[name=allowDelegation]").check();
    assert.ok(await panel.locator("[name=reviewSpawns]").isChecked());
    await panel.locator("[name=reviewSpawns]").uncheck();
    await decision(desktop, scenario);
    await button("Preview and deploy").click();
    await panel.getByText("Deployment canceled.", { exact: true }).waitFor();
    const { mandate, digest } = await desktop.evaluate(() => {
      const cancelled = globalThis.cancelledPreview;
      delete globalThis.cancelledPreview;
      return cancelled;
    });
    assert.deepEqual((await rpc("list")).families, []);
    assert.equal((await rpc("preview", { mandate })).digest, digest);
    await decision(desktop, mandate, digest);
    const sent = Date.now();
    await button("Preview and deploy").click();
    await button("Inspect").waitFor();
    const admittedMs = Date.now() - sent;
    const listed = await rpc("list");
    assert.equal(listed.families.length, 1);
    const { rootId } = listed.families[0];
    const snapshot = () => rpc("snapshot", { rootId });
    let data = await snapshot();
    while (data.agents.some(a => a.state !== "completed") && Date.now() - sent < 25000) {
      await delay(200);
      data = await snapshot();
    }
    const completionMs = Date.now() - sent;
    verifyCompleted(data, mandate.requestId);
    assert.equal((await rpc("supervisorStatus")).pendingDeployment, null);
    const ids = data.agents.map(a => a.id);
    await button("Inspect").click();
    await page.waitForFunction(n => {
      const rows = [...document.querySelectorAll(".agent-family-agent")];
      return rows.length === n && rows.every(row => row.querySelector("strong").innerText.startsWith("completed")) &&
        rows[0].innerText.split("\n").includes("44");
    }, ids.length);
    const beforeStop = Date.now();
    const response = page.waitForEvent("dialog").then(async dialog => {
      const ok = dialog.type() === "confirm" && dialog.message().startsWith("revoke target " + scenario.goal + "?") &&
        ids.every(id => dialog.message().includes(id + " (completed)"));
      if (ok) await dialog.accept();
      else await dialog.dismiss();
      assert.ok(ok, "Confirmation did not cover the completed family.");
    });
    await Promise.all([response, button("Revoke").first().click()]);
    await page.waitForFunction(n => {
      const nodes = [...document.querySelectorAll(".agent-family-agent strong")];
      return nodes.length === n && nodes.every(node => node.innerText.startsWith("revoked"));
    }, ids.length);
    const revoked = await snapshot();
    const revokeMs = Date.now() - beforeStop;
    verifyStopped(revoked, ids);
    assert.deepEqual((await rpc("familyRevokeState")).rows, []);
    const restarting = Date.now();
    assert.equal((await rpc("supervisorRestart")).state, "running");
    const restartMs = Date.now() - restarting;
    const after = await snapshot();
    verifyStopped(after, ids);
    assert.deepEqual(after.receipts, revoked.receipts);
    const final = await rpc("list");
    assert.equal(final.families.length, 1);
    assert.equal(final.supervisor.activeWorkers, 0);
    assert.equal(final.supervisor.unavailable, 0);
    assert.equal((await rpc("supervisorStop")).state, "stopped");
    receipt = { schema: "agoragentic.desktop.managed-family-smoke.v1", version, platform: process.platform,
      installed: true, nativeDecision: "synthetic", controller: "managed", placement: "local", model: data.model,
      requestRef: data.requestRef, mandateHash: data.mandateHash, members: ids.length,
      maxDepth: Math.max(...data.agents.map(a => a.depth)), turns: data.receipts.filter(r => r.action === "turn").length,
      total: data.agents[0].result.report, canceledFirst: true, inherited: true, stopped: true,
      afterRestart: hash(after.receipts), receipts: after.receipts.length, activeWorkers: final.supervisor.activeWorkers,
      readyMs, startMs, admittedMs, completionMs, revokeMs, restartMs };
  } finally { await close(); }
  fs.writeFileSync(path.join(out, "receipt.json"), JSON.stringify(receipt, null, 2), { flag: "wx" });
  console.log(JSON.stringify(receipt));
}

module.exports = { fixture, decision, scenario, verifyCompleted, verifyStopped };
if (require.main === module) {
  run(process.argv[2], process.env.AG_FAMILY_SMOKE_DIR, process.env.AGORAGENTIC_FAMILY_RUNTIME)
    .catch(error => { console.error(error); process.exitCode = 1; });
}
