"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getEventListeners } = require("node:events");

test("every live voice pose strip is present, bounded and matches the reviewed build", () => {
  const { inventory } = require("../scripts/build-voice-strips.cjs");
  const images = inventory(require("node:path").join(__dirname, "../ui"));
  assert.deepEqual(images, require("../scripts/voice-strip-hashes.json"));
  assert.equal(new Set(Object.values(images)).size, 100);
});

// Minimal DOM for the real voice panel. The sheet loads but no video is played.
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; }
  className = "";
  children = [];
  dataset = {};
  style = { setProperty(k, v) { this[k] = v; } };
  get isConnected() { return this.tag === "body" || !!this.parent?.isConnected; }
  get lastChild() { return this.children.at(-1); }
  append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
  replaceChildren(...nodes) { for (const n of this.children) n.parent = null; this.children = []; this.append(...nodes); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); this.parent = null; }
  setAttribute(k, v) { this[k === "class" ? "className" : k] = String(v); }
  toggleAttribute(k, on) { if (on) this[k] = ""; else delete this[k]; }
  focus() {}
  getContext() { return { drawImage: (_, ...crop) => { this.crop = crop; } }; }
  querySelectorAll(selector) {
    const [tag, cls] = selector.split(".");
    return this.children.flatMap(n => {
      const match = (!tag || n.tag === tag) && (!cls || n.className.split(" ").includes(cls));
      return [...(match ? [n] : []), ...n.querySelectorAll(selector)];
    });
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
}

