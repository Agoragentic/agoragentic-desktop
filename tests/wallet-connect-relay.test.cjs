"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { safeError, createEvidenceDirectory } = require("../scripts/smoke-wallet-relay.cjs");
test("relay diagnostics redact actual pairing secrets and bound error output", () => {
  const secret = require("node:crypto").randomBytes(16).toString("hex");
  const result = safeError(new Error(`wc:abc@2?relay-protocol=irn&symKey=${secret} topic=${secret} ${"x".repeat(1000)}`));
  assert.match(result.message, /redacted/);
  assert.ok(!result.message.includes(secret));
  assert.ok(!result.message.includes("relay-protocol"));
  assert.ok(result.message.length <= 400);
});
test("relay evidence uses new isolated children and never replaces parent contents", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "relay-evidence-test-"));
  try {
    fs.writeFileSync(path.join(parent, "preserve.txt"), "keep");
    const first = createEvidenceDirectory(parent), second = createEvidenceDirectory(parent);
    assert.notEqual(first, second);
    assert.equal(path.dirname(first), parent);
    assert.equal(fs.readFileSync(path.join(parent, "preserve.txt"), "utf8"), "keep");
    assert.throws(() => createEvidenceDirectory("relative"), /absolute/);
  } finally { fs.rmSync(parent, { recursive: true, force: true }); }
});
