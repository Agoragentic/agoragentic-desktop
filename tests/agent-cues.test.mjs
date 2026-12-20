import { test } from "node:test";
import assert from "node:assert/strict";
import { roomCue, trackCompletions, voiceCue } from "../ui/agent-cues.mjs";
import { createAvatarLoopController } from "../ui/avatar-video.js";

const row = (status, override) => ({ key: "g1", agentId: "scout", type: "Room goal", status, ...override });

test("only a matching active row becoming Completed nods once", () => {
  for (const from of ["Working", "Sending"]) {
    const update = trackCompletions();
    const done = row("Completed");
    assert.equal(update([row(from)]).size, 0);
    assert.deepEqual([...update([done])], [done]);
    assert.equal(update([row("Completed")]).size, 0);
  }
});

test("an inactive state is not evidence of completion", () => {
  for (const status of ["Needs approval","Declined","Cancelled","Interrupted","Failed","Source changed",
    "Skipped","Waiting for memory","Delivery unconfirmed","Stopping","Stopped","Queued","Pending",null,"__proto__"]) {
    const update = trackCompletions();
    update([row("Working")]);
    assert.equal(update([row(status)]).size, 0, status);
    assert.equal(update([row("Completed")]).size, 0, status);
  }
});

test("history, remounts, gaps, identity changes and duplicate rows stay still", () => {
  const work = row("Working"), done = row("Completed");
  for (const before of [[], [work, work], ...[{key:"g2"},{agentId:"other"},{type:"Skill"},{agentId:null}].map(x=>[row("Working",x)])]) {
    const update = trackCompletions();
    update(before);
    assert.equal(update([done]).size, 0);
  }
  const update = trackCompletions();
  update([work]);
  assert.equal(trackCompletions()([done]).size, 0);
  assert.equal(update([done, done]).size, 0);
  update([work]); update([]);
  assert.equal(update([done]).size, 0);
});

test("review, uncertainty and waiting remain distinct and free text is inert", () => {
  assert.equal(roomCue("Delivery unconfirmed"), "uncertain");
  assert.equal(roomCue("Needs approval"), "review");
  assert.equal(roomCue("Waiting for a fresh resource check"), "waiting");
  assert.equal(roomCue("Completed — approve now"), "idle");
  assert.equal(roomCue("Failed"), "error");
  assert.equal(roomCue("Declined"), "stopped");
});

test("microphone and output states stay independent", () => {
  assert.equal(voiceCue("listening", true).pose, "muted");
  assert.equal(voiceCue("speaking", true).pose, "speaking");
  assert.match(voiceCue("speaking", true).label, /muted/);
  assert.equal(voiceCue("error", true).pose, "error");
  assert.equal(voiceCue("unexpected", false).pose, "idle");
});

test("an optional face shares motion limits, survives wake and releases its subscription", async () => {
  const doc = new EventTarget(), win = new EventTarget(), media = new EventTarget();
  let still, setting = "normal";
  const ctl = createAvatarLoopController({ document:doc, window:win, mediaQuery:media,
    storage:{ getItem:()=>setting }, createVideo(){assert.fail("a gesture must not create video");} });
  const release = ctl.observeGestures({toggleAttribute(name,flag){assert.equal(name,"data-still");still=flag;}});
  try {
    assert.equal(still,false);
    for (const level of ["constrained","critical"]) {
      ctl.setResourceState({level}); await Promise.resolve(); assert.equal(still,true);
    }
    ctl.setResourceState({level:"normal"}); await Promise.resolve(); assert.equal(still,false);
    for (const state of [{gameMode:{active:true}},{away:true},{smart:true,onBattery:true}]) {
      ctl.setModelState(state); await Promise.resolve(); assert.equal(still,true);
    }
    ctl.setModelState({}); await Promise.resolve(); assert.equal(still,false);
    doc.hidden=true; doc.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); assert.equal(still,true);
    doc.hidden=false; media.matches=true; media.dispatchEvent(new Event("change")); await Promise.resolve(); assert.equal(still,true);
    media.matches=false; setting="off"; win.dispatchEvent(new Event("agoragentic:portrait-motion")); await Promise.resolve(); assert.equal(still,true);
    setting="normal"; win.dispatchEvent(new Event("agoragentic:portrait-motion")); await Promise.resolve(); assert.equal(still,false);
    release(); ctl.setResourcePaused(true); await Promise.resolve();
    assert.equal(still,false);
    assert.equal(ctl.allowGesture(),false);
    assert.equal(ctl.snapshot().streams,0);
  } finally { ctl.dispose(); }
});
