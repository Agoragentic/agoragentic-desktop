"use strict";

// Installed/source end-to-end exercise for the 0.18 room code-edit lane.
// The repository and profile are disposable. No real account or user project is touched.
const { _electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const cp = require("node:child_process");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const executable = process.argv[2] ? path.resolve(process.argv[2]) : require("electron");
const sourceLaunch = !process.argv[2];
const run = fs.mkdtempSync(path.join(root, ".smoke-room-code-edit-"));
const profile = path.join(run, "profile");
const repo = path.join(run, "repo");
const evidenceDir = path.join(run, "evidence");
fs.mkdirSync(profile, { recursive: true });
fs.mkdirSync(repo, { recursive: true });
fs.mkdirSync(evidenceDir, { recursive: true });

const source = path.join(repo, "answer.js");
const test = path.join(repo, "answer.test.cjs");
const marker = path.join(repo, ".smoke-python-marker");
fs.writeFileSync(source, "module.exports = 1;\n");
fs.writeFileSync(test, "const test = require('node:test'); const assert = require('node:assert/strict'); test('answer', () => assert.equal(require('./answer.js'), 3));\n");
fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "code-edit-fixture", version: "1.0.0", scripts: { test: "node -e \"if (require('./answer.js') !== 5) process.exit(1)\"" } }) + "\n");
fs.writeFileSync(path.join(repo, "test_answer.py"), "import pathlib, unittest\nclass AnswerTest(unittest.TestCase):\n    def test_answer(self):\n        self.assertIn('module.exports = 6;', pathlib.Path('answer.js').read_text())\n        pathlib.Path('.smoke-python-marker').open('a').write('ran\\n')\nif __name__ == '__main__': unittest.main()\n");
cp.execFileSync("git", ["init", "--quiet", repo], { windowsHide: true });
cp.execFileSync("git", ["-C", repo, "config", "user.email", "smoke@example.invalid"], { windowsHide: true });
cp.execFileSync("git", ["-C", repo, "config", "user.name", "Agoragentic smoke"], { windowsHide: true });
cp.execFileSync("git", ["-C", repo, "add", "--", "answer.js", "answer.test.cjs", "package.json", "test_answer.py"], { windowsHide: true });
cp.execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", "-c", "core.hooksPath="+path.join(run,"no-hooks"), "commit", "-qm", "fixture"], { windowsHide: true });

const agentId = "agent-smoke-code-edit";
const secondAgentId = "agent-smoke-code-edit-2";
const roomId = "room-smoke-code-edit";
const conversationId = "conversation-smoke-code-edit";
const projectId = "project-smoke-code-edit";
const state = {
  version: 1,
  setupComplete: true,
  settings: { provider: "starter", model: "", endpoint: "http://127.0.0.1:1234/v1" },
  agentRuntime: "prime",
  conversations: [{ id: conversationId, title: "Code edit room", updated: new Date().toISOString(), messages: [], roomId }],
  workspace: { projects: [], agents: [{ id: agentId, name: "Patch Agent", goal: "Make small reviewed code changes", status: "available" }, { id: secondAgentId, name: "Verification Agent", goal: "Verify a small code change", status: "available" }] },
  roomLibrary: { rooms: [{ id: roomId, name: "Code edit room", ownerAgentId: agentId, memberAgentIds: [agentId, secondAgentId], conversationIds: [conversationId] }], folders: [], pages: [], activity: [] },
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false },
};
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(state));

const version = require("../package.json").version;
const report = { version, executable, sourceLaunch, run, repo, profile, checks: {}, launchesDetailed: [] };
let desktop;
let page;
const errors = [];

async function poll(fn, message, timeout = 180000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  throw Error(message);
}

async function launch() {
  desktop = await _electron.launch({
    executablePath: executable,
    args: sourceLaunch ? [root] : [],
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, TEMP: run, TMP: run, ELECTRON_RUN_AS_NODE: undefined },
    timeout: 45000,
  });
  page = await desktop.firstWindow();
  page.setDefaultTimeout(20000);
  page.on("pageerror", error => errors.push(error.message));
  const runtime = await desktop.evaluate(({ app }) => ({ version: app.getVersion(), executable: process.execPath, pid: process.pid }));
  assert.equal(runtime.version, version);
  assert.ok(runtime.pid > 0);
  assert.equal(path.resolve(runtime.executable).toLowerCase(),path.resolve(executable).toLowerCase());
  report.launchesDetailed.push(runtime);
  await page.getByRole("button", { name: "Code edit room", exact: true }).click();
}

