"use strict";
// Packaged-route acceptance for local Risk Fork enforcement.
// Runs the packaged Desktop executable with an isolated synthetic profile and
// verifies the enforcement status, a gated tool allow with a receipt, and the
// advertised no-spend/no-remote claims. No provider, wallet or network action.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { _electron } = require("playwright-core");

const executablePath = process.argv[2];
const out = process.argv[3] || process.env.AG_RISK_FORK_SMOKE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "rf-packaged-smoke-"));
assert.ok(executablePath && fs.existsSync(executablePath), "packaged executable is required");
fs.mkdirSync(out, { recursive: true });
const profile = path.join(out, "profile");
if (fs.existsSync(profile)) throw new Error("Use a fresh isolated packaged profile");
fs.mkdirSync(profile);

let desktop;
(async () => {
  desktop = await _electron.launch({
    executablePath,
    args: [],
    timeout: 60000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1" },
  });
  const packaged = await desktop.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion() }));
  assert.equal(packaged.packaged, true, "must be the packaged application");
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(30000);
  const status = await page.evaluate(() => window.workspace.riskFork("status"));
  assert.equal(status.enforcing, true, "packaged build must enforce by default");
  assert.equal(status.mode, "enforce");
  assert.ok(status.covered_routes.includes("assistant.tool"));
  assert.ok(status.covered_routes.includes("mcp.tool_call"));
  assert.equal(status.claims.provider_spending, false);
  assert.equal(status.claims.remote_execution, false);
  assert.equal(status.claims.payment_authority, false);
  assert.equal(status.claims.fork_runtime, false);
  const before = status.receipt_count;
  const result = await page.evaluate(() => window.workspace.assistantTools("execute", { name: "knowledge.search", input: { query: "packaged-acceptance" } }));
  assert.ok(result && typeof result === "object", "gated tool must return a result");
  const after = await page.evaluate(() => window.workspace.riskFork("status"));
  assert.ok(after.receipt_count > before, "the gated tool must append a receipt");
  assert.ok(after.receipts.some((receipt) => receipt.route === "assistant.tool" && receipt.tool === "knowledge.search" && receipt.outcome === "allowed"));
  const receiptText = JSON.stringify(after.receipts);
  assert.equal(receiptText.includes("packaged-acceptance"), false, "receipts must not store arguments");
  fs.writeFileSync(path.join(out, "receipt.json"), JSON.stringify({
    schema: "agoragentic.desktop.risk-fork-packaged-acceptance.v1",
    status: "passed", platform: process.platform, packaged: packaged.packaged, version: packaged.version,
    enforcing: after.enforcing, mode: after.mode, covered_routes: after.covered_routes,
    receipts_before: before, receipts_after: after.receipt_count,
    claims: after.claims, providerCalls: false, network: "none", wallet: false,
  }, null, 2));
  console.log("Risk Fork packaged acceptance passed: " + out);
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
}).finally(async () => { await desktop?.close().catch(() => {}); });
