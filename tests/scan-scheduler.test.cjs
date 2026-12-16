"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createScanScheduler, normalizeSources, scanIntent } = require("../src/scan-scheduler.cjs");
const { openStore } = require("../src/store.cjs");
function harness(overrides = {}) {
  let time = Date.parse("2026-12-02T12:00:00Z");
  const state = { conversations: [{ id: "c", agentId: "a", messages: [] }], personalAgents: { agents: [{ id: "a", name: "Prime", conversationId: "c" }] } };
  const store = { getState: () => structuredClone(state), updateState: (fn) => fn(state) };
  const calls = [];
  const config = { ...store, now: () => time, search: async (q) => { calls.push(q); return { backend: "fixture", results: [{ title: "One", url: "https://example.com/1", snippet: "Original" }] }; }, open: async (q) => { calls.push(q); return { url: q.url, title: "Fixture", text: "Original" }; }, ...overrides };
  return { state, calls, config, make: () => createScanScheduler(config), advance: (ms) => time += ms };
}
const input = { conversationId: "c", prompt: "Monitor science news", intervalMinutes: 15, sources: [{ kind: "search", query: "space research" }] };

test("monitoring requests propose sources without scheduling or invoking a model/tool", async () => {
  const h = harness(), s = h.make();
  for (const text of ["Monitor the news 24/7 and alert me", "Check the news every hour", "Watch this website https://example.com"]) {
    const chat = s.handleMessage("c", text);
    assert.equal(chat.messages.at(-1).kind, "scan-offer");
    assert.match(chat.messages.at(-1).content, /Nothing is running yet/);
  }
  assert.equal((await s.rpc("list")).scans.length, 0);
  await s.tick(); assert.equal(h.calls.length, 0);
  const status = s.handleMessage("c", "are you doing anything right now").messages.at(-1);
  assert.match(status.content, /no saved scan/);
  assert.equal(scanIntent("How does monitoring every hour work?"), false);
  assert.equal(scanIntent("Write a poem"), false);
});

test("creation validates explicit sources, intervals and current agent permission", async () => {
  const s = harness({ canRead: () => false }).make();
  await assert.rejects(s.rpc("create", input), /web tools/);
  const good = harness().make();
  for (const sources of [[], [{ kind: "url", url: "file:///C:/secret" }], [{ kind: "url", url: "https://user:password@example.com" }], [{ kind: "url", url: "https://127.0.0.1" }], [{ kind: "other" }]]) await assert.rejects(good.rpc("create", { ...input, sources }));
  for (const n of [0, 1, 14, 1441, NaN, 15.5]) await assert.rejects(good.rpc("create", { ...input, intervalMinutes: n }), /interval/);
  assert.equal(normalizeSources([input.sources[0], input.sources[0]]).length, 1);
  assert.throws(() => normalizeSources([{ kind: "url", url: "http://example.com" }]), /public web URL/);
});

test("saved proposal is idempotent; first run makes a real source baseline and durable chat receipt", async () => {
  const h = harness(), s = h.make();
  const offer = s.handleMessage("c", "Monitor the news 24/7").messages.at(-1).scanOffer;
  const job = await s.rpc("create", { ...input, draftId: offer.draftId });
  assert.equal((await s.rpc("create", { ...input, draftId: offer.draftId })).id, job.id);
  assert.equal(h.state.agentScans.length, 1);
  const receipt = await s.rpc("runNow", { id: job.id });
  assert.equal(receipt.status, "baseline"); assert.equal(h.calls.length, 1);
  assert.equal(receipt.sources[0].results[0].url, "https://example.com/1");
  const messages = h.state.conversations[0].messages.filter((m) => m.scanReceipt?.runId === receipt.runId);
  assert.equal(messages.length, 1); assert.equal(messages[0].kind, "scan-result");
  assert.equal(h.state.agentScans[0].lastSuccessAt, receipt.completedAt);
});

