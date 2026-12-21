"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createHash } = require("node:crypto");
const { createLocalSpeech, CATALOG, wavSamples, segments, tidy } = require("../src/local-speech.cjs");

function wav(samples, rate = 16000, channels = 1) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(v * 32767), i * 2));
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2 * channels, 28); h.writeUInt16LE(2 * channels, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
const sha = (b) => createHash("sha256").update(b).digest("hex");
function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speech-"));
  let state = {};
  const store = { getState: () => state, updateState: (fn) => { fn(state); } };
  return { dir, store, get state() { return state; } };
}
const until = async (fn) => { for (let i = 0; i < 200; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw Error("timed out"); };

test("the catalog pins both of Linger's models with checksums", () => {
  assert.deepEqual(CATALOG.map((m) => m.id), ["sensevoice-small", "whisper-large-v3-turbo"]);
  for (const m of CATALOG) {
    assert.match(m.revision, /^[0-9a-f]{40}$/);
    for (const f of m.files) assert.match(f.sha256, /^[0-9a-f]{64}$/);
  }
  assert.equal(CATALOG[0].needsLicense, true);
});

test("WAV audio becomes 16 kHz mono samples", () => {
  const mono = wavSamples(wav([0.5, -0.5, 0.25]));
  assert.equal(mono.length, 3);
  assert.ok(Math.abs(mono[0] - 0.5) < 0.001);
  const stereo = wavSamples(wav([0.5, 0.1, -0.5, -0.1], 16000, 2));
  assert.equal(stereo.length, 2);
  assert.ok(Math.abs(stereo[0] - 0.3) < 0.001);
  assert.equal(wavSamples(wav(new Array(8000).fill(0.1), 8000)).length, 16000);
  assert.throws(() => wavSamples(Buffer.from("not audio at all, definitely not a wav file here")), /WAV/);
});

test("long audio is cut at pauses, and silent stretches are skipped", () => {
  const rate = 16000, s = new Float32Array(40 * rate);
  for (let i = 0; i < s.length; i++) s[i] = 0.3 * Math.sin(i / 5);
  s.fill(0, 20 * rate, 20 * rate + rate / 2);
  const parts = segments(s);
  assert.equal(parts.length, 2);
  assert.ok(Math.abs(parts[0].length / rate - 20.25) < 0.1, String(parts[0].length / rate));
  assert.ok(Math.abs(parts[0].length + parts[1].length - s.length) < rate);
  const short = segments(s, { max: 12 * rate });
  assert.ok(short.every((p) => p.length <= 12 * rate) && short.length >= 4);
  const quiet = new Float32Array(30 * rate);
  for (let i = 0; i < 5 * rate; i++) quiet[i] = 0.3 * Math.sin(i / 5);
  assert.equal(segments(quiet, { max: 12 * rate }).length, 1);
  assert.equal(segments(new Float32Array(rate)).length, 0);
});

test("SenseVoice tags are removed", () => {
  assert.equal(tidy("<|en|><|NEUTRAL|><|Speech|> hello   world"), "hello world");
  assert.equal(tidy(" . "), "");
  assert.equal(tidy("开饭。"), "开饭。");
});

// A verified download commits each file separately. Wait for a terminal state
// even on slow disks, and surface a failed checksum immediately.
async function expectDownload(ls, expected) {
  const deadline = performance.now() + 30_000;
  for (;;) {
    const [model] = (await ls.rpc("snapshot")).models;
    if (model.state !== "downloading") {
      assert.equal(model.state, expected, model.error || undefined);
      return;
    }
    if (performance.now() >= deadline) assert.fail("Speech download stalled during " + model.download?.phase);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}


function fakeFetch(bodies) {
  const calls = [];
  const f = async (url) => { calls.push(String(url)); const name = String(url).split("/").pop().split("?")[0]; return new Response(bodies[name]); };
  f.calls = calls;
  return f;
}
const tinyCatalog = (files, extra = {}) => [{ id: "tiny", engine: "sensevoice", name: "Tiny", quality: "fast", description: "d", languages: ["en"], languageCount: 1, ramBytes: 1, license: "MIT", licenseUrl: "https://example.com", needsLicense: false, repo: "a/b", revision: "0".repeat(40), files, sizeBytes: files.reduce((n, f) => n + f.bytes, 0), ...extra }];

test("downloads are verified and the first model becomes the one in use", async () => {
  const t = setup();
  const model = Buffer.from("model-bytes"), tokens = Buffer.from("tokens");
  const fetchImpl = fakeFetch({ "m.onnx": model, "t.txt": tokens });
  const ls = createLocalSpeech({ dataDirectory: t.dir, ...t.store, fetchImpl, catalog: tinyCatalog([{ role: "model", file: "m.onnx", bytes: model.length, sha256: sha(model) }, { role: "tokens", file: "t.txt", bytes: tokens.length, sha256: sha(tokens) }]) });
  const s = await ls.rpc("download", { id: "tiny" });
  assert.equal(s.models[0].state, "downloading");
  await expectDownload(ls, "idle");
  assert.ok(fetchImpl.calls[0].startsWith("https://huggingface.co/a/b/resolve/" + "0".repeat(40) + "/m.onnx"));
  assert.equal(ls.active(), "tiny");
  assert.equal(fs.readFileSync(path.join(t.dir, "speech-models", "tiny", "m.onnx"), "utf8"), "model-bytes");
  const removed = await ls.rpc("remove", { id: "tiny" });
  assert.equal(removed.models[0].state, "absent");
  assert.equal(removed.active, null);
  assert.equal(fs.existsSync(path.join(t.dir, "speech-models", "tiny")), false);
});

test("a checksum mismatch fails the download and a custom license must be accepted", async () => {
  const t = setup();
  const body = Buffer.from("tampered");
  const ls = createLocalSpeech({ dataDirectory: t.dir, ...t.store, fetchImpl: fakeFetch({ "m.onnx": body }), catalog: tinyCatalog([{ role: "model", file: "m.onnx", bytes: body.length, sha256: "f".repeat(64) }]) });
  await ls.rpc("download", { id: "tiny" });
  await expectDownload(ls, "failed");
  assert.match((await ls.rpc("snapshot")).models[0].error, /checksum/);
  assert.equal(ls.active(), null);
  const licensed = createLocalSpeech({ dataDirectory: t.dir, ...t.store, fetchImpl: fakeFetch({}), catalog: tinyCatalog([{ role: "model", file: "m.onnx", bytes: 1, sha256: "f".repeat(64) }], { needsLicense: true }) });
  await assert.rejects(licensed.rpc("download", { id: "tiny" }), /license/);
});

test("transcription runs in the worker, joins segments and unloads when idle", async () => {
  const t = setup();
  const model = Buffer.from("m"), tokens = Buffer.from("t");
  const dir = path.join(t.dir, "speech-models", "tiny"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "m.onnx"), model); fs.writeFileSync(path.join(dir, "t.txt"), tokens);
  t.state.localSpeech = { installed: { tiny: { at: "x" } }, active: "tiny", language: "en", keepLoadedSeconds: 0 };
  const seen = [];
  let terminated = 0;
  class FakeWorker extends EventEmitter {
    postMessage(msg) {
      seen.push(msg.type === "run" ? { type: "run", length: msg.samples.length } : msg);
      setImmediate(() => this.emit("message", msg.type === "load" ? { id: msg.id, ok: true } : { id: msg.id, text: "<|en|> part " + seen.filter((x) => x.type === "run").length, lang: "en" }));
    }
    terminate() { terminated++; return Promise.resolve(); }
  }
  const ls = createLocalSpeech({ dataDirectory: t.dir, ...t.store, WorkerImpl: FakeWorker, threads: 2, catalog: tinyCatalog([{ role: "model", file: "m.onnx", bytes: 1, sha256: sha(model) }, { role: "tokens", file: "t.txt", bytes: 1, sha256: sha(tokens) }]) });
  const file = path.join(t.dir, "a.wav");
  fs.writeFileSync(file, wav(new Array(16000 * 35).fill(0.2)));
  const r = await ls.transcribeFile(file);
  assert.equal(r.text, "part 1 part 2 part 3");
  assert.equal(r.model, "tiny");
  assert.equal(seen[0].type, "load");
  assert.equal(seen[0].language, "en");
  assert.deepEqual(Object.keys(seen[0].files).sort(), ["model", "tokens"]);
  await until(() => terminated === 1);
  assert.equal((await ls.rpc("snapshot")).runtime.state, "stopped");
  await assert.rejects(ls.rpc("configure", { language: "xx" }), /language/);
});