test("voice portraits reflect playback without opening another audio session", async t => {
  const { startLiveCall } = await import("../ui/voice-live.js");
  const { avatarPlaybackState } = await import("../ui/avatar-video.js");
  const { PORTRAIT_NAMES } = await import("../ui/agent-portraits-100.js");
  const frames = new Map();
  let id = 0, motion = "normal";
  const body = new Element("body"), media = new EventTarget();
  const storage = { getItem: key => key === "agoragentic.portraitMotion" ? motion : null };
  const win = Object.assign(new EventTarget(), { matchMedia: () => media, localStorage: storage });
  const doc = Object.assign(new EventTarget(), {
    body, createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    createTextNode: textContent => Object.assign(new Element("#text"), { textContent }),
    querySelector: selector => body.querySelector(selector),
  });
  let emitEvent, port, source, captures = 0, released = 0, unsubscribed = 0, ended = 0;
  const capture = () => { captures++; return { getTracks: () => [{ stop() { released++; } }] }; };
  const devices = { getUserMedia: async () => capture() };
  let failMeterConnect = false;
  class AudioContext {
    audioWorklet = { addModule: async () => {} };
    currentTime = 0;
    destination = "speaker";
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createBuffer(_, length, rate) { return { duration: length / rate, getChannelData: () => new Float32Array(length) }; }
    createBufferSource() {
      source = { outputs: [], connect(node) {
        if (failMeterConnect && node !== "speaker") throw Error("tap unavailable");
        this.outputs.push(node);
      }, start() {}, stop() { this.stopped = true; } };
      return source;
    }
    async close() {}
  }
  const globals = {
    window: win, document: doc, localStorage: storage, navigator: { mediaDevices: devices }, AudioContext,
    AudioWorkletNode: class { constructor() { this.port = port = {}; } },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    Image: class { set src(value) { queueMicrotask(() => this.onload?.()); } },
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
    cancelAnimationFrame(key) { frames.delete(key); },
  };
  t.after(() => win.dispatchEvent(new Event("beforeunload")));
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }

  const actions = [];
  const app = {
    voiceLive: async action => { actions.push(action); return { id: "active" }; },
    onVoiceLive(fn) { emitEvent = fn; return () => { unsubscribed++; }; },
  };
  const emit = (type, fields) => emitEvent({ id: "active", type, ...fields });
  function play() { emit("audio", { pcm: new Uint8Array([1, 0, 0, 1]) }); return source; }
  const button = text => body.querySelectorAll("button").find(b => b.textContent === text);
  const stop = () => button("End call").onclick();
  const flush = () => new Promise(resolve => setImmediate(resolve));

  await t.test("all 100 identities switch in place while muted, listening, playing and interrupted", async () => {
    await startLiveCall(app, "c", { avatarSeed: 7, onEnded: () => { ended++; } });
    await startLiveCall(app, "second", { avatarSeed: 50 });
    assert.equal(body.querySelectorAll(".voice-live").length, 1);
    const face = body.querySelector(".voice-portrait");
    const choice = body.querySelector("select.voice-portrait-choice");
    const mute = button("Mute");
    const label = body.querySelector(".voice-state");
    const pose = expected => assert.equal(face.dataset.pose, expected);
    const choose = value => { choice.value = value; choice.onchange({ target: choice }); };
    assert.equal(label.role, "status");
    assert.match(body.querySelector(".voice-note").textContent, /xAI/);
    assert.equal(choice.value, "7");
    assert.equal(face.querySelector("canvas.generated-avatar").dataset.avatarLoop, "7");
    const options = choice.querySelectorAll("option").map(o => o.value);
    assert.equal(options.length, 102);
    assert.equal(PORTRAIT_NAMES.length, 100);
    emit("state", { state: "listening", id: "other" }); pose("idle");
    emit("state", { state: "listening" }); pose("listening");
    emit("assistant_transcript", { delta: "Completed" }); pose("listening");
    for (const [i, species] of PORTRAIT_NAMES.entries()) {
      const id = String(i + 1);
      assert.ok(options.includes(id), species);
      choose(id);
      await flush();
      const canvas = face.querySelector("canvas.generated-avatar");
      assert.equal(canvas.dataset.avatarLoop, id);
      assert.equal(canvas.title, species);
      assert.deepEqual(canvas.crop.slice(0, 4), [(i % 10) * 192, Math.floor(i / 10) * 192, 192, 192]);
      assert.equal(avatarPlaybackState().canvases, 1);
      pose("listening");
      mute.onclick(); pose("muted");
      port.onmessage({ data: { samples: new Float32Array(2400), level: .8 } });
      const audio = play();
      pose("speaking"); assert.match(label.textContent, /muted/i);
      assert.equal(canvas.dataset.avatarLoopState, "working");
      emit("response_done"); pose("speaking");
      audio.onended(); pose("muted");
      assert.equal(canvas.dataset.avatarLoopState, "idle");
      mute.onclick(); pose("listening");
      const interrupted = play();
      emit("speech_started"); pose("listening"); assert.ok(interrupted.stopped);
      assert.equal(face.querySelector("canvas.generated-avatar").dataset.avatarLoop, id);
    }
    const first = play(), second = play();
    choose("owl"); pose("speaking");
    assert.ok(face.querySelector("svg.voice-owl"));
    assert.equal(avatarPlaybackState().canvases, 0);
    choose("orb"); pose("speaking");
    assert.ok(face.querySelector(".voice-orb"));
    assert.equal(face.querySelector("svg.voice-owl"), undefined);
    choose("3"); pose("speaking");
    assert.equal(face.querySelector("canvas.generated-avatar").dataset.avatarLoopState, "working");
    emit("response_done"); first.onended(); pose("speaking"); second.onended(); pose("listening");
    const early = play(); early.onended(); emit("response_done"); pose("listening");
    const old = play(); emit("speech_started");
    const next = play(); emit("response_done"); old.onended(); pose("speaking"); next.onended(); pose("listening");
    const late = play(); emit("error", { message: "Call error" }); emit("response_done"); late.onended();
    pose("error"); assert.equal(label.textContent, "Call error");
    assert.equal(captures, 1);
    assert.deepEqual(actions, ["start"]);
    await stop();
    await flush();
    assert.equal(face.isConnected, false);
    assert.equal(avatarPlaybackState().canvases, 0);
    assert.deepEqual(actions, ["start", "stop"]);
    assert.deepEqual([ended, released, unsubscribed], [1, 1, 1]);
    assert.equal(getEventListeners(doc, "keydown").length, 0);
    emit("state", { state: "listening" }); pose("error");
  });

  await t.test("only output drives the meter and motion changes cancel and restart a single frame", async t => {
    let reads = 0, disconnected = false;
    const analyser = {
      getFloatTimeDomainData(samples) { reads++; samples.fill(.125); },
      disconnect() { disconnected = true; },
    };
    AudioContext.prototype.createAnalyser = () => analyser;
    t.after(() => { delete AudioContext.prototype.createAnalyser; });
    function tick(time) {
      assert.equal(frames.size, 1);
      const [[key, fn]] = frames;
      frames.delete(key);
      fn(time);
    }
    await startLiveCall(app, "c", { avatarSeed: 107 });
    const face = body.querySelector(".voice-portrait");
    assert.equal(face.querySelector("canvas").dataset.avatarLoop, "7");
    emit("state", { state: "listening" });
    port.onmessage({ data: { samples: new Float32Array(128), level: 1 } });
    assert.equal(frames.size, 0);
    const audio = play();
    assert.deepEqual(audio.outputs, ["speaker", analyser]);
    tick(0); tick(16);
    assert.equal(reads, 1);
    assert.equal(Number(face.style["--voice-power"]), .75);
    motion = "off"; win.dispatchEvent(new Event("agoragentic:portrait-motion")); await flush();
    assert.equal(frames.size, 0);
    assert.equal(Number(face.style["--voice-power"]), 0);
    motion = "normal"; win.dispatchEvent(new Event("agoragentic:portrait-motion")); await flush();
    tick(80);
    assert.equal(reads, 2);
    await stop();
    assert.ok(audio.stopped && disconnected);
    assert.equal(frames.size, 0);
  });

  await t.test("only audible playback selects mouth shapes, cancels on cut-off and respects power limits", async t => {
    const { updateAvatarResourceState } = await import("../ui/avatar-video.js");
    const original = globalThis.Image;
    const urls = [];
    let amplitude = 0, peak = 6, available = true;
    Object.defineProperty(globalThis, "Image", { configurable: true, value: class {
      set src(value) {
        urls.push(value);
        this.complete = available;
        this.naturalWidth = 768;
        this.naturalHeight = 192;
      }
    } });
    AudioContext.prototype.sampleRate = 24000;
    AudioContext.prototype.createAnalyser = () => ({
      frequencyBinCount: 256,
      getFloatTimeDomainData(v) { v.fill(amplitude); },
      getFloatFrequencyData(v) { v.fill(-Infinity); v[peak] = -12; },
    });
    t.after(() => {
      Object.defineProperty(globalThis, "Image", { configurable: true, value: original });
      delete AudioContext.prototype.createAnalyser;
      delete AudioContext.prototype.sampleRate;
      updateAvatarResourceState({level:"normal"});
    });
    await startLiveCall(app, "c", { avatarSeed: 7 });
    const face = body.querySelector(".voice-portrait");
    const canvas = () => face.querySelector("canvas");
    const step = ms => {
      assert.equal(frames.size, 1);
      const [[key, fn]] = frames;
      frames.delete(key); fn(ms);
      return canvas().dataset.mouth;
    };
    const pick = body.querySelector("select.voice-portrait-choice");
    emit("state", {state:"listening"});
    port.onmessage({data:{samples:new Float32Array(2400),level:1}});
    assert.equal(urls.length, 0);
    const output = play();
    assert.equal(step(0), "0"); // scheduled, still silent
    amplitude = .1;
    assert.equal(step(60), "1");
    assert.equal(canvas().crop[0], 192);
    assert.equal(avatarPlaybackState().canvases, 0); // no competing video
    peak = 18; assert.equal(step(120), "2");
    peak = 52; assert.equal(step(180), "3");
    amplitude = 0; assert.equal(step(240), "0");
    amplitude = .1;
    pick.value = "24"; pick.onchange();
    assert.equal(step(300), "3");
    assert.deepEqual(urls.map(url => new URL(url).pathname.split("/").at(-1)),
      ["voice-poses-007.webp", "voice-poses-024.webp"]);
    updateAvatarResourceState({level:"critical"}); await flush();
    assert.equal(canvas().dataset.mouth, undefined);
    assert.equal(frames.size, 0);
    updateAvatarResourceState({level:"normal"}); await flush();
    assert.equal(step(360), "3");
    emit("speech_started");
    assert.ok(output.stopped);
    assert.equal(canvas().dataset.avatarLoop, "24");
    assert.equal(frames.size, 0);
    available = false;
    pick.value = "3"; pick.onchange();
    const other = play();
    assert.equal(step(400), undefined); // missing strip falls back to the original local art
    assert.equal(canvas().dataset.avatarLoop, "3");
    other.onended();
    assert.equal(frames.size, 0);
    await stop();
  });

  await t.test("speech follows reply volume through changes and drops the previous syllable on interruption", async t => {
    let amplitude = .003;
    const analyser = {
      getFloatTimeDomainData(samples) { samples.fill(amplitude); },
      disconnect() {},
    };
    AudioContext.prototype.createAnalyser = () => analyser;
    t.after(() => { delete AudioContext.prototype.createAnalyser; });
    await startLiveCall(app, "c", { avatarSeed: 1 });
    const face = body.querySelector(".voice-portrait");
    const choice = body.querySelector("select.voice-portrait-choice");
    const choose = value => { choice.value = value; choice.onchange(); };
    const power = () => Number(face.style["--voice-power"]);
    function sample(ms) {
      assert.equal(frames.size, 1);
      const [[key, fn]] = frames;
      frames.delete(key);
      fn(ms);
      return power();
    }
    choose("owl");
    play();
    assert.equal(sample(0), 0);
    amplitude = .125;
    const attack = sample(50);
    assert.ok(attack > .5 && attack < .75);
    choose("orb");
    const orb = face.querySelector(".voice-orb");
    port.onmessage({ data: { samples: new Float32Array(128), level: 1 } });
    assert.equal(orb.style["--level"], "var(--voice-power)");
    assert.equal(power(), attack);
    amplitude = 0;
    const tail = sample(100);
    assert.ok(tail > .2 && tail < attack);
    assert.equal(sample(700), 0);
    choose("31");
    amplitude = 1;
    assert.equal(sample(1000), 1);
    emit("speech_started");
    assert.equal(power(), 0);
    assert.equal(frames.size, 0);
    amplitude = 0;
    play();
    assert.equal(sample(1001), 0);
    source.onended();
    assert.equal(frames.size, 0);
    assert.equal(face.dataset.pose, "speaking");
    amplitude = .125;
    const continuation = play();
    assert.equal(sample(1002), .75);
    continuation.onended();
    assert.equal(power(), 0);
    assert.equal(frames.size, 0);
    emit("response_done");
    assert.equal(face.dataset.pose, "listening");
    await stop();
    assert.equal(frames.size, 0);
  });

  await t.test("a missing or faulty visual meter never blocks a reply", async t => {
    t.after(() => { delete AudioContext.prototype.createAnalyser; });
    for (const fault of ["create", "connect", "sample"]) {
      AudioContext.prototype.createAnalyser = () => {
        if (fault === "create") throw Error("meter unavailable");
        return { getFloatTimeDomainData() { throw Error("meter stopped"); }, disconnect() {} };
      };
      await startLiveCall(app, "c", { avatarSeed: 2 });
      failMeterConnect = fault === "connect";
      const audio = play();
      failMeterConnect = false;
      assert.equal(audio.outputs[0], "speaker");
      if (fault === "sample") {
        const [[key, fn]] = frames;
        frames.delete(key);
        fn(0);
      }
      assert.equal(frames.size, 0);
      assert.equal(body.querySelector(".voice-portrait").dataset.pose, "speaking");
      emit("response_done"); audio.onended();
      assert.equal(body.querySelector(".voice-portrait").dataset.pose, "listening");
      await stop();
    }
  });

  await t.test("unavailable playback releases the caller without opening a session", async t => {
    const original = globalThis.AudioContext;
    class NoOutput { constructor() { throw Error("No output"); } }
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: NoOutput });
    t.after(() => Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: original }));
    const before = actions.length, notices = [], reasons = [];
    await startLiveCall({ ...app, notify: m => notices.push(m) }, "c", { avatarSeed: 1, onEnded: r => reasons.push(r) });
    assert.deepEqual(reasons, ["failed"]);
    assert.deepEqual(notices, ["No output"]);
    assert.equal(body.querySelector(".voice-live"), undefined);
    assert.equal(actions.length, before);
  });

  await t.test("a failed audio worklet stops the microphone and leaves an error cue", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const original = globalThis.AudioContext;
    const closed = [];
    class FailingWorklet extends AudioContext {
      audioWorklet = { addModule: async () => { throw Error("Audio setup failed"); } };
      async close() { closed.push(this); }
    }
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: FailingWorklet });
    t.after(() => Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: original }));
    const before = captures;
    await startLiveCall(app, "c", { avatarSeed: 100 });
    assert.equal(captures, before + 1);
    assert.equal(released, captures);
    assert.equal(closed.length, 1);
    assert.equal(body.querySelector(".voice-portrait").dataset.pose, "error");
    assert.equal(body.querySelector(".voice-state").textContent, "Audio setup failed");
    t.mock.timers.tick(2500);
    await flush();
    assert.equal(body.querySelector(".voice-live"), undefined);
    assert.equal(closed.length, 2);
  });

  await t.test("unassigned calls default to the orb and stop safely during startup or capture", async () => {
    const before = captures, priorActions = actions.length;
    const pending = Promise.withResolvers();
    const starting = startLiveCall({ ...app, voiceLive: action => action === "start" ? pending.promise : app.voiceLive(action) }, "c");
    assert.ok(body.querySelector(".voice-orb"));
    await stop();
    pending.resolve({ id: "late" });
    await starting;
    assert.equal(captures, before);
    assert.deepEqual(actions.slice(priorActions), ["stop"]);
    const mic = Promise.withResolvers();
    devices.getUserMedia = () => mic.promise;
    const opening = startLiveCall(app, "c", { avatarSeed: 100 });
    await flush();
    await stop();
    mic.resolve(capture());
    await opening;
    assert.equal(released, captures);
    assert.equal(getEventListeners(doc, "keydown").length, 0);
    assert.equal(avatarPlaybackState().canvases, 0);
  });
});