test("removing an in-flight scan publishes a terminal cancellation before deleting the job", async () => {
  let finish;
  const h = harness({ search: () => new Promise(resolve => { finish = resolve; }) }), s = h.make();
  const job = await s.rpc("create", input);
  const pending = s.rpc("runNow", { id: job.id });
  assert.equal(h.state.conversations[0].messages.at(-1).scanReceipt.status, "checking");
  await s.rpc("remove", { id: job.id });
  const removedReceipt = h.state.conversations[0].messages.at(-1).scanReceipt;
  assert.equal(removedReceipt.status, "cancelled");
  assert.match(h.state.conversations[0].messages.at(-1).content, /No completed check/);
  finish({ results: [{ title: "late", url: "https://example.com/late", snippet: "late" }] });
  const result = await pending;
  assert.equal(result.status, "cancelled");
  assert.equal((await s.rpc("list")).scans.length, 0);
  assert.equal(h.state.conversations[0].messages.at(-1).scanReceipt.status, "cancelled");
});

test("creating a scan in an ordinary chat with existing messages does not treat undefined draft IDs as offers", async () => {
  const h = harness();
  h.state.conversations[0].messages.push({ role: "user", content: "ordinary message", created: new Date().toISOString() });
  const s = h.make();
  const job = await s.rpc("create", input);
  assert.equal(job.conversationId, "c");
  assert.equal(h.state.agentScans.length, 1);
});

test("changes compare source evidence; unchanged and partial results remain distinct", async () => {
  let text = "original", fail = false;
  const h = harness({ open: async (q) => { if (fail) throw Error("secret=never expose this"); return { url: q.url, text }; } });
  const s = h.make(), j = await s.rpc("create", { ...input, sources: [{ kind: "url", url: "https://example.com" }, ...input.sources] });
  assert.equal((await s.rpc("runNow", { id: j.id })).status, "baseline");
  assert.equal((await s.rpc("runNow", { id: j.id })).status, "unchanged");
  text = "changed";
  const changed = await s.rpc("runNow", { id: j.id }); assert.equal(changed.status, "changed"); assert.equal(changed.changes[0].kind, "updated");
  fail = true; h.advance(60000);
  const partial = await s.rpc("runNow", { id: j.id }); assert.equal(partial.status, "partial");
  assert.equal(h.state.agentScans[0].lastSuccessAt, changed.completedAt);
  assert.doesNotMatch(JSON.stringify(partial), /secret=/);
});

test("no-result search is a completed query, failure is never a successful scan", async () => {
  const h = harness({ search: async () => { throw Error("offline"); } }), s = h.make();
  const j = await s.rpc("create", input);
  const r = await s.rpc("runNow", { id: j.id }); assert.equal(r.status, "failed");
  assert.equal(h.state.agentScans[0].lastSuccessAt, undefined);
  assert.match(h.state.conversations[0].messages.at(-1).content, /no source/);
  h.config.search = async () => ({ results: [] });
  const restart = h.make(); assert.equal((await restart.rpc("runNow", { id: j.id })).status, "baseline");
});

test("live paper trail is present while a source is in flight; overlapping runs are refused", async () => {
  let finish;
  const h = harness({ search: () => new Promise((resolve) => { finish = resolve; }) }), s = h.make();
  const j = await s.rpc("create", input); await s.tick();
  const pending = s.rpc("runNow", { id: j.id });
  assert.equal(h.state.conversations[0].messages.at(-1).kind, "scan-progress");
  assert.equal(h.state.conversations[0].messages.at(-1).scanReceipt.sources[0].status, "checking");
  assert.equal((await s.rpc("list")).scans[0].heartbeat.status, "checking");
  await assert.rejects(s.rpc("runNow", { id: j.id }), /already checking/);
  await s.tick();
  finish({ results: [] }); await pending;
  assert.equal(h.state.conversations[0].messages.at(-1).kind, "scan-result");
});

