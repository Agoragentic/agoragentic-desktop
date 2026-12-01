"use strict";
const { randomUUID } = require("node:crypto");

function createVoiceSession(engine, entry) {
  let session, verified;
  // Live voice calls and the microphone test hold the microphone open while they run.
  const holds = new Set();
  function hold(ms) {
    const token = {};
    holds.add(token);
    const release = () => { clearTimeout(token.timer); holds.delete(token); };
    if (ms) { token.timer = setTimeout(release, ms); token.timer.unref?.(); }
    return release;
  }
  function cancel() {
    if (!session) return;
    clearTimeout(session.timer);
    session = null;
    engine.cancel();
  }
  function permits(permission, details, origin) {
    if ((session?.phase !== "recording" && !holds.size) || permission !== "media" ||
        details?.isMainFrame !== true || details.requestingUrl !== entry) return false;
    if (origin !== undefined && String(origin).replace(/\/$/, "") !== entry.slice(0,entry.lastIndexOf("/"))) return false;
    return details.mediaTypes
      ? details.mediaTypes.length === 1 && details.mediaTypes[0] === "audio"
      : details.mediaType === "audio";
  }
  async function rpc(action, payload) {
    if (action === "begin") {
      if (session) throw Error("Dictation is already in progress.");
      const current = { id: randomUUID(), phase: "checking" };
      session = current;
      try {
        const status = verified || await engine.preflight();
        if (!status.available) throw Error(status.message);
        verified = status;
        if (session !== current) throw Error("Dictation was cancelled.");
        current.phase = "recording";
        current.timer = setTimeout(cancel, 100_000);
        return current.id;
      } catch (error) {
        if (session === current) cancel();
        throw error;
      }
    }
    if (!session || session.id !== payload.id) throw Error("This dictation session has ended.");
    if (action === "cancel") { cancel(); return; }
    if (action !== "finish" || session.phase !== "recording") throw Error("Invalid dictation request.");
    const current = session;
    clearTimeout(current.timer);
    current.phase = "recognizing";
    try {
      const bytes = payload.audio;
      if (!(bytes instanceof Uint8Array) || bytes.length < 46 || bytes.length > 3_200_044)
        throw Error("The recording is empty or too long.");
      const header = Buffer.from(bytes.buffer, bytes.byteOffset, 44);
      if (header.toString("ascii",0,4) !== "RIFF" || header.toString("ascii",8,16) !== "WAVEfmt " ||
          header.readUInt32LE(16) !== 16 || header.readUInt16LE(20) !== 1 || header.readUInt16LE(22) !== 1 ||
          header.readUInt32LE(24) !== 16000 || header.readUInt32LE(28) !== 32000 || header.readUInt16LE(32) !== 2 ||
          header.readUInt16LE(34) !== 16 || header.toString("ascii",36,40) !== "data" ||
          header.readUInt32LE(4) !== bytes.length-8 || header.readUInt32LE(40) !== bytes.length-44 || bytes.length%2)
        throw Error("The recording has an unsupported audio format.");
      const wavPath = engine.recordingPath();
      engine.writeRecording({wavPath, bytes});
      const result = await engine.transcribe({wavPath, language:"en-US"});
      if (current !== session) throw Error("Dictation was cancelled.");
      if (!result.text?.trim()) throw Error("No speech was recognized. Try again.");
      return result.text;
    } finally {
      if (current === session) cancel();
    }
  }
  return {rpc, cancel, permits, hold};
}
module.exports = { createVoiceSession };