async function currentTask() {
  return page.evaluate(async () => {
    const data = await window.workspace.chat("get", { id: "conversation-smoke-code-edit" });
    const messages = data?.messages || data || [];
    return messages.findLast(item => item.kind === "room-code-edit")?.codeEdit || null;
  });
}

async function prepareLane({ agentId: laneAgent, testFile, from, to }) {
  await page.getByRole("button", { name: "Edit code", exact: true }).click();
  const modal = page.getByRole("dialog");
  await modal.getByLabel("Repository").selectOption({ label: "repo" });
  await modal.getByLabel("Room agent").selectOption(laneAgent);
  await modal.getByLabel("Source file").selectOption("answer.js");
  await modal.getByLabel("Test file").selectOption(testFile);
  await modal.getByLabel("Objective").fill(`Replace the single digit ${from} with ${to}, keeping all other code the same.`);
  await modal.getByRole("button", { name: "Draft exact diff" }).click();
  let task = await poll(async () => {
    const next = await currentTask();
    if (next?.status === "failed") throw Error(next.detail || "The lane agent failed to draft.");
    return next?.status === "awaiting-approval" && next.agentId === laneAgent ? next : null;
  }, `The ${testFile} lane did not produce a diff.`);
  assert.ok(task.diff.includes(`+module.exports = ${to};`));
  return task;
}
async function approveLane(options) {
  const {agentId:laneAgent,testFile,expectedCommand} = options;
  let task = await prepareLane(options);
  await page.getByRole("button", { name: "Approve, apply and test", exact: true }).click();
  task = await poll(async () => {
    const next = await currentTask();
    return next?.agentId === laneAgent && next.receipt ? next : null;
  }, `The ${testFile} lane did not produce a receipt.`);
  assert.equal(task.status, "passed", `${testFile} lane failed: ${task.receipt?.tests?.output || task.detail}`);
  assert.equal(task.receipt.tests.status, "passed");
  assert.match(task.receipt.command, expectedCommand);
  return task;
}