test("pause during a read prevents the next tool and never records completion", async () => {
  let finish, count = 0;
  const h = harness({ search: () => { count++; return new Promise((resolve) => { finish = resolve; }); } }), s = h.make();
  const j = await s.rpc("create", { ...input, sources: [...input.sources, { kind: "search", query: "other topic" }] });
  const work = s.rpc("runNow", { id: j.id });
  await s.rpc("setEnabled", { id: j.id, enabled: false });
  finish({ results: [] }); const result = await work;
  assert.equal(count, 1); assert.equal(result.status, "cancelled"); assert.equal(result.nextAt, null);
  assert.equal(result.sources[0].status, "cancelled");
  assert.equal(h.state.agentScans[0].lastSuccessAt, undefined);
  await assert.rejects(s.rpc("runNow", { id: j.id }), /Resume/);
});

test("tool permission is checked again before every source", async () => {
  let allowed = true, reads = 0;
  const h = harness({ canRead: () => allowed, search: async () => { reads++; allowed = false; return { results: [] }; } }), s = h.make();
  const j = await s.rpc("create", { ...input, sources: [...input.sources, { kind: "search", query: "other topic" }] });
  const r = await s.rpc("runNow", { id: j.id }); assert.equal(reads, 1); assert.equal(r.status, "partial");
});

test("sleep/restart coalesces missed intervals into one scan and the heartbeat expires", async () => {
  const h = harness(), s = h.make(), j = await s.rpc("create", input);
  await s.tick(); assert.equal(s.snapshot().runtime.status, "running");
  h.advance(3600000); assert.equal(s.snapshot().runtime.status, "stale");
  s.close(); const restart = h.make();
  assert.equal(restart.snapshot().runtime.status, "stale");
  assert.equal((await restart.tick()).length, 1); assert.equal(h.calls.length, 1);
  assert.equal((await restart.tick()).length, 0);
  assert.equal(restart.snapshot().scans[0].nextAt, new Date(Date.parse("2026-12-02T13:15:00Z")).toISOString());
  assert.equal(restart.snapshot().heartbeats[0].status, "waiting");
});

test("interrupted scan is recovered honestly with no immediate tool replay", async () => {
  const h = harness(), s = h.make(), j = await s.rpc("create", input);
  h.state.agentScans[0].activeRun = { runId: "old", startedAt: "2026-12-02T11:59:00Z" };
  h.state.agentScans[0].next = 0;
  const restart = h.make();
  assert.equal(restart.snapshot().scans[0].lastRun.status, "interrupted");
  await restart.tick(); assert.equal(h.calls.length, 0);
  assert.match(h.state.conversations[0].messages.at(-1).content, /No completed check/);
});

test("actual disk store preserves scans, sources, receipts and pause state across reopening", async () => {
  const dir = fs.mkdtempSync(path.join(__dirname, "../.smoke-scan-store-"));
  const first = openStore(dir);
  first.updateState((s) => { s.conversations.push({ id: "c", agentId: "a", messages: [] }); });
  const options = { search: async () => ({ results: [{ title: "Cited result", url: "https://example.com/item", snippet: "evidence" }] }), open: async () => { throw Error("not used"); } };
  const scheduler = createScanScheduler({ ...first, ...options }), j = await scheduler.rpc("create", input);
  const r = await scheduler.rpc("runNow", { id: j.id }); await scheduler.rpc("setEnabled", { id: j.id, enabled: false }); scheduler.close();
  const second = openStore(dir), restored = createScanScheduler({ ...second, ...options });
  assert.equal(restored.snapshot().scans[0].enabled, false);
  assert.equal(restored.snapshot().scans[0].lastRun.runId, r.runId);
  assert.equal(second.getState().conversations[0].messages.at(-1).scanReceipt.sources[0].results[0].url, "https://example.com/item");
  assert.equal((await restored.tick()).length, 0);
  // Keep isolated evidence on D: for inspection; never touch a real user's profile.
});

