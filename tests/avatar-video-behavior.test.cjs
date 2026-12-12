"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
let create;
test.before(async () => { ({ createAvatarLoopController: create } = await import("../ui/avatar-video.js")); });
function target(extra = {}) {
  const listeners = new Map();
  return Object.assign({ addEventListener(n, f) { if (!listeners.has(n)) listeners.set(n, new Set()); listeners.get(n).add(f); },
    removeEventListener(n, f) { listeners.get(n)?.delete(f); },
    emit(n, value = {}) { for (const f of listeners.get(n) || []) f(value); } }, extra);
}
function harness({ raf = false, deferred = false, initialModelState = null } = {}) {
  const doc = target({ hidden: false }), win = target(), media = target({ matches: false }), connection = target({ saveData: false });
  const jobs = [], videos = [], rafs = new Map(); let visibility, mutation, sequence = 0, mode = "normal", unobserved = 0;
  const env = { document: doc, window: win, mediaQuery: media, connection, initialModelState,
    storage: { getItem: () => mode }, enqueue: f => jobs.push(f),
    requestFrame: f => { const n = ++sequence; rafs.set(n, f); return n; }, cancelFrame: n => rafs.delete(n),
    observeIntersection(f) { visibility = f; return { observe() {}, unobserve() { unobserved++; }, disconnect() {} }; },
    observeMutation(f) { mutation = f; return { disconnect() {} }; },
    createVideo() {
      const v = target({ src: "", playCount: 0, loadCount: 0, paused: true, callbacks: new Map(),
        setAttribute() {}, removeAttribute() { this.src = ""; }, pause() { this.paused = true; }, load() { this.loadCount++; },
        play() { this.playCount++; this.paused = false; return deferred ? new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject; }) : Promise.resolve(); },
        tick() { const entries = [...this.callbacks.entries()]; for (const [id, fn] of entries) { this.callbacks.delete(id); fn(); } },
      });
      if (!raf) { v.requestVideoFrameCallback = fn => { const n = ++sequence; v.callbacks.set(n, fn); return n; }; v.cancelVideoFrameCallback = n => v.callbacks.delete(n); }
      videos.push(v); return v;
    },
  };
  const controller = create(env);
  const flush = async () => { for (let n = 0; n < 12; n++) { while (jobs.length) jobs.shift()(); await Promise.resolve(); } };
  const canvas = () => ({ isConnected: true, width: 192, height: 192, draws: 0, stills: 0, getContext() { return { drawImage: () => this.draws++ }; } });
  const add = (id = 3, variant = "idle") => { const c = canvas(); const handle = controller.attach(c, id, variant, () => c.stills++); return { c, handle }; };
  return { controller, videos, doc, win, media, connection, jobs, rafs, flush, add,
    visible(list, on = true) { visibility(list.map(c => ({ target: c, isIntersecting: on, intersectionRatio: on ? 1 : 0 }))); },
    mutate() { mutation(); }, one() { jobs.shift()?.(); }, unobserved: () => unobserved,
    mode(value) { mode = value; win.emit("agoragentic:portrait-motion"); },
    smart(value) { win.emit("agoragentic:model-state", { detail: { smart: true, onBattery: value } }); },
  };
}
test("minimize pauses even without Smart, restore respects Game Mode and memory pressure", async () => {
  const h = harness(), a = h.add(3, "working");
  h.visible([a.c]); await h.flush();
  assert.equal(h.controller.snapshot().streams, 1);
  for (const [away, active, level, expected] of [
    [true, false, "normal", 0], [false, false, "normal", 1],
    [false, true, "normal", 0], [false, false, "constrained", 0],
    [false, false, "normal", 1],
  ]) {
    h.controller.setModelState({ smart: false, away, gameMode: { active }, resource: { level } });
    await h.flush();
    assert.equal(h.controller.snapshot().streams, expected);
  }
  h.controller.dispose();
});
test("restore restarts only stalled decoders once and cancels recovery under renewed pressure", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness(), a = h.add(3), b = h.add(8);
  h.visible([a.c,b.c]); await h.flush();
  h.controller.setModelState({ away: true }); await h.flush();
  h.controller.setModelState({ away: false }); await h.flush();
  const stalled = h.videos[2], playing = h.videos[3];
  playing.tick(); playing.tick();
  t.mock.timers.tick(1500); await h.flush();
  assert.equal(stalled.src, "");
  assert.equal(playing.playCount, 1);
  assert.ok(playing.src);
  assert.equal(h.videos.length, 5);
  t.mock.timers.tick(20000); await h.flush();
  assert.equal(h.videos.length, 5);
  h.videos[4].tick(); assert.equal(a.c.draws, 1);
  h.controller.setModelState({ away: true }); await h.flush();
  h.controller.setModelState({ away: false }); await h.flush();
  h.controller.setResourceState({ level: "critical" }); await h.flush();
  t.mock.timers.tick(3000); await h.flush();
  assert.equal(h.controller.snapshot().streams, 0);
  assert.equal(h.videos.length, 7);
  h.controller.dispose();
});
test("concurrent startup errors share a bounded retry and never restart healthy videos", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness({deferred:true}), items = [3,8,9,24].map(id => h.add(id));
  h.visible(items.map(i => i.c)); await h.flush();
  const [one,two,three,healthy] = h.videos;
  const original = one.src;
  one.reject(Error("interrupted")); two.emit("error"); three.reject(Error("interrupted")); healthy.resolve();
  await h.flush(); healthy.tick();
  t.mock.timers.tick(499); await h.flush();
  assert.equal(h.videos.length,4);
  t.mock.timers.tick(1); await h.flush();
  assert.equal(h.videos.length,7);
  assert.notEqual(h.videos[4].src,original);
  assert.equal(healthy.playCount,1);
  h.videos[4].resolve(); h.videos[5].resolve(); h.videos[6].emit("error");
  await h.flush(); h.videos[4].tick(); h.videos[5].tick(); healthy.tick();
  assert.deepEqual(items.map(x=>x.c.draws),[1,1,0,2]);
  t.mock.timers.tick(60000); await h.flush();
  assert.equal(h.videos.length,7);
  assert.deepEqual(h.controller.snapshot().failed,["9:idle"]);
  h.controller.dispose();
});
test("native restore retries interrupted plays once, preserving earlier media failures", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness({ deferred: true }), a = h.add(3), b = h.add(8), broken = h.add(9);
  h.visible([a.c, b.c, broken.c]); await h.flush();
  h.videos[2].emit("error"); await h.flush();
  t.mock.timers.tick(500); await h.flush();
  h.videos[3].emit("error"); await h.flush();
  assert.deepEqual(h.controller.snapshot().failed, ["9:idle"]);
  h.doc.hidden = true; h.doc.emit("visibilitychange"); await h.flush();
  h.doc.hidden = false; h.doc.emit("visibilitychange"); await h.flush();
  h.videos[4].reject(Error("interrupted")); h.videos[5].emit("error"); await h.flush();
  assert.equal(h.controller.snapshot().streams, 0);
  t.mock.timers.tick(1499); await h.flush();
  assert.equal(h.videos.length, 6);
  t.mock.timers.tick(1); await h.flush();
  assert.deepEqual(h.controller.snapshot().failed, ["9:idle"]);
  assert.equal(h.controller.snapshot().streams, 2);
  h.videos[6].resolve(); h.videos[7].reject(Error("persistent")); await h.flush();
  h.videos[6].tick(); assert.equal(a.c.draws, 1);
  t.mock.timers.tick(60000); await h.flush();
  assert.equal(h.videos.length, 8, "a second failure must not cause another retry");
  assert.equal(h.controller.snapshot().streams, 1);
  h.controller.dispose();
});
test("a late restore failure retries only the affected portrait with a fresh local request", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness(), a = h.add(3), b = h.add(8);
  h.visible([a.c, b.c]); await h.flush();
  for (const v of h.videos) v.tick();
  h.controller.setModelState({ away: true }); await h.flush();
  h.controller.setModelState({ away: false }); await h.flush();
  const [affected, healthy] = h.videos.slice(2);
  for (const v of [affected, healthy]) { v.tick(); v.tick(); }
  t.mock.timers.tick(1600); await h.flush();
  const previous = new URL(affected.src);
  affected.error = { code: 3, message: "ignored" };
  affected.emit("error"); await h.flush();
  assert.equal(h.controller.snapshot().streams, 1);
  t.mock.timers.tick(600); await h.flush();
  assert.equal(h.videos.length, 5);
  const retry = h.videos[4], url = new URL(retry.src);
  assert.equal(url.pathname, previous.pathname);
  assert.notEqual(url.href, previous.href);
  assert.equal(healthy.playCount, 1);
  assert.ok(healthy.src);
  assert.deepEqual(h.controller.snapshot().failed, []);
  retry.tick(); retry.tick();
  assert.equal(a.c.draws, 5);
  retry.emit("error"); await h.flush();
  t.mock.timers.tick(60000); await h.flush();
  assert.equal(h.videos.length, 5, "one retry per portrait per wake");
  h.controller.setModelState({ away: true }); await h.flush();
  h.controller.setModelState({ away: false }); await h.flush();
  assert.equal(h.controller.snapshot().streams, 2, "a proven clip must recover on a later wake");
  h.controller.dispose();
});
test("a second pause cancels all late retries and stale decoders cannot poison the next restore", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness({deferred:true}), items = [3,8,9,24].map(id => h.add(id));
  h.visible(items.map(i => i.c)); await h.flush();
  for (const v of h.videos) v.resolve();
  await h.flush();
  for (const v of h.videos) v.tick();
  h.doc.hidden = true; h.doc.emit("visibilitychange"); await h.flush();
  h.doc.hidden = false; h.doc.emit("visibilitychange"); await h.flush();
  const stalled = h.videos.slice(4);
  t.mock.timers.tick(1500); await h.flush();
  for (const v of h.videos.slice(8)) v.reject(Error("interrupted after check"));
  await h.flush();
  assert.equal(h.controller.snapshot().streams, 0);
  h.controller.setResourcePaused(true); await h.flush();
  t.mock.timers.tick(10000); await h.flush();
  assert.equal(h.videos.length, 12);
  h.controller.setResourcePaused(false); await h.flush();
  for (const v of stalled) v.reject(Error("stale"));
  await h.flush();
  assert.equal(h.controller.snapshot().streams, 4);
  assert.deepEqual(h.controller.snapshot().failed, []);
  h.controller.dispose();
});
test("late recovery expires and an unrelated error cannot restart playback", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness(), a = h.add();
  h.visible([a.c]); await h.flush();
  h.controller.setResourcePaused(true); await h.flush();
  h.controller.setResourcePaused(false); await h.flush();
  const playing = h.videos[1];
  playing.tick(); playing.tick();
  t.mock.timers.tick(5001); await h.flush();
  playing.emit("error"); await h.flush();
  t.mock.timers.tick(10000); await h.flush();
  assert.equal(h.videos.length,2);
  assert.deepEqual(h.controller.snapshot().failed, ["3:idle"]);
  h.controller.dispose();
});
test("same portrait shares exactly one play request and one frame callback", async () => {
  const h = harness(), a = h.add(), b = h.add();
  h.visible([a.c, b.c]); await h.flush();
  const v = h.videos[0];
  assert.equal(h.videos.length, 1); assert.equal(v.playCount, 1); assert.equal(v.callbacks.size, 1);
  for (let i = 0; i < 4; i++) { a.handle.setVariant("idle"); h.visible([a.c, b.c]); await h.flush(); v.tick(); assert.equal(v.callbacks.size, 1); }
  assert.equal(a.c.draws, 4); assert.equal(b.c.draws, 4); assert.equal(v.playCount, 1);
  h.controller.dispose(); assert.equal(v.callbacks.size, 0); assert.equal(v.src, ""); assert.equal(a.c.stills, 1);
});
test("initial smart battery/away state is applied before lazy controller creation", async () => {
  const h = harness({ initialModelState: { smart: true, onBattery: true, away: false } });
  const a = h.add(); h.visible([a.c]); await h.flush();
  assert.equal(h.videos.length, 0, "initial smart snapshot must prevent decoder creation");
  h.controller.setModelState({ smart: true, onBattery: false, away: false }); await h.flush();
  assert.equal(h.videos.length, 1, "clearing the initial condition resumes visible playback");
  h.controller.dispose();
});
test("six decoder ceiling admits working portraits and retries waiters when slots free", async () => {
  const h = harness(), idle = [3, 8, 9, 24, 31, 55].map(id => h.add(id)), work = h.add(3, "working"), duplicate = h.add(3, "working");
  h.visible([...idle, work, duplicate].map(x => x.c)); await h.flush();
  assert.equal(h.controller.snapshot().streams, 6); assert.equal(h.videos.length, 6);
  assert.ok(h.controller.snapshot().keys.includes("3:working")); assert.ok(!h.controller.snapshot().keys.includes("55:idle"));
  work.handle.release(); duplicate.handle.release(); await h.flush();
  assert.equal(h.controller.snapshot().streams, 6); assert.ok(h.controller.snapshot().keys.includes("55:idle"));
  h.controller.dispose(); assert.ok(h.videos.every(v => v.paused && v.src === ""));
});
test("memory pressure pauses optional video and recovery respects independent pause reasons", async () => {
  const h=harness({initialModelState:{smart:false,resource:{level:'critical'}}}), a=h.add();
  h.visible([a.c]); await h.flush(); assert.equal(h.videos.length,0);
  h.controller.setResourceState({level:'normal'}); await h.flush(); assert.equal(h.controller.snapshot().streams,1);
  h.controller.setResourceState({level:'constrained'}); await h.flush(); assert.equal(h.controller.snapshot().streams,0);
  h.mode('off'); h.controller.setResourceState({level:'normal'}); await h.flush(); assert.equal(h.controller.snapshot().streams,0);
  h.mode('normal'); h.controller.setResourcePaused(true); h.controller.setModelState({smart:false,resource:{level:'normal'}});
  await h.flush(); assert.equal(h.controller.snapshot().streams,0);
  h.controller.setResourcePaused(false); await h.flush(); assert.equal(h.controller.snapshot().streams,1);
  h.controller.dispose();
});
test("offscreen and DOM removal release decoders; re-entry starts a new bounded stream", async () => {
  const h = harness(), a = h.add(); h.visible([a.c]); await h.flush(); h.videos[0].tick();
  h.visible([a.c], false); await h.flush();
  assert.equal(h.controller.snapshot().streams, 0); assert.equal(a.c.stills, 1); assert.equal(h.videos[0].src, "");
  h.visible([a.c]); await h.flush(); assert.equal(h.controller.snapshot().streams, 1);
  a.c.isConnected = false; h.mutate(); await h.flush();
  assert.equal(h.controller.snapshot().streams, 0); assert.equal(h.controller.snapshot().canvases, 0); assert.equal(h.unobserved(), 1);
  h.controller.dispose();
});
test("pause between allocation and queued play resumes the same decoder exactly once", async () => {
  const h = harness(), a = h.add(); h.visible([a.c]); h.one(); // Reconcile allocates, play is still queued.
  assert.equal(h.videos.length, 1); assert.equal(h.videos[0].playCount, 0);
  h.doc.hidden = true; h.one(); assert.equal(h.videos[0].playCount, 0);
  h.doc.hidden = false; h.doc.emit("visibilitychange"); await h.flush();
  assert.equal(h.videos.length, 1); assert.equal(h.videos[0].playCount, 1); assert.equal(h.videos[0].callbacks.size, 1);
  h.controller.dispose();
});
test("variant changes and disposal ignore stale play resolution, rejection and frames", async () => {
  const h = harness({ deferred: true }), a = h.add(); h.visible([a.c]); await h.flush();
  const idle = h.videos[0]; a.handle.setVariant("working"); await h.flush(); const work = h.videos[1];
  idle.resolve(); await h.flush(); assert.equal(idle.callbacks.size, 0);
  a.handle.setVariant("idle"); await h.flush(); const nextIdle = h.videos[2];
  work.reject(Error("late")); await h.flush(); assert.deepEqual(h.controller.snapshot().failed, []);
  nextIdle.resolve(); await h.flush(); const stale = [...nextIdle.callbacks.values()][0];
  a.handle.release(); await h.flush(); stale(); assert.equal(a.c.draws, 0); assert.equal(nextIdle.callbacks.size, 0);
  h.controller.dispose();
});
test("hidden, smart, resource, reduced-motion and Off reasons cannot override one another", async () => {
  const h = harness(), a = h.add(); h.visible([a.c]); await h.flush(); h.videos[0].tick();
  h.smart(true); await h.flush(); assert.equal(h.controller.snapshot().streams, 0); assert.equal(a.c.stills, 1);
  h.doc.hidden = true; h.doc.emit("visibilitychange"); h.smart(false); await h.flush(); assert.equal(h.controller.snapshot().streams, 0);
  h.doc.hidden = false; h.doc.emit("visibilitychange"); await h.flush(); assert.equal(h.controller.snapshot().streams, 1);
  h.mode("off"); h.media.matches = true; h.media.emit("change"); await h.flush();
  h.media.matches = false; h.media.emit("change"); await h.flush(); assert.equal(h.controller.snapshot().streams, 0, "OS setting must not override Off");
  h.controller.setResourcePaused(true); h.mode("normal"); await h.flush(); assert.equal(h.controller.snapshot().streams, 0);
  h.controller.setResourcePaused(false); await h.flush(); assert.equal(h.controller.snapshot().streams, 1);
  h.connection.saveData = true; h.connection.emit("change"); await h.flush(); assert.equal(h.controller.snapshot().streams, 0);
  h.controller.dispose();
});
test("media and play failures restore static artwork and never retry in a loop", async () => {
  const h = harness(), a = h.add(); h.visible([a.c]); await h.flush(); h.videos[0].tick(); h.videos[0].emit("error"); await h.flush();
  assert.equal(h.controller.snapshot().streams, 0); assert.equal(a.c.stills, 1); assert.deepEqual(h.controller.snapshot().failed, ["3:idle"]);
  h.visible([a.c]); h.mode("normal"); await h.flush(); assert.equal(h.videos.length, 1);
  h.controller.dispose();
  const j = harness({ deferred: true }), b = j.add(); j.visible([b.c]); await j.flush(); j.videos[0].reject(Error("not allowed")); await j.flush();
  assert.equal(j.controller.snapshot().streams, 0); assert.equal(j.videos.length, 1); j.controller.dispose();
});
test("RAF fallback cancellation removes its pending callback", async () => {
  const h = harness({ raf: true }), a = h.add(); h.visible([a.c]); await h.flush();
  assert.equal(h.rafs.size, 1); h.visible([a.c], false); await h.flush(); assert.equal(h.rafs.size, 0); h.controller.dispose();
});
test("unavailable identities stay on the original portrait with no media request", async () => {
  const h = harness(); assert.equal(h.controller.attach(h.add().c, 999), null); await h.flush(); assert.equal(h.videos.length, 0); h.controller.dispose();
});
