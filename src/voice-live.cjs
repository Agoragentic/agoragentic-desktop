"use strict";
// Live voice: talk with an agent hands-free, as in Linger's Grok Live voice mode
// (apps/voice-runtime/src/xai-live.ts). The xAI key stays in the main process: the renderer sends 24 kHz PCM
// microphone audio over IPC and plays back the 24 kHz PCM it gets. xAI's server detects turn ends after
// 400 ms of silence, transcribes both sides, and can search the web itself. When the call ends, both sides'
// words are saved in the conversation.
const crypto = require("node:crypto");

// AGORAGENTIC_XAI_REALTIME_URL points tests at a local fake server, like Linger's VOICE_RUNTIME_XAI_LIVE_WEBSOCKET_URL.
const URL_BASE = /^wss?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(process.env.AGORAGENTIC_XAI_REALTIME_URL || "") ? process.env.AGORAGENTIC_XAI_REALTIME_URL : "wss://api.x.ai/v1/realtime";
const MODEL = "grok-voice-3.0";
const VOICES = Object.freeze(["carina", "eve", "ara", "leo", "rex", "sal", "luna", "orion"]);
const RATE = 24000, TURN_END_MS = 400, MAX_CALL_MS = 30 * 60e3, MAX_CHUNK = 48000 * 2;
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