async function runTest() {
  const started = Date.now();
  await launch();
  await page.getByRole("button", { name: "Edit code", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await desktop.evaluate(({ dialog: nativeDialog }, directory) => {
    nativeDialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, repo);
  await dialog.getByRole("button", { name: "Choose folder…", exact: true }).click();
  await dialog.getByLabel("Repository").selectOption({ label: "repo" });
  await dialog.getByLabel("Room agent").selectOption(agentId);
  await dialog.getByLabel("Source file").selectOption("answer.js");
  await dialog.getByLabel("Test file").selectOption("answer.test.cjs");
  await dialog.getByLabel("Objective").fill("Replace the single digit 1 with 2, keeping all other code the same.");
  await dialog.getByRole("button", { name: "Draft exact diff" }).click();
  await poll(async () => {
    const task = await currentTask();
    if (task?.status === "failed") throw Error(task.detail || "The agent failed to draft a code edit.");
    return task?.status === "awaiting-approval" ? task : null;
  }, "The room agent did not produce an approval-ready diff.");

  let task = await currentTask();
  assert.equal(task.source, "answer.js");
  assert.equal(task.test, "answer.test.cjs");
  assert.ok(task.diff && task.diff.includes("+module.exports = 2;"), "The local model did not produce the expected fixture diff.");
  assert.ok(task.digest, "The unedited proposal must be approval-bound.");
  report.checks.agentDraft = { status: task.status, revision: task.revision, digest: task.digest, diff: task.diff };
  const initialCard = page.locator('[data-code-edit-id="'+task.id+'"]');
  assert.equal(await initialCard.locator(".code-edit-diff").textContent(),task.diff);
  report.checks.agentDraft.model = task.model; report.checks.agentDraft.runtime = task.runtime;
  await initialCard.screenshot({ path: path.join(evidenceDir, "diff-before-edit.png") });

  const originalRevision = task.revision;
  const originalDigest = task.digest;
  const editDisclosure = initialCard.locator(".code-edit-editor-wrap");
  assert.equal(await editDisclosure.evaluate(node => node.open),false);
  await editDisclosure.locator("summary").click();
  const editor = page.getByLabel("Exact edited file contents");
  await editor.fill("module.exports = 3;\n");
  await page.getByRole("button", { name: "Save revision", exact: true }).click();
  await poll(async () => {
    const next = await currentTask();
    return next && next.revision > originalRevision && next.status === "awaiting-approval" ? next : null;
  }, "The edited file contents did not produce a new review revision.");
  task = await currentTask();
  assert.notEqual(task.digest, originalDigest);
  assert.ok(task.diff.includes("+module.exports = 3;"));
  report.checks.editedDiff = { revision: task.revision, digest: task.digest, diff: task.diff };

  const oldApproval = await page.evaluate(async payload => {
    try {
      await window.workspace.codeEdits("approve", payload);
      return false;
    } catch (error) {
      return /revision|changed|diff/i.test(error.message);
    }
  }, { conversationId: conversationId, id: task.id, revision: originalRevision, digest: originalDigest });
  assert.equal(oldApproval, true, "An old approval was accepted after the edit revision changed.");
  report.checks.oldApprovalRejected = true;

  await desktop.close();
  await launch();
  task = await currentTask();
  assert.equal(task.status, "awaiting-approval", "The pending diff did not survive restart.");
  assert.equal(task.digest, report.checks.editedDiff.digest);
  report.checks.pendingApprovalRestarted = true;

  await page.getByRole("button", { name: "Approve, apply and test", exact: true }).click();
  task = await poll(async () => {
    const next = await currentTask();
    return ["passed", "failed", "uncertain", "interrupted"].includes(next?.status) && next.receipt ? next : null;
  }, "The approved edit did not produce a durable test receipt.");
  assert.equal(task.status, "passed", `Selected test failed unexpectedly: ${task.receipt?.tests?.output || task.detail}`);
  assert.equal(fs.readFileSync(source, "utf8"), "module.exports = 3;\n");
  assert.equal(task.receipt.afterSha256, task.receipt.observedSha256);
  assert.equal(task.receipt.tests.status, "passed");
  report.checks.appliedAndTested = { status: task.status, receipt: task.receipt };
  await page.getByText("Edit receipt", { exact: true }).last().click();
  await page.locator('[data-code-edit-id="'+task.id+'"]').screenshot({ path: path.join(evidenceDir, "receipt.png") });

  // A second room member proposes a change that intentionally fails the selected test.
  await page.getByRole("button", { name: "Edit code", exact: true }).click();
  const failingDialog = page.getByRole("dialog");
  await failingDialog.getByLabel("Repository").selectOption({ label: "repo" });
  await failingDialog.getByLabel("Room agent").selectOption(secondAgentId);
  await failingDialog.getByLabel("Source file").selectOption("answer.js");
  await failingDialog.getByLabel("Test file").selectOption("answer.test.cjs");
  await failingDialog.getByLabel("Objective").fill("Replace the single digit 3 with 4, keeping all other code the same.");
  await failingDialog.getByRole("button", { name: "Draft exact diff" }).click();
  let failing = await poll(async () => {
    const next = await currentTask();
    if (next?.status === "failed") throw Error(next.detail || "The verification agent failed to draft.");
    return next?.status === "awaiting-approval" && next.agentId === secondAgentId ? next : null;
  }, "The second room agent did not produce a failure-case diff.");
  assert.ok(failing.diff.includes("+module.exports = 4;"));
  await page.getByRole("button", { name: "Approve, apply and test", exact: true }).click();
  failing = await poll(async () => {
    const next = await currentTask();
    return next?.agentId === secondAgentId && next.receipt ? next : null;
  }, "The intentionally failing selected test did not produce a receipt.");
  assert.equal(failing.status, "failed");
  assert.equal(failing.receipt.tests.status, "failed");
  assert.equal(fs.readFileSync(source, "utf8"), "module.exports = 4;\n");
  report.checks.failingSecondAgent = { status: failing.status, agent: failing.agentName, receipt: failing.receipt };

  const npmTask = await approveLane({ agentId, testFile: "package.json", from: 4, to: 5, expectedCommand: /npm/ });
  assert.equal(fs.readFileSync(source, "utf8"), "module.exports = 5;\n");
  report.checks.npmLane = { status: npmTask.status, command: npmTask.receipt.command, exitCode: npmTask.receipt.tests.exitCode, output: npmTask.receipt.tests.output };
  const pythonTask = await approveLane({ agentId: secondAgentId, testFile: "test_answer.py", from: 5, to: 6, expectedCommand: /python/i });
  assert.equal(fs.readFileSync(source, "utf8"), "module.exports = 6;\n");
  assert.equal(fs.readFileSync(marker, "utf8").trim().split(/\r?\n/).length, 1);
  report.checks.pythonLane = { status: pythonTask.status, command: pythonTask.receipt.command, exitCode: pythonTask.receipt.tests.exitCode, output: pythonTask.receipt.tests.output };
  const finalMtime = fs.statSync(source).mtimeMs;

  await desktop.close();
  await launch();
  const persisted = await currentTask();
  assert.equal(persisted.status, "passed");
  assert.equal(persisted.receipt.id, pythonTask.receipt.id);
  assert.equal(persisted.receipt.observedSha256, pythonTask.receipt.observedSha256);
  assert.equal(fs.statSync(source).mtimeMs, finalMtime, "Restart must not rerun or rewrite the test lane.");
  assert.equal(fs.readFileSync(marker, "utf8").trim().split(/\r?\n/).length, 1, "Restart must not rerun the Python test.");
  report.checks.noDuplicateTestAfterRestart = true;
  report.checks.receiptRestarted = true;
  const restoredCard = page.locator('[data-code-edit-id="'+persisted.id+'"]');
  await restoredCard.getByText("Edit receipt", {exact:true}).click();
  await restoredCard.getByText("Receipt "+persisted.receipt.id, {exact:true}).waitFor();
  const crashTask = await prepareLane({agentId,testFile:"test_answer.py",from:6,to:7});
  const crashCard = page.locator('[data-code-edit-id="'+crashTask.id+'"]');
  // Kill only this disposable test process after the real rename, before the normal test dispatch.
  await desktop.evaluate((_electron, target) => {
    const io = process.getBuiltinModule("fs"), rename = io.renameSync;
    io.renameSync = function(src,dest) {
      const done = rename.call(io,src,dest);
      if (dest === target) process.kill(process.pid,"SIGKILL");
      return done;
    };
  },source);
  const stopped = desktop.waitForEvent("close",{timeout:30000});
  await crashCard.getByRole("button",{name:"Approve, apply and test"}).click().catch(()=>{});
  await stopped;
  assert.equal(fs.readFileSync(source,"utf8"),"module.exports = 7;\n");
  const afterKill = fs.statSync(source,{bigint:true});
  await launch();
  assert.equal((await currentTask()).status,"uncertain");
  const recoveredCard = page.locator('[data-code-edit-id="'+crashTask.id+'"]');
  await recoveredCard.getByRole("button",{name:"Reconcile existing edit"}).click();
  const recovered = await poll(async()=>{ const t=await currentTask(); return t.receipt && t; },"Missing reconciliation receipt.");
  assert.equal(recovered.status,"interrupted");
  assert.equal(recovered.receipt.tests.status,"unconfirmed");
  assert.equal(recovered.receipt.observedSha256,crypto.createHash("sha256").update(fs.readFileSync(source)).digest("hex"));
  assert.equal(fs.statSync(source,{bigint:true}).mtimeNs,afterKill.mtimeNs);
  assert.equal(fs.readFileSync(marker,"utf8").trim().split(/\r?\n/).length,1);
  report.checks.crashAfterRename = {receipt:recovered.receipt, matchedApprovedBytes:true, noRewriteOrTestReplay:true};
  report.launches = report.launchesDetailed.length;
  report.elapsedMs = Date.now() - started;
  report.rendererErrors = errors;
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(evidenceDir, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: true, report: path.join(evidenceDir, "report.json"), receipt: task.receipt.id, status: persisted.status, repo }));
}

runTest().catch(async error => {
  report.error = String(error.stack || error);
  report.rendererErrors = errors;
  fs.writeFileSync(path.join(evidenceDir, "failure.json"), JSON.stringify(report, null, 2));
  console.error(error.stack || error);
  process.exitCode = 1;
}).finally(async () => { if (desktop) await desktop.close().catch(() => {}); });
