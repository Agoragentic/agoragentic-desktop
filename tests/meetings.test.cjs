"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createMeetings, parseNotes } = require("../src/meetings.cjs");

class FakeSoniox {
  static last;
  constructor(url, opts) { this.url = url; this.opts = opts; this.sent = []; this.readyState = 0; FakeSoniox.last = this; setImmediate(() => { this.readyState = 1; this.onopen?.(); }); }
  send(d) { this.sent.push(d); if (d === "") setImmediate(() => this.onmessage?.({ data: JSON.stringify({ tokens: [], finished: true }) })); }
  close() { this.readyState = 3; }
  say(tokens) { this.onmessage?.({ data: JSON.stringify({ tokens }) }); }
}

function harness({ key = true, offline = null, runner = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meet-"));
  let s = { meetings: { items: [], ...(key ? { sonioxKey: "enc:" + "k".repeat(30) } : {}) }, notes: [] };
  const events = [], posts = [], notes = [];
  let held = 0;
  const m = createMeetings({
    getState: () => structuredClone(s), updateState: (fn) => { const n = structuredClone(s); const r = fn(n); s = n; return r; },
    dataDirectory: dir, encrypt: (v) => "enc:" + v, decrypt: (v) => v.slice(4), emit: (e) => events.push(e),
    holdMic: () => { held++; return () => held--; }, runner: () => runner, transcribeChunk: offline,
    knowledge: (a, p) => { notes.push([a, p]); return { id: "note1" }; },
    postToPrime: async (p) => { posts.push(p); return "prime-chat"; }, WebSocketImpl: FakeSoniox,
  });
  return { m, dir, events, posts, notes, state: () => s, held: () => held };
}
const pcm = (n) => new Uint8Array(n);

test("Soniox: Linger's realtime settings, speaker-grouped finals, and a valid WAV file", async () => {
  const h = harness({ runner: { complete: async () => '{"title":"Release sync","topics":[{"title":"Signing","bullets":["Key ready"]}],"summary":"Agreed to ship.","decisions":["Ship Thursday"],"actionItems":[{"owner":"Sam","task":"Sign build"}]}' } });
  const rec = await h.m.rpc("start", { system: true });
  const ws = FakeSoniox.last;
  assert.equal(rec.engine, "soniox");
  assert.equal(ws.url, "wss://stt-rt.soniox.com/transcribe-websocket");
  assert.equal(ws.opts.headers.Authorization, "Bearer " + "k".repeat(30));
  assert.deepEqual(JSON.parse(ws.sent[0]), { model: "stt-rt-v6", audio_format: "pcm_s16le", sample_rate: 16000, num_channels: 1, enable_speaker_diarization: true });
  assert.equal(h.held(), 1);
  await h.m.rpc("audio", { id: rec.id, pcm: pcm(3200) });
  assert.equal(ws.sent[1].length, 3200, "audio goes to Soniox as binary");
  await assert.rejects(h.m.rpc("audio", { id: rec.id, pcm: pcm(3) }), /Unsupported/);
  ws.say([{ text: "Hello", is_final: true, speaker: 1 }, { text: " team", is_final: true, speaker: 1 }, { text: "<end>", is_final: true }, { text: " typing", is_final: false, speaker: 2 }]);
  ws.say([{ text: "Ship", is_final: true, speaker: 2 }, { text: " Thursday", is_final: true, speaker: 2 }]);
  assert.ok(h.events.some((e) => e.type === "meeting_partial" && e.text === "typing"));
  const out = await h.m.rpc("stop", { id: rec.id });
  assert.equal(ws.sent.at(-1), "", "an empty text frame ends the Soniox stream");
  assert.equal(h.held(), 0);
  assert.equal(out.segments, 2);
  const wav = fs.readFileSync(path.join(h.dir, "meetings", rec.id + ".wav"));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(40), 3200);
  assert.equal(wav.readUInt32LE(24), 16000);
  await new Promise((r) => setTimeout(r, 20));
  const saved = await h.m.rpc("get", { id: rec.id });
  assert.deepEqual(saved.transcript.map((s) => [s.speaker, s.text]), [["1", "Hello team"], ["2", "Ship Thursday"]]);
  assert.equal(saved.title, "Release sync");
  assert.deepEqual(saved.notes.actionItems, [{ owner: "Sam", task: "Sign build" }]);
  assert.equal(saved.status, "ready");
  assert.equal(h.notes[0][0], "remember");
  assert.equal(h.notes[0][1].type, "meeting");
  assert.match(h.notes[0][1].body, /Decisions:\n- Ship Thursday/);
  assert.match(h.posts[0].text, /^Recorded a meeting · 1 min · transcript ready/);
  assert.match(h.posts[1].text, /^Release sync\nAgreed to ship\.\nSigning:/);
});

test("without a key, Windows transcribes 30-second chunks offline", async () => {
  const chunks = [];
  const h = harness({ key: false, offline: async (file) => { chunks.push(fs.statSync(file).size); return "chunk " + chunks.length; } });
  const rec = await h.m.rpc("start", {});
  assert.equal(rec.engine, "windows");
  for (let i = 0; i < 31; i++) await h.m.rpc("audio", { id: rec.id, pcm: pcm(32000) }); // 31 s
  await h.m.rpc("audio", { id: rec.id, pcm: pcm(16000) });
  await h.m.rpc("stop", { id: rec.id });
  assert.deepEqual(chunks, [44 + 30 * 32000, 44 + 32000 + 16000]);
  assert.equal((await h.m.rpc("get", { id: rec.id })).transcript[0].text, "chunk 1 chunk 2");
  assert.equal((await h.m.rpc("get", { id: rec.id })).notesError, "Choose a local model to write meeting notes.");
});

test("a recording cut off by a crash is kept, and deleting removes the file and note", async () => {
  const h = harness();
  const rec = await h.m.rpc("start", {});
  await h.m.rpc("audio", { id: rec.id, pcm: pcm(32000) });
  // A new instance over the same data, as after a restart.
  let s = h.state();
  const again = createMeetings({ getState: () => s, updateState: (fn) => fn(s), dataDirectory: h.dir });
  const item = (await again.rpc("list"))[0];
  assert.equal(item.status, "ready");
  assert.equal(item.durationMs, 1000);
  s.meetings.items[0].noteId = "n1";
  const removed = [];
  const third = createMeetings({ getState: () => s, updateState: (fn) => fn(s), dataDirectory: h.dir, knowledge: (a, p) => removed.push([a, p.id]) });
  await third.rpc("remove", { id: rec.id });
  assert.ok(!fs.existsSync(path.join(h.dir, "meetings", rec.id + ".wav")));
  assert.deepEqual(removed, [["delete", "n1"]]);
});

test("notes JSON is validated and bounded", () => {
  assert.equal(parseNotes("nope"), null);
  const n = parseNotes('```json\n{"title":"","topics":[{"title":"A","bullets":["x","y"]},{"bullets":["no title"]}],"actionItems":["Call vendor"]}\n```');
  assert.equal(n.title, "Meeting");
  assert.deepEqual(n.topics, [{ title: "A", bullets: ["x", "y"] }]);
  assert.deepEqual(n.actionItems, [{ owner: "", task: "Call vendor" }]);
});
