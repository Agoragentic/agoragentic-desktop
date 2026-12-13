"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

let scanDraftEligible, buildScanDraft;
test.before(async () => {
  ({ scanDraftEligible, buildScanDraft } = await import("../ui/scan-draft.js"));
});

const receipt = (overrides = {}) => ({
  scanId: "scan-1",
  runId: "run-1",
  status: "changed",
  sources: [{ kind: "url", url: "https://example.com/news", status: "checked" }],
  changes: [{ kind: "updated", title: "New result", url: "https://example.com/news" }],
  ...overrides,
});

test("draft is offered only for a complete real changed scan", () => {
  assert.equal(scanDraftEligible(receipt()), true);
  assert.equal(scanDraftEligible(receipt({ status: "unchanged" })), false);
  assert.equal(scanDraftEligible(receipt({ status: "partial" })), false);
  assert.equal(scanDraftEligible(receipt({ sources: [{ status: "failed" }] })), false);
  assert.equal(scanDraftEligible(receipt({ changes: [] })), false);
  assert.equal(scanDraftEligible(receipt({ changes: [{ title: "No URL", kind: "updated" }] })), false);
});

test("draft contains changed URLs and no authorization or send instruction", () => {
  const draft = buildScanDraft(receipt({ changes: [
    { kind: "new", title: "A", url: "https://a.example/item" },
    { kind: "updated", title: "B", url: "https://b.example/item" },
  ] }));
  assert.equal(draft.count, 2);
  assert.deepEqual(draft.urls, ["https://a.example/item", "https://b.example/item"]);
  assert.match(draft.text, /https:\/\/a\.example\/item/);
  assert.match(draft.text, /Nothing has been sent/);
  assert.doesNotMatch(draft.text, /approve|authorize|send this/i);
});

test("incomplete and cancelled receipts never produce a completed draft", () => {
  for (const status of ["checking", "cancelled", "failed", "baseline", "partial"]) {
    assert.equal(buildScanDraft(receipt({ status })), null);
  }
});