test("actual store list uses projected reads and preserves live heartbeat freshness", async t => {
  const dir = fs.mkdtempSync(path.join(__dirname, "../.smoke-scan-projection-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  store.updateState(state => {
    state.conversations.push({ id: "c", messages: Array.from({ length: 4000 }, (_, i) => ({ role: "user", content: "unrelated " + i })) });
    state.personalAgents = { agents: [{ id: "a", name: "Prime", conversationId: "c" }] };
    state.agentScans = [];
  });
  let fullReads = 0, projectedReads = 0;
  const scheduler = createScanScheduler({
    ...store,
    getState: () => { fullReads++; return store.getState(); },
    readState: selector => { projectedReads++; return store.readState(selector); },
    search: async () => ({ results: [] }), open: async () => ({ text: "" }),
  });
  await scheduler.rpc("list");
  assert.equal(fullReads, 0, "list must not clone the full workspace");
  assert.ok(projectedReads >= 2, "list projects scans and personal agents separately");
  await scheduler.tick();
  const snapshot = await scheduler.rpc("list");
  assert.equal(snapshot.runtime.status, "running");
  assert.ok(snapshot.runtime.lastTickAt, "heartbeat freshness remains visible after projected reads");
  assert.equal(fullReads, 0);
});

test("manual scan request IDs replay safely and stale revisions are rejected", async () => {
  const h = harness(), s = h.make(), job = await s.rpc("create", input);
  const first = await s.rpc("runNow", { id: job.id, requestId: "scan-manual-1", expectedRevision: job.revision });
  assert.equal(first.status, "baseline");
  const replay = await s.rpc("runNow", { id: job.id, requestId: "scan-manual-1", expectedRevision: job.revision });
  assert.equal(replay.replayed, true); assert.equal(h.calls.length, 1);
  await assert.rejects(s.rpc("runNow", { id: job.id, requestId: "scan-manual-2", expectedRevision: job.revision }), /changed/);
});

test("stop this run cancels without pausing the scan", async () => {
  let finish; const h = harness({ search: () => new Promise(resolve => { finish = resolve; }) }), s = h.make();
  const job = await s.rpc("create", input);
  const pending = s.rpc("runNow", { id: job.id, requestId: "scan-stop-1", expectedRevision: job.revision });
  await s.rpc("stopRun", { id: job.id }); finish({ results: [] });
  const result = await pending;
  assert.equal(result.status, "cancelled"); assert.equal(result.stopRequested, true); assert.equal(h.state.agentScans[0].enabled, true);
});

test("finite watch ends after its first verified change, but partial results do not end it", async () => {
  let text = "original";
  const h = harness({ open: async (q) => ({ url: q.url, text }) });
  const s = h.make();
  const job = await s.rpc("create", { ...input, sources: [{ kind: "url", url: "https://example.com" }], endAfterChange: true });
  assert.equal(job.endAfterChange, true);
  assert.equal((await s.rpc("runNow", { id: job.id })).status, "baseline");
  text = "changed";
  const changed = await s.rpc("runNow", { id: job.id });
  assert.equal(changed.status, "changed");
  assert.equal(changed.endReason, "first-verified-change");
  assert.equal(h.state.agentScans[0].enabled, false);
  assert.equal(h.state.agentScans[0].next, null);
  assert.equal((await s.rpc("list")).scans[0].ended, true);
  await assert.rejects(s.rpc("setEnabled", { id: job.id, enabled: true }), /Create a new watch/);
  await assert.rejects(s.rpc("setLimits", { id: job.id, expectedRevision: changed.revision, endAfterChange: false, expiresAt: null }), /Create a new watch/);
});

test("expired watch records an honest terminal receipt without invoking a source", async () => {
  const h = harness(), s = h.make();
  const job = await s.rpc("create", { ...input, expiresAt: new Date(Date.parse("2026-12-02T12:01:00Z")).toISOString() });
  h.advance(61_000);
  const result = await s.tick();
  assert.equal(result.length, 0);
  const view = (await s.rpc("list")).scans[0];
  assert.equal(view.ended, true);
  assert.equal(view.endReason, "time-limit");
  assert.equal(view.lastRun.status, "expired");
  assert.match(view.lastRun.error, /No check was run/);
  assert.equal(h.calls.length, 0);
  assert.equal((await s.rpc("runNow", { id: job.id })).status, "expired");
  await assert.rejects(s.rpc("setEnabled", { id: job.id, enabled: true }), /Create a new watch/);
  await assert.rejects(s.rpc("setLimits", { id: job.id, endAfterChange: false, expiresAt: null }), /Create a new watch/);
});

