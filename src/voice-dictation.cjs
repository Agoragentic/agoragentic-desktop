"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn: systemSpawn } = require("node:child_process");

// Explicit, offline dictation boundary. The renderer supplies a temporary PCM
// WAV created after the user presses the microphone button. Nothing is sent to
// a network service and the temporary recording is removed after recognition.
function createVoiceDictation({ resources, dataDirectory, spawn = systemSpawn, platform = process.platform } = {}) {
  const root = path.resolve(resources || path.join(__dirname, "..", "vendor"));
  const script = path.join(root, "voice", "recognize.ps1");
  const scratch = path.join(path.resolve(dataDirectory || path.join(os.tmpdir(), "agoragentic")), "voice");
  let active = null;
  fs.mkdirSync(scratch, { recursive: true });
  // Recover only abandoned recordings owned by this service. A crash must not
  // leave an unbounded collection of audio in the user's D: data directory.
  const staleBefore = Date.now() - (2 * 60 * 60 * 1000);
  for (const name of fs.readdirSync(scratch)) {
    if (!/^recording-[0-9]+-[a-f0-9]+\.wav$/i.test(name)) continue;
    const file = path.join(scratch, name);
    try { if (fs.statSync(file).mtimeMs < staleBefore) fs.rmSync(file, { force: true }); } catch { /* best effort */ }
  }

  function status() {
    const available = platform === "win32" && fs.existsSync(script);
    return {
      available,
      backend: available ? "windows-speech" : "unavailable",
      online: false,
      languages: available ? ["en-US"] : [],
      // macOS has no bundled system recognizer bridge: dictation there uses a local speech model (sherpa-onnx).
      message: available
        ? "Offline Windows dictation is ready."
        : platform === "darwin"
          ? "Download a speech model in Settings → Voice to use dictation on this Mac."
          : "Offline dictation runtime is unavailable in this installation.",
    };
  }

  // An inexpensive startup/runtime probe. `status()` is synchronous and only
  // checks packaging; callers that want to distinguish a missing Windows
  // language pack should await this probe before enabling the microphone.
  function preflight({ timeoutMs = 5_000 } = {}) {
    const current = status();
    if (!current.available) return Promise.resolve({ ...current, preflight: false });
    return new Promise((resolve, reject) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-Command", "Add-Type -AssemblyName System.Speech; if (([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | Where-Object { $_.Culture.Name -eq 'en-US' }).Count -lt 1) { exit 3 }"] , { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let errors = "";
      const timer = setTimeout(() => { try { child.kill(); } catch { /* best effort */ } reject(Error("Offline dictation preflight timed out.")); }, timeoutMs);
      child.stderr.on("data", chunk => { errors += chunk.toString("utf8"); });
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("close", code => {
        clearTimeout(timer);
        if (code !== 0) return reject(Error(errors.trim() || "Windows en-US offline speech recognizer is not installed."));
        resolve({ ...current, preflight: true });
      });
    });
  }

  function validateWav(input) {
    const source = path.resolve(String(input || ""));
    const base = path.resolve(scratch) + path.sep;
    if (!source.startsWith(base) || !fs.existsSync(source)) throw Error("The temporary recording is unavailable.");
    if (fs.statSync(source).size > 25 * 1024 * 1024) throw Error("The recording is too large.");
    const header = Buffer.alloc(12);
    const file = fs.openSync(source, "r");
    let count;
    try { count = fs.readSync(file, header); } finally { fs.closeSync(file); }
    if (count < 12 || header.toString("ascii", 0, 4) !== "RIFF" || header.toString("ascii", 8, 12) !== "WAVE")
      throw Error("Recordings must be PCM WAV audio.");
    return source;
  }

  function recordingPath() {
    return path.join(scratch, `recording-${Date.now()}-${Math.random().toString(16).slice(2)}.wav`);
  }

  function writeRecording({ wavPath, bytes } = {}) {
    const target = path.resolve(String(wavPath || ""));
    const base = path.resolve(scratch) + path.sep;
    if (!target.startsWith(base)) throw Error("Recordings must stay in the voice cache.");
    const payload = Buffer.from(bytes || []);
    if (payload.length > 25 * 1024 * 1024) throw Error("The recording is too large.");
    fs.writeFileSync(target, payload, { flag: "wx" });
    return target;
  }

  async function transcribe({ wavPath, language = "en-US", timeoutMs = 45_000 } = {}) {
    const current = status();
    if (!current.available) throw Error(current.message);
    if (language !== "en-US") throw Error("This offline dictation runtime currently supports en-US.");
    const source = validateWav(wavPath);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) throw Error("Recognition timeout must be between 1 and 120 seconds.");
    return new Promise((resolve, reject) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-File", script, "-WavPath", source, "-Language", language], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const job = { child, source, done: false, reject: null, timer: null };
      active = job;
      let output = "", errors = "";
      job.reject = reject;
      const finish = (fn, value) => {
        if (job.done) return;
        job.done = true;
        if (active === job) active = null;
        clearTimeout(timer);
        try { fs.rmSync(source, { force: true }); } catch { /* best effort cleanup */ }
        fn(value);
      };
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* best effort */ }
        finish(reject, Error("Offline dictation timed out."));
      }, timeoutMs);
      job.timer = timer;
      child.stdout.on("data", chunk => { output += chunk.toString("utf8"); });
      child.stderr.on("data", chunk => { errors += chunk.toString("utf8"); });
      child.once("error", error => {
        finish(reject, error);
      });
      child.once("close", code => {
        if (job.done) {
          // Windows can hold the WAV open until a killed recognizer has exited.
          try { fs.rmSync(source, { force: true }); } catch { /* recovered at next startup */ }
          return;
        }
        if (code !== 0) return finish(reject, Error(errors.trim() || "Offline dictation failed."));
        let value;
        try { value = JSON.parse(output.trim()); } catch { return finish(reject, Error("Offline dictation returned invalid text.")); }
        if (!value || typeof value.text !== "string") return finish(reject, Error("Offline dictation returned no text."));
        finish(resolve, { text: value.text.trim(), confidence: Number.isFinite(value.confidence) ? value.confidence : null, backend: "windows-speech", language });
      });
    });
  }

  function cancel() {
    if (!active) return false;
    const job = active;
    active = null;
    if (job.done) return true;
    job.done = true;
    clearTimeout(job.timer);
    try { job.child.kill(); } catch { /* best effort */ }
    try { fs.rmSync(job.source, { force: true }); } catch { /* best effort cleanup */ }
    if (job.reject) job.reject(Error("Offline dictation was cancelled."));
    return true;
  }
  return { status, preflight, recordingPath, writeRecording, transcribe, cancel };
}

module.exports = { createVoiceDictation };
