"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createVoiceDictation } = require("../src/voice-dictation.cjs");

function wav(dir, name = "take.wav") {
  const file = path.join(dir, name);
  const bytes = Buffer.alloc(44); bytes.write("RIFF", 0); bytes.write("WAVE", 8); fs.writeFileSync(file, bytes); return file;
}
test("reports an offline Windows backend without claiming network access", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-voice-"));
  const voice = createVoiceDictation({ resources: path.resolve(__dirname, "..", "vendor"), dataDirectory: dir });
  const state = voice.status(); assert.equal(state.backend, process.platform === "win32" ? "windows-speech" : "unavailable"); assert.equal(state.online, false);
});
test("transcribes an isolated PCM WAV through the PowerShell bridge and cleans it up", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-voice-")); const voiceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agora-voice-runtime-"));
  fs.mkdirSync(path.join(voiceRoot, "voice")); fs.writeFileSync(path.join(voiceRoot, "voice", "recognize.ps1"), "fixture"); const scratch = path.join(dir, "voice"); fs.mkdirSync(scratch); const file = wav(scratch);
  const fake = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
  const spawn = (...args) => { fake.spawnArgs = args; setImmediate(() => { fake.stdout.emit("data", Buffer.from('{"text":"hello Agora","confidence":0.91}')); fake.emit("close", 0); }); return fake; };
  const voice = createVoiceDictation({ resources: voiceRoot, dataDirectory: dir, spawn });
  const result = await voice.transcribe({ wavPath: file }); assert.equal(result.text, "hello Agora"); assert.equal(result.backend, "windows-speech"); assert.equal(fs.existsSync(file), false);
  assert.equal(fake.spawnArgs?.[1]?.includes("-WavPath"), true);
});
test("rejects recordings outside the D-drive scratch directory", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-voice-")); const voiceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agora-voice-runtime-")); fs.mkdirSync(path.join(voiceRoot, "voice")); fs.writeFileSync(path.join(voiceRoot, "voice", "recognize.ps1"), "fixture");
  const voice = createVoiceDictation({ resources: voiceRoot, dataDirectory: dir }); await assert.rejects(() => voice.transcribe({ wavPath: path.join(dir, "outside.wav") }), /temporary recording|unavailable/);
});

test("cancellation settles the old job and a later recognition remains independent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-voice-")); const voiceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agora-voice-runtime-"));
  fs.mkdirSync(path.join(voiceRoot, "voice")); fs.writeFileSync(path.join(voiceRoot, "voice", "recognize.ps1"), "fixture");
  const first = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
  const second = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
  let calls = 0;
  const voice = createVoiceDictation({ resources: voiceRoot, dataDirectory: dir, spawn: () => {
    calls += 1;
    if (calls === 1) return first;
    setImmediate(() => { second.stdout.emit("data", Buffer.from('{"text":"second result","confidence":0.8}')); second.emit("close", 0); });
    return second;
  } });
  const oldFile = wav(path.join(dir, "voice"), "old.wav");
  const pending = voice.transcribe({ wavPath: oldFile });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(voice.cancel(), true);
  await assert.rejects(pending, /cancelled/);
  const newFile = wav(path.join(dir, "voice"), "new.wav");
  const result = await voice.transcribe({ wavPath: newFile });
  assert.equal(result.text, "second result");
  first.emit("close", 0);
});

test("times out a hung recognizer and removes its recording", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-voice-")); const voiceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agora-voice-runtime-"));
  fs.mkdirSync(path.join(voiceRoot, "voice")); fs.writeFileSync(path.join(voiceRoot, "voice", "recognize.ps1"), "fixture");
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
  const voice = createVoiceDictation({ resources: voiceRoot, dataDirectory: dir, spawn: () => child });
  const file = wav(path.join(dir, "voice"));
  await assert.rejects(voice.transcribe({ wavPath: file, timeoutMs: 1000 }), /timed out/);
  assert.equal(fs.existsSync(file), false);
});
