"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {createChat} = require("../src/chat.cjs");
const {createChatSchedules} = require("../src/chat-schedules.cjs");
const {createServerExecution} = require("../src/server-execution.cjs");
const {projectWorkOverview} = require("../src/work-overview.cjs");
const {ResourceWaitError} = require("../src/resource-plan.cjs");

function fixture(extra={}) {
  const state={settings:{provider:"library",model:"large"},conversations:[{id:"c",title:"Test",messages:[]}],agentRuntime:"prime",chatSchedules:[{id:"s",lastRun:{result:"running",runId:"same-run"}}]};
  const store={getState:()=>state,updateState:f=>f(state)};
  return {state,chat:createChat({...store,...extra})};
}
test("a blocked server schedule shows the real queue in Work, chat and run details", async () => {
  const { receiptLines, resourceWaitLabel } = await import("../ui/run-details.js");
  for (const [kind, count, code, label] of [
    ["foreground", 1, "foreground-priority", "Waiting for foreground work to finish"],
    ["background", 2, "server-busy", "Waiting for a local server slot"],
  ]) {
    const execution = createServerExecution({
      acquireResourceLease: async () => () => {}, normalizeEndpoint: url => url, gameMode: () => false,
    });
    const { chat, state } = fixture({ beginLocal: execution.begin });
    state.settings = {provider:"server", endpoint:"http://127.0.0.1:1234/v1", model:"fixture"};
    const schedule = state.chatSchedules[0];
    Object.assign(schedule, { enabled:true, conversationId:"c", prompt:"Test" });
    schedule.lastRun.at = new Date().toISOString();
    const leases = [];
    try {
      for (let n = 0; n < count; n++) leases.push(await execution.begin(state.settings, {kind}));
      await assert.rejects(chat("send", {id:"c", text:"Test", scheduled:"s", scheduleRunId:"same-run"}), ResourceWaitError);
      const wait = schedule.lastRun.resourceWait;
      assert.equal(wait.code, code);
      const row = projectWorkOverview(state).groups.find(g => g.id === "active").rows[0];
      assert.equal(row.status, label);
      assert.equal(row.lastActivity.label, label);
      assert.equal(resourceWaitLabel(wait.reason), label, "legacy reason-only receipt");
      assert.equal(resourceWaitLabel("", wait.code), label);
      assert.ok(receiptLines(schedule, false).some(s => s.startsWith(label)));
      assert.equal((await chat("get", {id:"c"})).scheduledWait.code, code);
    } finally { for (const lease of leases) lease.release(); }
  }
  assert.equal(resourceWaitLabel("fresh GPU evidence is unavailable"), "Waiting for a fresh resource check");
  assert.equal(resourceWaitLabel("Game Mode reserves VRAM"), "Waiting for Game Mode headroom");
  assert.equal(resourceWaitLabel("GPU memory is low"), "Waiting for graphics memory");
});

test("managed chat uses admitted config and records actual fallback, releasing once",async()=>{
  let released=0,seen;
  const f=fixture({beginLocal:async()=>({config:{endpoint:"http://127.0.0.1:1/v1",model:"agoragentic-starter"},resourceFallback:{modelLabel:"Qwen 2.5",reason:"GPU memory is in use"},release:()=>released++}),
    engine:{connect:()=>{throw Error("unmanaged connect");}},connectLibrary:()=>{throw Error("unmanaged library");},primeTurn:async input=>{seen=input;return {text:"A bounded answer.",receipts:[{name:"web.search",status:"failed",reason:"Network unavailable"}]};}});
  await f.chat("send",{id:"c",text:"Check a source"});
  assert.equal(seen.model,"agoragentic-starter");assert.equal(released,1);
  const answer=f.state.conversations[0].messages.at(-1);
  assert.equal(answer.model,"agoragentic-starter");assert.equal(answer.resourceFallback.modelLabel,"Qwen 2.5");assert.equal(answer.toolReceipts[0].status,"failed");
});
test("waiting schedule is persisted before inference and cancellation leaves no fake reply",async()=>{
  let entered, finish; const waiting=new Promise(r=>entered=r);
  const f=fixture({beginLocal:async(_s,opts)=>{opts.onWait({reason:"Not enough memory"});entered();await new Promise((resolve,reject)=>{finish=resolve;opts.signal.addEventListener("abort",()=>reject(Object.assign(Error("Cancelled"),{name:"AbortError"})),{once:true});});throw Error("should not load");}});
  const send=f.chat("send",{id:"c",text:"Check chosen sources",scheduled:"s"});
  await waiting;
  assert.equal(f.state.chatSchedules[0].lastRun.result,"waiting-memory");assert.equal(f.state.conversations[0].inFlight.resourceWait.phase,"before-inference");
  await f.chat("cancel",{id:"c"}); await assert.rejects(send,{ name: "AbortError" });
  assert.equal(f.state.conversations[0].messages.length,0);assert.equal(f.state.conversations[0].inFlight,undefined);finish();
});
test("memory-waiting schedule resumes same run after restart, never a running write",async()=>{
  const state={conversations:[{id:"c",messages:[]}],chatSchedules:[{id:"s",conversationId:"c",prompt:"Check status",kind:"interval",intervalMinutes:15,enabled:true,next:1,lastRun:{at:"2026-12-01T00:00:00Z",runId:"persisted",result:"waiting-memory",resourceWait:{phase:"before-inference"}}}]};
  const calls=[];const clock=Date.parse("2026-12-03T00:00:00Z");
  const schedules=createChatSchedules({getState:()=>state,updateState:f=>f(state),now:()=>clock,send:async(...args)=>{calls.push(args);return {status:"verified"};}});
  await schedules.tick();assert.equal(calls.length,1);assert.equal(calls[0][3].runId,"persisted");assert.equal(state.chatSchedules[0].history.length,1);
  await schedules.tick();assert.equal(calls.length,1);
  state.chatSchedules[0].lastRun={result:"running",runId:"write-unknown"};
  createChatSchedules({getState:()=>state,updateState:f=>f(state),now:()=>clock,send:()=>{throw Error("must not replay");}});
  assert.equal(state.chatSchedules[0].lastRun.result,"interrupted");
});
test("cancel reaches ordinary HTTP inference and releases the model turn",async()=>{
  let beginRequest, released=0; const started=new Promise(r=>beginRequest=r);
  const f=fixture({beginLocal:async()=>({config:{endpoint:"http://127.0.0.1:1/v1",model:"test"},release:()=>released++}),
    fetchImpl:async(_url,opts)=>{beginRequest();return new Promise((_resolve,reject)=>opts.signal.addEventListener("abort",()=>reject(Object.assign(Error("Aborted"),{name:"AbortError"})),{once:true}));}});
  const pending=f.chat("send",{id:"c",text:"A normal reply"});await started;
  await f.chat("cancel",{id:"c"});await assert.rejects(pending,/cancelled/);
  assert.equal(released,1);assert.equal(f.state.conversations[0].messages.length,0);
});