test("expiry during an active check is terminal and never reports success", async () => {
  let finish; const h = harness({ search: () => new Promise(resolve => { finish = resolve; }) }), s = h.make();
  const job = await s.rpc("create", { ...input, expiresAt: new Date(Date.parse("2026-12-02T12:02:00Z")).toISOString() });
  const pending = s.rpc("runNow", { id: job.id, expectedRevision: job.revision });
  await new Promise(resolve => setImmediate(resolve)); h.advance(121_000); finish({ url: "https://example.com", text: "late" });
  const result = await pending; assert.equal(result.status, "expired"); assert.equal(result.endReason, "time-limit");
  assert.equal(h.state.agentScans[0].enabled, false); assert.equal(h.state.agentScans[0].lastSuccessAt, undefined);
  assert.equal((await s.rpc("runNow", { id: job.id })).status, "expired");
});

test("saving limits preserves the existing next run and rejects stale saves", async () => {
  const h = harness(), s = h.make(); const job = await s.rpc("create", input); const before = (await s.rpc("list")).scans[0];
  const saved = await s.rpc("setLimits", { id: job.id, expectedRevision: before.revision, endAfterChange: true, expiresAt: new Date(Date.parse("2026-12-04T12:00:00Z")).toISOString() });
  assert.equal(saved.nextAt, before.nextAt);
  await assert.rejects(s.rpc("setLimits", { id: job.id, expectedRevision: before.revision, endAfterChange: false, expiresAt: null }), /changed/);
});

test("saving unchanged limits preserves the exact deadline after time passes", async () => {
  const h = harness(), s = h.make();
  const {watchDeadline}=await import("../ui/scan-schedules.js");
  const expiresAt = new Date(h.config.now() + 86400000).toISOString();
  const job = await s.rpc("create", { ...input, expiresAt });
  const before = (await s.rpc("list")).scans[0];
  h.advance(23 * 60 * 60 * 1000);
  const resolve = value => watchDeadline(before.expiresAt, "1", value, h.config.now());
  assert.equal(resolve("0"),null);
  assert.equal(resolve(""),null);
  assert.equal(resolve("2"),new Date(h.config.now()+2*86400000).toISOString());
  assert.throws(()=>resolve("1.5"),/days/);
  const saved = await s.rpc("setLimits", { id: job.id, expectedRevision: before.revision, endAfterChange: !before.endAfterChange, expiresAt:resolve("1") });
  assert.equal(saved.expiresAt, expiresAt);
});

test("finite-watch limits persist and can be cleared explicitly", async () => {
  const h = harness(), s = h.make();
  const job = await s.rpc("create", { ...input, endAfterChange: true, expiresAt: new Date(Date.parse("2026-12-03T12:00:00Z")).toISOString() });
  const saved = (await s.rpc("list")).scans[0];
  assert.equal(saved.endAfterChange, true);
  assert.ok(saved.expiresAt);
  const cleared = await s.rpc("setLimits", { id: job.id, endAfterChange: false, expiresAt: null });
  assert.equal(cleared.endAfterChange, false);
  assert.equal(cleared.expiresAt, null);
  assert.equal(cleared.ended, false);
});

test("stale stop requests cannot cancel a newer scan run", async () => {
  let finish; const h = harness({ search: () => new Promise(resolve => { finish = resolve; }) }), s = h.make();
  const job = await s.rpc("create", input);
  const pending = s.rpc("runNow", { id: job.id, requestId: "scan-stale-stop", expectedRevision: job.revision });
  await new Promise((resolve) => setImmediate(resolve));
  const runId = h.state.agentScans[0].activeRun.runId;
  await s.rpc("stopRun", { id: job.id, runId: "old-run" }); finish({ results: [] });
  const result = await pending;
  assert.equal(result.status, "baseline"); assert.equal(h.state.agentScans[0].lastRun.runId, runId); assert.equal(h.state.agentScans[0].enabled, true);
});

