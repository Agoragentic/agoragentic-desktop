"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createVoiceLive } = require("../src/voice-live.cjs");
const { voiceConversationContext } = require("../src/voice-context.cjs");

class FakeSocket {
  static last;
  constructor(url, opts) { this.url = url; this.opts = opts; this.sent = []; FakeSocket.last = this; setImmediate(() => this.onopen?.()); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; }
  server(ev) { this.onmessage?.({ data: JSON.stringify(ev) }); }
}

function harness(context = () => "You are Ops.") {
  let s = { conversations: [{ id: "c1", messages: [] }] };
  const events = [], saved = [];
  let held = 0;
  const v = createVoiceLive({
    getState: () => structuredClone(s),
    updateState: (fn) => { const n = structuredClone(s); const r = fn(n); s = n; return r; },
    encrypt: (k) => "enc:" + k, decrypt: (k) => k.slice(4),
    emit: (e) => events.push(e), context,
    save: (id, turns) => saved.push([id, turns.map((t) => [t.role, t.text])]),
    holdMic: () => { held++; return () => { held--; }; },
    WebSocketImpl: FakeSocket,
  });
  return { v, events, saved, state: () => s, held: () => held };
}

test("losing the portrait window ends the socket and releases the microphone once", async () => {
  const { EventEmitter } = require("node:events");
  for (const event of ["hide", "closed", "render-process-gone"]) {
    const h = harness();
    const win = Object.assign(new EventEmitter(), { webContents:new EventEmitter() });
    h.v.bindWindow(win);
    await h.v.rpc("setKey", { key: "xai-" + "k".repeat(30) });
    await h.v.rpc("start");
    const socket = FakeSocket.last;
    assert.equal(h.held(), 1);
    (event === "render-process-gone" ? win.webContents : win).emit(event);
    assert.equal(socket.closed, true);
    assert.equal(h.held(), 0);
    win.emit("closed");
    assert.equal(h.events.filter(e => e.state === "ended").length, 1);
  }
});

test("failed context or closing a pending voice panel cannot open a background call", async () => {
  const prior = FakeSocket.last;
  const h = harness(async () => { throw Error("context failed"); });
  await h.v.rpc("setKey", { key: "xai-" + "k".repeat(30) });
  await assert.rejects(h.v.rpc("start"), /context failed/);
  assert.equal(h.held(), 0);
  assert.equal(h.v.active(), false);
  const pending = harness();
  await pending.v.rpc("setKey", { key: "xai-" + "k".repeat(30) });
  const call = pending.v.rpc("start");
  pending.v.end("window closed");
  await assert.rejects(call, /has ended/);
  assert.equal(pending.held(), 0);
  assert.equal(FakeSocket.last, prior);
});

test("the key is checked and stored encrypted; a call needs one", async () => {
  const h = harness();
  await assert.rejects(h.v.rpc("start", { conversationId: "c1" }), /Add an xAI API key/);
  await assert.rejects(h.v.rpc("setKey", { key: "sk-nope" }), /starts with xai-/);
  await h.v.rpc("setKey", { key: "xai-" + "k".repeat(30) });
  assert.equal(h.state().voice.xaiKey, "enc:xai-" + "k".repeat(30));
  await assert.rejects(h.v.rpc("setPrefs", { voice: "robot" }), /listed voices/);
  assert.equal((await h.v.rpc("setPrefs", { voice: "eve", speed: 1.2 })).voice, "eve");
});

test("hosted voice context excludes private memory and keeps public conversation", () => {
  const context = voiceConversationContext({ messages: [
    { role: "assistant", privateMemory: true, content: "Private GitHub briefing" },
    { role: "assistant", privateMemory: true, content: "Derived private answer" },
    { role: "user", content: "Public request" },
    { role: "assistant", content: "Public answer" },
  ] }, "Hosted voice agent");
  assert.match(context, /Hosted voice agent/);
  assert.match(context, /Public request/);
  assert.match(context, /Public answer/);
  assert.doesNotMatch(context, /Private GitHub briefing|Derived private answer/);
});

test("a call configures xAI like Linger, streams audio both ways and saves the words", async () => {
  const h = harness();
  await h.v.rpc("setKey", { key: "xai-" + "k".repeat(30) });
  const call = await h.v.rpc("start", { conversationId: "c1" });
  const ws = FakeSocket.last;
  assert.equal(ws.url, "wss://api.x.ai/v1/realtime?model=grok-voice-3.0");
  assert.equal(ws.opts.headers.Authorization, "Bearer xai-" + "k".repeat(30));
  const setup = ws.sent[0].session;
  assert.equal(setup.voice, "carina");
  assert.deepEqual(setup.turn_detection, { type: "server_vad", silence_duration_ms: 400 });
  assert.deepEqual(setup.tools, [{ type: "web_search" }]);
  assert.equal(setup.audio.input.format.rate, 24000);
  assert.match(setup.instructions, /^You are Ops\./);
  assert.equal(h.held(), 1, "the microphone is held for the call");
  assert.equal(await h.v.rpc("audio", { id: call.id, pcm: new Uint8Array(4) }), false, "audio waits for the session");
  ws.server({ type: "session.updated" });
  assert.equal(await h.v.rpc("audio", { id: call.id, pcm: new Uint8Array([1, 0, 2, 0]) }), true);
  assert.deepEqual(ws.sent.at(-1), { type: "input_audio_buffer.append", audio: Buffer.from([1, 0, 2, 0]).toString("base64") });
  await assert.rejects(h.v.rpc("audio", { id: call.id, pcm: new Uint8Array(3) }), /Unsupported audio/);
  ws.server({ type: "conversation.item.input_audio_transcription.completed", transcript: "What's on today?" });
  ws.server({ type: "response.output_audio.delta", delta: Buffer.from([0, 1]).toString("base64") });
  ws.server({ type: "response.output_audio_transcript.delta", delta: "Two " });
  ws.server({ type: "response.output_audio_transcript.delta", delta: "meetings." });
  ws.server({ type: "input_audio_buffer.speech_started" });
  assert.equal(ws.sent.at(-1).type, "response.cancel", "talking over the agent stops it");
  ws.server({ type: "response.done" });
  assert.ok(h.events.some((e) => e.type === "audio" && e.pcm.length === 2));
  await h.v.rpc("stop", { id: call.id });
  assert.ok(ws.closed);
  assert.equal(h.held(), 0);
  assert.deepEqual(h.saved, [["c1", [["user", "What's on today?"], ["assistant", "Two meetings."]]]]);
  assert.equal((await h.v.rpc("status")).active, null);
});
