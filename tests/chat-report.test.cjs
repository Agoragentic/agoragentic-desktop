"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createChatReports } = require("../src/chat-report.cjs");

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-report-"));
  let state = { conversations: [{ id: "chat-1", messages: [
    { role: "assistant", created: "2026-12-12T12:00:00.000Z", content: "Original answer" },
    { role: "assistant", created: "2026-12-12T12:01:00.000Z", kind: "tool-result", content: "Tool result" },
  ] }] };
  const selected = path.join(dir, "review.md"); let shown = null;
  const api = createChatReports({
    readState: select => structuredClone(select(state)),
    updateState: fn => { const next = structuredClone(state); const result = fn(next); state = next; return result; },
    chooseLocation: async () => ({ filePath: selected, canceled: false }),
    showItemInFolder: filePath => { shown = filePath; },
  });
  return { api, dir, selected, state: () => state, shown: () => shown };
}

test("saves an edited plain answer as a new Markdown file and keeps only safe metadata in list", async t => {
  const h = harness(); t.after(() => fs.rmSync(h.dir, { recursive: true, force: true }));
  const saved = await h.api.rpc("saveReport", { id: "chat-1", created: "2026-12-12T12:00:00.000Z", title: "Release review", body: "# Edited\n\nKeep this exact preview." });
  assert.equal(saved.saved, true); assert.equal(saved.fileName, "review.md"); assert.match(saved.reportId, /^report_/);
  assert.equal(fs.readFileSync(h.selected, "utf8"), "# Edited\n\nKeep this exact preview.");
  assert.deepEqual(await h.api.rpc("listReports", { id: "chat-1" }), { reports: [{ reportId: saved.reportId, fileName: "review.md", created: "2026-12-12T12:00:00.000Z" }] });
  assert.equal(JSON.stringify((await h.api.rpc("listReports", { id: "chat-1" }))).includes(h.dir), false);
});

test("requires the original plain answer, refuses overwrite, and reveal is scoped to saved file", async t => {
  const h = harness(); t.after(() => fs.rmSync(h.dir, { recursive: true, force: true }));
  await assert.rejects(h.api.rpc("saveReport", { id: "chat-1", created: "2026-12-12T12:01:00.000Z", title: "x", body: "x" }), /plain assistant/);
  const first = await h.api.rpc("saveReport", { id: "chat-1", created: "2026-12-12T12:00:00.000Z", title: "x", body: "x" });
  await assert.rejects(h.api.rpc("saveReport", { id: "chat-1", created: "2026-12-12T12:00:00.000Z", title: "x", body: "overwrite" }), /EEXIST|exist/i);
  assert.deepEqual(await h.api.rpc("revealReport", { id: "chat-1", reportId: first.reportId }), { revealed: true, fileName: "review.md" });
  assert.equal(h.shown(), h.selected);
  await assert.rejects(h.api.rpc("revealReport", { id: "chat-1", reportId: "report_missing" }), /not found/);
});

test("cancelled picker does not write or persist", async t => {
  const h = harness(); t.after(() => fs.rmSync(h.dir, { recursive: true, force: true }));
  h.api = createChatReports({ readState: select => structuredClone(select(h.state())), updateState: fn => fn(h.state()), chooseLocation: async () => ({ canceled: true }), showItemInFolder: () => assert.fail("must not reveal") });
  assert.deepEqual(await h.api.rpc("saveReport", { id: "chat-1", created: "2026-12-12T12:00:00.000Z", title: "x", body: "x" }), { saved: false });
  assert.equal((await h.api.rpc("listReports", { id: "chat-1" })).reports.length, 0);
});

test("a reviewed report with citations can be located after SQLite closes and reopens",async t=>{
  const {openStore}=require("../src/store.cjs");
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"agora-report-restart-"));
  let store=openStore(dir), revealed;
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const filePath=path.join(dir,"released.md");
  const body="Evidence [release](https://example.org/release)";
  const created=new Date().toISOString();
  store.updateState(s=>{s.conversations=[{id:"c",messages:[{role:"assistant",created,content:body,toolReceipts:[{status:"completed"}]}]}];});
  const make=()=>createChatReports({...store,chooseLocation:async()=>({filePath}),showItemInFolder:x=>{revealed=x;}});
  const args={id:"c",created,body,title:"Release report"};
  const result=await make().save(args);
  await assert.rejects(make().save({...args,body:"Replaced"}),/EEXIST|exist/i);
  store.close(); store=openStore(dir);
  const {reports}=await make().list({id:"c"});
  assert.equal(reports[0].reportId,result.reportId);
  await make().reveal({id:"c",reportId:result.reportId});
  assert.equal(revealed,filePath);
  assert.equal(fs.readFileSync(filePath,"utf8"),body);
  assert(!JSON.stringify(store.getState().conversations).includes("released.md"));
});