test("a repeated in-flight check stays single and the visible stop targets the active run",async()=>{
  const {activeRun,receiptLines}=await import("../ui/run-details.js");
  let finish, pending=false, readCount=0;
  const h=harness({search:async()=>{readCount++;if(!pending)return {results:[]};return new Promise(done=>{finish=done;});}});
  const s=h.make(), job=await s.rpc("create",input);
  await s.rpc("runNow",{id:job.id,requestId:"original"});
  const first=(await s.rpc("list")).scans[0];
  h.advance(30000);pending=true;
  const started=s.rpc("runNow",{id:job.id,requestId:"again",expectedRevision:first.revision});
  const dup=await s.rpc("runNow",{id:job.id,requestId:"again",expectedRevision:first.revision});
  assert.equal(dup.replayed,true);
  assert.equal(readCount,2);
  const current=(await s.rpc("list")).scans[0];
  assert.notEqual(activeRun(current,true),first.lastRun.runId);
  assert.equal(activeRun(current,true),dup.runId);
  await s.rpc("stopRun",{id:job.id,runId:activeRun(current,true)});
  finish({results:[]});await started;
  const ended=(await s.rpc("list")).scans[0];
  assert.equal(ended.nextAt,first.nextAt);
  assert.equal(ended.lastRun.status,"cancelled");
  assert.match(receiptLines(ended,true).join(" "),/cancelled/);
});

test("run details separate setup, evidence and resource waits", async()=>{
  const {receiptLines}=await import("../ui/run-details.js");
  assert.match(receiptLines({enabled:false},true).join(" "),/Setup incomplete.*sources/);
  const scan={enabled:true,sources:[{url:"https://example.org/feed"}],intervalMinutes:60};
  assert.match(receiptLines(scan,true).join(" "),/open and awake.*Every 60 minutes.*example.org.*No completed check/);
 assert.match(receiptLines({lastRun:{result:"waiting-memory",resourceWait:{reason:"GPU pressure"}}},false).join(" "),/Waiting for graphics memory.*recheck/);
});

test("wake coalesces missed checks and explains one partial result without losing sources",async()=>{
  const {receiptLines}=await import("../ui/run-details.js");
  const h=harness({open:async({url})=>{if(url.includes("/miss")) throw Error("fixture timeout");return {url,title:"ok",text:"ok"};}});
  const s=h.make();await s.rpc("create",{...input,sources:["a","b","miss"].map(x=>({kind:"url",url:"https://example.com/"+x}))});
  h.advance(3600000);await s.tick();
  const job=(await s.rpc("list")).scans[0];
  assert.equal(job.history.length,1);
  assert.equal(job.lastRun.status,"partial");
  assert.equal(job.lastSuccessAt||null,null);
  const lines=receiptLines(job,true).join(" ");
  for(const match of [/2 of 3 sources checked/,/Missed checks/,/failed .*example.com\/miss/])assert.match(lines,match);
});

test("a partial scan cannot consume a first-change signal or advertise checks after expiry",async()=>{
  let changed=false,missing=false;
  const h=harness({open:async({url})=>{
    if(missing && url.endsWith("/b"))throw Error("No response");
    return {url,text:changed && url.endsWith("/a")?"New text":"First text"};
  }});
  const s=h.make();
  const limits={expiresAt:"2026-12-02T12:12:00.000Z",endAfterChange:true};
  const job=await s.rpc("create",{...input,...limits,sources:["a","b"].map(k=>({kind:"url",url:"https://example.org/"+k}))});
  assert.equal(job.nextAt,null);
  const run=()=>s.rpc("runNow",{id:job.id});
  assert.equal((await run()).status,"baseline");
  changed=true;missing=true;
  const partial=await run();
  assert.equal(partial.status,"partial");
  assert.equal(partial.endReason,null);
  missing=false;
  const final=await run();
  assert.equal(final.status,"changed");
  assert.equal(final.endReason,"first-verified-change");
  assert.equal((await run()).replayed,true);
});
