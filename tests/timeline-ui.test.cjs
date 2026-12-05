"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const backend = require("../src/chat.cjs");
const load = () => import(pathToFileURL(path.join(__dirname, "..", "ui", "timeline.js")).href);

test("retained scan windows append new receipts even when length remains 200", async () => {
  const { timelineDelta, timelineKey } = await load();
  const old = Array.from({ length: 200 }, (_, i) => ({ created: String(i), role: "assistant", content: "Entry " + i }));
  const receipt = { created: "new", role: "assistant", kind: "scan-progress", scanReceipt: { runId: "run-201" }, content: "Checking" };
  const next = [...old.slice(1), receipt];
  assert.deepEqual(timelineDelta(old.map(timelineKey), next.map(timelineKey)), { trim: 1, appendFrom: 199 });
  const done = [...next.slice(0, -1), { ...receipt, kind: "scan-result", content: "Done" }];
  assert.deepEqual(timelineDelta(next.map(timelineKey), done.map(timelineKey)), { trim: 0, appendFrom: 200 });
  assert.deepEqual(timelineDelta(done.map(timelineKey), [...done, { content: "New" }].map(timelineKey)), { trim: 0, appendFrom: 200 });
  assert.deepEqual(timelineDelta(old.map(timelineKey), []), { trim: 200, appendFrom: 0 });
});

test("UI reactions and fingerprints match the backend exactly", async () => {
  const ui = await load();
  assert.deepEqual(ui.REACTIONS, backend.REACTIONS);
  for (const m of [{ created: "2026-11-28T10:00:00Z" }, { role: "user", content: "x".repeat(300) }, {}])
    assert.equal(ui.messageFingerprint(m), backend.messageFingerprint(m));
});

test("gateway delivery transitions replace the visible prepared card",async()=>{
 const {timelineKey,timelineDelta}=await load();const prepared={role:"assistant",content:"Reply",kind:"gateway-reply",gatewayDelivery:"prepared"};
 for(const state of ["confirmed","unknown","skipped"])assert.deepEqual(timelineDelta([timelineKey(prepared)],[timelineKey({...prepared,gatewayDelivery:state})]),{trim:1,appendFrom:0});
});

test("day labels read Today, Yesterday, then the date", async () => {
  const { dayLabel, dayKey } = await load();
  const now = new Date(2026, 10, 28, 15, 0);
  assert.equal(dayLabel(new Date(2026, 10, 28, 1, 0).toISOString(), now), "Today");
  assert.equal(dayLabel(new Date(2026, 10, 27, 23, 0).toISOString(), now), "Yesterday");
  assert.match(dayLabel(new Date(2026, 10, 20, 9, 0).toISOString(), now), /November/);
  assert.match(dayLabel(new Date(2025, 0, 2, 9, 0).toISOString(), now), /2025/);
  assert.equal(dayKey(""), "");
  assert.equal(dayKey("nonsense"), "");
});

test("CSV previews handle quotes, embedded commas, CRLF and limits", async () => {
  const { parseDelimited } = await load();
  const { rows } = parseDelimited('name,note\r\n"Smith, Jo","said ""hi"""\r\nAda,ok\r\n');
  assert.deepEqual(rows, [["name", "note"], ["Smith, Jo", 'said "hi"'], ["Ada", "ok"]]);
  assert.deepEqual(parseDelimited("a\tb\n1\t2").rows, [["a", "b"], ["1", "2"]]);
  const big = parseDelimited(Array.from({ length: 80 }, (_, i) => i + ",x").join("\n"), { maxRows: 10 });
  assert.equal(big.rows.length, 10);
  assert.equal(big.truncated, true);
  const wide = parseDelimited(Array.from({ length: 20 }, (_, i) => "c" + i).join(","), { maxCols: 5 });
  assert.equal(wide.rows[0].length, 5);
  assert.equal(wide.truncated, true);
});