function createVoiceLive({ getState, updateState, encrypt = (v) => v, decrypt = (v) => v, emit = () => {}, context = () => "", save = () => {}, holdMic = () => () => {}, WebSocketImpl = globalThis.WebSocket }) {
  let call = null, opening = null;
  const prefs = () => {
    const v = getState().voice || {};
    return { hasKey: !!v.xaiKey, voice: VOICES.includes(v.voice) ? v.voice : "carina", speed: Number.isFinite(v.speed) ? v.speed : 1, deviceId: typeof v.deviceId === "string" ? v.deviceId : "" };
  };

  function end(reason = "ended") {
    opening = null;
    const c = call;
    if (!c) return null;
    call = null;
    clearTimeout(c.timer);
    c.release();
    try { c.socket.close(); } catch {}
    const turns = c.turns.filter((t) => t.text.trim());
    if (turns.length && c.conversationId) save(c.conversationId, turns, { startedAt: c.startedAt, endedAt: new Date().toISOString(), voice: c.voice });
    emit({ type: "state", state: "ended", reason, id: c.id });
    return { turns: turns.length };
  }

  function handle(c, raw) {
    let ev;
    try { ev = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8")); } catch { return; }
    switch (ev.type) {
      case "session.updated":
        if (c.state === "connecting") { c.state = "listening"; emit({ type: "state", state: "listening", id: c.id }); }
        return;
      case "input_audio_buffer.speech_started":
        // Barge-in: the person started talking, so stop the agent's audio now.
        if (c.speaking) { try { c.socket.send(JSON.stringify({ type: "response.cancel" })); } catch {} }
        c.speaking = false;
        return emit({ type: "speech_started", id: c.id });
      case "conversation.item.input_audio_transcription.updated":
        return emit({ type: "user_transcript", text: clean(ev.transcript, 2000), final: false, id: c.id });
      case "conversation.item.input_audio_transcription.completed": {
        const text = clean(ev.transcript, 4000);
        if (text) c.turns.push({ role: "user", text });
        return emit({ type: "user_transcript", text, final: true, id: c.id });
      }
      case "response.output_audio.delta":
      case "response.audio.delta": {
        if (!ev.delta) return;
        c.speaking = true;
        return emit({ type: "audio", pcm: Buffer.from(ev.delta, "base64"), id: c.id });
      }
      case "response.output_audio_transcript.delta":
      case "response.output_text.delta": {
        const last = c.turns[c.turns.length - 1];
        if (!last || last.role !== "assistant" || last.done) c.turns.push({ role: "assistant", text: "" });
        c.turns[c.turns.length - 1].text += String(ev.delta || "");
        return emit({ type: "assistant_transcript", delta: String(ev.delta || ""), id: c.id });
      }
      case "response.done": {
        const last = c.turns[c.turns.length - 1];
        if (last?.role === "assistant") last.done = true;
        c.speaking = false;
        return emit({ type: "response_done", id: c.id });
      }
      case "error":
        emit({ type: "error", message: "The voice service reported an error" + (ev.error?.code ? " (" + clean(ev.error.code, 60) + ")" : "") + ".", id: c.id });
        if (c.state === "connecting") end("rejected");
        return;
    }
  }

  async function start({ conversationId = null } = {}) {
    if (call || opening) throw Error("A voice call is already running.");
    const v = getState().voice || {};
    if (!v.xaiKey) throw Error("Add an xAI API key in Settings → Voice to talk live.");
    if (typeof WebSocketImpl !== "function") throw Error("Live voice isn't available in this build.");
    // Do not acquire the microphone or open a socket until context is ready.
    // The owner can disappear while either await is pending.
    const attempt = opening = {};
    let key, instructions;
    try {
      key = await decrypt(v.xaiKey);
      if (opening !== attempt) throw Error("This voice call has ended.");
      instructions = clean(await context(conversationId), 8000);
      if (opening !== attempt) throw Error("This voice call has ended.");
    } finally {
      if (opening === attempt) opening = null;
    }
    const p = prefs();
    const id = crypto.randomUUID();
    const url = URL_BASE + "?model=" + encodeURIComponent(MODEL);
    const socket = new WebSocketImpl(url, { headers: { Authorization: "Bearer " + key } });
    const c = { id, socket, conversationId, voice: p.voice, state: "connecting", turns: [], speaking: false, startedAt: new Date().toISOString(), release: holdMic() };
    call = c;
    c.timer = setTimeout(() => { if (call === c) end("time limit"); }, MAX_CALL_MS);
    c.timer.unref?.();
    socket.onmessage = (e) => { if (call === c) handle(c, e.data); };
    socket.onerror = () => { if (call === c) { emit({ type: "error", message: "Couldn't reach the voice service.", id }); end("network"); } };
    socket.onclose = () => { if (call === c) end("closed"); };
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(Error("The voice service didn't answer.")), 15000);
      socket.onopen = () => { clearTimeout(t); resolve(); };
      const prior = socket.onerror;
      socket.onerror = (e) => { clearTimeout(t); reject(Error("Couldn't reach the voice service. Check the xAI key and your connection.")); prior?.(e); };
    }).catch((e) => { if (call === c) end("failed"); throw e; });
    if (call !== c) throw Error("This voice call has ended.");
    socket.send(JSON.stringify({ type: "session.update", session: {
      instructions: (instructions ? instructions + "\n" : "") + "You are speaking out loud with the user in a live voice call. Keep answers short and natural to hear. Reply in the language of the user's latest words.",
      voice: p.voice,
      turn_detection: { type: "server_vad", silence_duration_ms: TURN_END_MS },
      tools: [{ type: "web_search" }],
      audio: { input: { format: { type: "audio/pcm", rate: RATE }, transcription: { model: "grok-transcribe" } }, output: { format: { type: "audio/pcm", rate: RATE }, speed: Math.min(1.5, Math.max(0.7, p.speed)) } },
    } }));
    emit({ type: "state", state: "connecting", id });
    return { id, voice: p.voice, rate: RATE, deviceId: p.deviceId };
  }

  function audio({ id, pcm }) {
    if (!call || call.id !== id) throw Error("This voice call has ended.");
    if (!(pcm instanceof Uint8Array) || !pcm.length || pcm.length > MAX_CHUNK || pcm.length % 2) throw Error("Unsupported audio chunk.");
    if (call.state === "connecting") return false;
    call.socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length).toString("base64") }));
    return true;
  }

  async function rpc(action, p = {}) {
    if (action === "status") return { ...prefs(), voices: VOICES, model: MODEL, active: call ? { id: call.id, state: call.state, conversationId: call.conversationId } : null };
    if (action === "setKey") {
      const key = String(p.key || "").trim();
      if (!/^xai-[A-Za-z0-9_-]{20,200}$/.test(key)) throw Error("That doesn't look like an xAI API key. It starts with xai-.");
      const sealed = await encrypt(key);
      updateState((s) => { s.voice = { ...(s.voice || {}), xaiKey: sealed }; });
      return rpc("status");
    }
    if (action === "removeKey") { updateState((s) => { if (s.voice) delete s.voice.xaiKey; }); return rpc("status"); }
    if (action === "setPrefs") {
      updateState((s) => {
        const v = (s.voice = { ...(s.voice || {}) });
        if (p.voice !== undefined) { if (!VOICES.includes(p.voice)) throw Error("Choose one of the listed voices."); v.voice = p.voice; }
        if (p.speed !== undefined) { const n = Number(p.speed); if (!(n >= 0.7 && n <= 1.5)) throw Error("Choose a speed between 0.7 and 1.5."); v.speed = n; }
        if (p.deviceId !== undefined) v.deviceId = String(p.deviceId || "").slice(0, 256);
      });
      return rpc("status");
    }
    if (action === "start") return start({ conversationId: typeof p.conversationId === "string" ? p.conversationId : null });
    if (action === "audio") return audio(p);
    if (action === "stop") { if (call && p.id && call.id !== p.id) throw Error("This voice call has ended."); return end("ended"); }
    throw Error("Unknown voice action.");
  }
  function bindWindow(win) {
    win.on("hide", () => end("window hidden"));
    win.on("closed", () => end("window closed"));
    win.webContents.on("render-process-gone", () => end("renderer exited"));
  }
  return { rpc, end, bindWindow, active: () => !!call };
}

module.exports = { createVoiceLive, VOICES, MODEL };
