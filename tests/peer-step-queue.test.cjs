"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createStepQueue } = require("../peer/step-queue.cjs");

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test("delegated steps persist before acknowledgement, queue around GPU capacity, and resume after restart", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agora-step-"));
  let busy = true;
  const seen = [];
  const run = async payload => { seen.push(payload.id); await wait(5); return "Blackbox result"; };
  const first = createStepQueue({ directory, run, capacity: async () => busy ? {active: 4, waiting: 0} : {active: 0, waiting: 0} });
  const accepted = await first.submit({ id: "step-1", goalId: "goal-1", owner: "peer-a", objective: "Review the bounded milestone." });
  assert.equal(accepted.status, "queued");
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "delegated-steps.json"), "utf8"))[0].status, "queued");
  busy = false;
  await first.pump();
  for (let i = 0; i < 30 && (await first.status("step-1","peer-a")).status !== "completed"; i++) await wait(5);
  assert.equal((await first.status("step-1","peer-a")).text, "Blackbox result");
  const duplicate = await first.submit({ id: "step-1", goalId: "goal-1", owner: "peer-a", objective: "Review the bounded milestone." });
  assert.equal(duplicate.status, "completed");
  assert.deepEqual(seen, ["step-1"]);
  await first.close();
  const second = createStepQueue({ directory, run, capacity: async () => ({active: 0, waiting: 0}) });
  assert.equal((await second.status("step-1","peer-a")).status, "completed");
  await assert.rejects(second.submit({ id: "step-1", goalId: "goal-1", owner: "peer-a", objective: "Changed payload." }), /unavailable/);
  assert.equal(await second.status("step-1", "peer-b"), null);
});

test("delegated step input is bounded and cancellation is durable", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agora-step-"));
  const queue = createStepQueue({ directory, run: async () => "never", capacity: async () => ({active: 4, waiting: 0}) });
  await assert.rejects(queue.submit({id:"x",goalId:"g",owner:"peer",objective:"x".repeat(4001)}), /Invalid delegated step/);
  await queue.submit({id:"cancel",goalId:"g",owner:"peer",objective:"wait"});
  assert.equal((await queue.cancel("cancel", "peer")).status, "cancelled");
  const restored = createStepQueue({ directory, run: async () => "never" });
  assert.equal((await restored.status("cancel", "peer")).status, "cancelled");
});

test("damaged journals remain available for recovery while new work is refused",async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"agora-journal-"));
  const journal=path.join(directory,"delegated-steps.json");
  fs.writeFileSync(journal,"[{");
  const queue=createStepQueue({directory,run:()=>assert.fail("unexpected model call"),capacity:()=>assert.fail("unexpected health probe")});
  await assert.rejects(queue.submit({id:"x",goalId:"g",owner:"p",objective:"review"}),{statusCode:503});
  await assert.rejects(queue.status("x","p"),{statusCode:503});
  assert.equal(fs.readFileSync(journal,"utf8"),"[{");await queue.close();
});

test("continuous shared load yields to waiting callers and then uses an advertised free slot",async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"agora-fair-"));
  const journal=path.join(directory,"delegated-steps.json");
  let load={active:2,waiting:1,active_limit:4};
  let runs=0;
  const options={directory,capacity:async()=>load,run:async()=>{runs++;return "result";},checkMs:999999};
  const first=createStepQueue(options);
  const payload={id:"shared",goalId:"g",owner:"p",objective:"review"};
  await first.submit(payload);await first.pump();await first.close();
  const rows=JSON.parse(fs.readFileSync(journal));rows[0].busyAt=new Date(Date.now()-20000).toISOString();
  fs.writeFileSync(journal,JSON.stringify(rows));
  const queue=createStepQueue(options);await queue.pump();assert.equal(runs,0);
  load={active:4,waiting:0,active_limit:4};await queue.pump();assert.equal(runs,0);
  load={active:2,waiting:0,active_limit:4};await queue.pump();assert.equal(runs,1);
  assert.equal((await queue.status("shared","p")).status,"completed");await queue.close();
});
