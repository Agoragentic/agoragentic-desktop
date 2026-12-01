"use strict";
// Local speech models, as Linger's Settings → Voice → On this computer: SenseVoice Small (fast, Chinese, English,
// Japanese, Korean, Cantonese) and Whisper Large v3 Turbo (about 99 languages). Both run in sherpa-onnx, which ships
// with the app from npm; only model files are downloaded, from pinned Hugging Face revisions, and each is checked
// against its SHA-256 before use. Recognition runs in a worker thread and the model unloads after an idle period.
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { transfer, hashFile } = require("./model-library.cjs");

const MiB = 1048576;
const RATE = 16000;
const CATALOG = Object.freeze([
  {
    id: "sensevoice-small", engine: "sensevoice", name: "SenseVoice Small (INT8)", quality: "fast",
    description: "Fast recognition for Chinese, English, Japanese, Korean, and Cantonese.",
    languages: ["zh", "en", "ja", "ko", "yue"], languageCount: 5, ramBytes: 600 * MiB,
    license: "FunASR MODEL_LICENSE v1.1", licenseUrl: "https://huggingface.co/FunAudioLLM/SenseVoiceSmall/blob/main/MODEL_LICENSE", needsLicense: true,
    repo: "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17", revision: "2365baeacb507f821a0c8120fcee3d484dba7a07",
    files: [
      { role: "model", file: "model.int8.onnx", bytes: 239233841, sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51" },
      { role: "tokens", file: "tokens.txt", bytes: 315894, sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc" },
    ],
  },
  {
    id: "whisper-large-v3-turbo", engine: "whisper", name: "Whisper Large v3 Turbo (INT8)", quality: "accurate",
    description: "High multilingual accuracy across ~99 languages. Slower than SenseVoice on a CPU.",
    languages: null, languageCount: 99, ramBytes: 1800 * MiB,
    license: "MIT", licenseUrl: "https://github.com/openai/whisper/blob/main/LICENSE", needsLicense: false,
    repo: "csukuangfj/sherpa-onnx-whisper-turbo", revision: "2ca6ff69fc878651b770880507669577ac41c2ff",
    files: [
      { role: "encoder", file: "turbo-encoder.int8.onnx", bytes: 674716297, sha256: "b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b" },
      { role: "decoder", file: "turbo-decoder.int8.onnx", bytes: 361080764, sha256: "20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547" },
      { role: "tokens", file: "turbo-tokens.txt", bytes: 816730, sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126" },
    ],
  },
].map((m) => Object.freeze({ ...m, sizeBytes: m.files.reduce((n, f) => n + f.bytes, 0) })));
const LANGUAGES = ["auto", "zh", "en", "ja", "ko", "yue", "es", "fr", "de", "pt", "ru", "ar", "hi"];
const KEEP = [0, 300, 900, 1800, -1];

// 16-bit PCM WAV → Float32 samples at 16 kHz mono.
function wavSamples(buf) {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw Error("Recordings must be WAV audio.");
  let at = 12, fmt = null, data = null;
  while (at + 8 <= buf.length) {
    const id = buf.toString("ascii", at, at + 4), size = buf.readUInt32LE(at + 4), body = at + 8;
    if (id === "fmt ") fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    else if (id === "data") { data = buf.subarray(body, Math.min(buf.length, body + size)); break; }
    at = body + size + (size % 2);
  }
  if (!fmt || !data || fmt.format !== 1 || fmt.bits !== 16 || fmt.channels < 1) throw Error("Recordings must be 16-bit PCM WAV audio.");
  const frames = Math.floor(data.length / (2 * fmt.channels));
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < fmt.channels; c++) sum += data.readInt16LE((i * fmt.channels + c) * 2);
    mono[i] = sum / fmt.channels / 32768;
  }
  if (fmt.rate === RATE) return mono;
  const out = new Float32Array(Math.floor(frames * RATE / fmt.rate));
  for (let i = 0; i < out.length; i++) {
    const x = i * fmt.rate / RATE, j = Math.floor(x), f = x - j;
    out[i] = mono[j] * (1 - f) + (mono[Math.min(frames - 1, j + 1)] || 0) * f;
  }
  return out;
}

// Both models read at most ~30 seconds at a time, and SenseVoice is most accurate on single utterances, so audio is
// cut at pauses (a quarter second or more of quiet) into pieces no longer than `max`. A piece with no pause in reach
// is cut at its quietest moment after `min`. Pieces that are entirely quiet are skipped.
function segments(samples, { max = 28 * RATE, min = 4 * RATE } = {}) {
  const frame = RATE * 0.03, n = Math.floor(samples.length / frame);
  const rms = new Float32Array(n);
  for (let f = 0; f < n; f++) { let e = 0; for (let i = f * frame; i < (f + 1) * frame; i++) e += samples[i] * samples[i]; rms[f] = Math.sqrt(e / frame); }
  const loud = [...rms].sort((a, b) => a - b)[Math.floor(n * 0.9)] || 0;
  const floor = Math.max(0.004, loud * 0.12);
  // Cut points: the middle of every quiet run of at least 250 ms.
  const cuts = [];
  for (let f = 0; f < n;) {
    if (rms[f] >= floor) { f++; continue; }
    let g = f; while (g < n && rms[g] < floor) g++;
    if ((g - f) * frame >= RATE / 4) cuts.push(Math.round(((f + g) / 2) * frame));
    f = g;
  }
  const voiced = (a, b) => { for (let f = Math.floor(a / frame); f < Math.min(n, Math.ceil(b / frame)); f++) if (rms[f] >= floor) return true; return false; };
  const out = [];
  let start = 0;
  const push = (end) => { if (end - start > RATE / 4 && voiced(start, end)) out.push(samples.subarray(start, end)); start = end; };
  while (samples.length - start > max) {
    const reach = cuts.filter((c) => c > start + RATE && c <= start + max);
    let end = reach.length ? reach[reach.length - 1] : 0;
    if (!end) {
      let quiet = Infinity;
      for (let f = Math.floor((start + min) / frame); f < Math.floor((start + max) / frame) && f < n; f++) if (rms[f] <= quiet) { quiet = rms[f]; end = Math.round((f + 0.5) * frame); }
      if (!end) end = start + max;
    }
    push(end);
  }
  push(samples.length);
  return out;
}

// SenseVoice can return emotion or event tags; drop them and tidy spacing.
const tidy = (t) => {
  const text = String(t || "").replace(/<\|[^|]*\|>/g, "").replace(/\s+/g, " ").trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
};

function createLocalSpeech({ dataDirectory, catalog = CATALOG, getState, updateState, fetchImpl = globalThis.fetch, WorkerImpl = require("node:worker_threads").Worker, workerFile = path.join(__dirname, "local-speech-worker.cjs"), threads = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2))) }) {
  const root = path.join(dataDirectory, "speech-models");
  let op = null, failed = {}, runtime = { state: "stopped", model: null }, worker = null, workerModel = null, idle = null, queue = Promise.resolve(), seq = 0;
  const pending = new Map();
  const read = () => getState().localSpeech || {};
  const write = (fn) => updateState((s) => { s.localSpeech ??= {}; fn(s.localSpeech); });
  const spec = (id) => catalog.find((m) => m.id === id);
  const dir = (m) => path.join(root, m.id);
  const installed = (m) => !!read().installed?.[m.id] && m.files.every((f) => { try { return fs.statSync(path.join(dir(m), f.file)).size === f.bytes; } catch { return false; } });
  const config = () => { const v = read(); return { language: LANGUAGES.includes(v.language) ? v.language : "auto", keepLoadedSeconds: KEEP.includes(v.keepLoadedSeconds) ? v.keepLoadedSeconds : 300 }; };
  function active() { const id = read().active; const m = spec(id); return m && installed(m) ? m.id : null; }

  function snapshot() {
    const a = active();
    return {
      models: catalog.map((m) => ({
        id: m.id, name: m.name, engine: m.engine, quality: m.quality, description: m.description, languageCount: m.languageCount,
        sizeBytes: m.sizeBytes, ramBytes: m.ramBytes, license: m.license, licenseUrl: m.licenseUrl, needsLicense: m.needsLicense,
        state: op?.id === m.id ? "downloading" : installed(m) ? (runtime.model === m.id && runtime.state !== "stopped" ? runtime.state : "idle") : failed[m.id] ? "failed" : "absent",
        download: op?.id === m.id ? { done: op.done, total: op.total, phase: op.phase } : null,
        error: failed[m.id] || null,
      })),
      active: a, ...config(), runtime: { ...runtime, device: "cpu" }, threads,
    };
  }

  async function download(id, accepted) {
    const m = spec(id);
    if (!m) throw Error("Choose a speech model from the list.");
    if (op) throw Error("Another speech model is already downloading.");
    if (m.needsLicense && accepted !== true) throw Error("Review and accept the model license first.");
    if (installed(m)) return snapshot();
    await fsp.mkdir(dir(m), { recursive: true });
    const disk = await fsp.statfs(dir(m));
    if (disk.bavail * disk.bsize < m.sizeBytes + 256 * MiB) throw Error("Not enough free disk space. This model needs " + ((m.sizeBytes + 256 * MiB) / MiB / 1024).toFixed(1) + " GB.");
    const controller = new AbortController();
    op = { id, controller, done: 0, total: m.sizeBytes, phase: "Downloading" };
    delete failed[id];
    void (async () => {
      let base = 0;
      try {
        for (const f of m.files) {
          const target = path.join(dir(m), f.file);
          if (fs.existsSync(target) && fs.statSync(target).size === f.bytes && (await hashFile(target, controller.signal)) === f.sha256) { base += f.bytes; op.done = base; continue; }
          const temp = path.join(dir(m), "." + randomUUID() + ".partial");
          try {
            op.phase = "Downloading";
            await transfer({ repo: m.repo, revision: m.revision, file: f.file, bytes: f.bytes }, temp, fetchImpl, controller, (n) => { op.done = base + n; });
            op.phase = "Verifying";
            if ((await hashFile(temp, controller.signal)) !== f.sha256) throw Error("The download didn't match its checksum. Try again.");
            await fsp.rm(target, { force: true });
            await fsp.rename(temp, target);
          } finally { await fsp.rm(temp, { force: true }).catch(() => {}); }
          base += f.bytes; op.done = base;
        }
        write((v) => { v.installed ??= {}; v.installed[id] = { at: new Date().toISOString(), revision: m.revision }; if (!v.active) v.active = id; });
      } catch (e) {
        if (!controller.signal.aborted) failed[id] = e.message;
      } finally { op = null; }
    })();
    return snapshot();
  }

  function stopWorker() {
    clearTimeout(idle); idle = null;
    if (worker) { const w = worker; worker = null; void w.terminate().catch(() => {}); }
    for (const p of pending.values()) p.reject(Error("The speech model was unloaded."));
    pending.clear();
    workerModel = null;
    runtime = { state: "stopped", model: null };
  }
  function call(msg, transfers) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...msg, id }, transfers || []);
    });
  }
  async function ensure(m) {
    if (worker && workerModel === m.id + "/" + config().language) return;
    stopWorker();
    runtime = { state: "loading", model: m.id };
    const w = new WorkerImpl(workerFile);
    worker = w;
    workerModel = m.id + "/" + config().language;
    w.on("message", (r) => { const p = pending.get(r.id); if (!p) return; pending.delete(r.id); r.error ? p.reject(Error(r.error)) : p.resolve(r); });
    w.on("error", (e) => { if (worker === w) { for (const p of pending.values()) p.reject(e); pending.clear(); stopWorker(); runtime = { state: "error", model: m.id, error: e.message }; } });
    w.on("exit", () => { if (worker === w) stopWorker(); });
    const files = Object.fromEntries(m.files.map((f) => [f.role, path.join(dir(m), f.file)]));
    const lang = config().language;
    const language = lang === "auto" || (m.languages && !m.languages.includes(lang)) ? "" : lang;
    try { await call({ type: "load", engine: m.engine, files, language, threads }); }
    catch (e) { stopWorker(); runtime = { state: "error", model: m.id, error: e.message }; throw Error("The speech model couldn't load: " + e.message); }
    runtime = { state: "loaded", model: m.id };
  }
  function scheduleUnload() {
    clearTimeout(idle);
    const keep = config().keepLoadedSeconds;
    if (keep === -1) return;
    idle = setTimeout(stopWorker, keep * 1000);
    idle.unref?.();
  }

  // Transcribe 16 kHz samples with the active model. Requests run one at a time.
  function transcribeSamples(samples) {
    const run = queue.then(async () => {
      const id = active();
      if (!id) throw Error("No local speech model is downloaded and in use.");
      const m = spec(id);
      await ensure(m);
      clearTimeout(idle);
      const parts = [];
      let lang = "";
      try {
        for (const seg of segments(samples, { max: (m.engine === "sensevoice" ? 12 : 20) * RATE })) {
          const copy = new Float32Array(seg);
          const r = await call({ type: "run", samples: copy }, [copy.buffer]);
          const t = tidy(r.text);
          if (t) parts.push(t);
          lang ||= r.lang;
        }
      } finally { scheduleUnload(); }
      const joined = m.engine === "sensevoice" && /^(zh|ja|yue)$/.test(lang) ? parts.join("") : parts.join(" ");
      return { text: joined.trim(), language: lang || null, model: id, backend: "local-speech" };
    });
    queue = run.catch(() => {});
    return run;
  }
  async function transcribeFile(file) { return transcribeSamples(wavSamples(await fsp.readFile(file))); }

  async function rpc(action, p = {}) {
    if (action === "snapshot") return snapshot();
    if (action === "download") return download(String(p.id || ""), p.acceptLicense);
    if (action === "cancel") { if (op && (!p.id || op.id === p.id)) op.controller.abort(); return snapshot(); }
    if (action === "remove") {
      const m = spec(p.id);
      if (!m) throw Error("Unknown speech model.");
      if (op?.id === m.id) throw Error("Cancel the download first.");
      if (runtime.model === m.id) stopWorker();
      await fsp.rm(dir(m), { recursive: true, force: true });
      write((v) => { if (v.installed) delete v.installed[m.id]; if (v.active === m.id) v.active = catalog.find((x) => x.id !== m.id && v.installed?.[x.id])?.id || null; });
      delete failed[m.id];
      return snapshot();
    }
    if (action === "use") {
      if (p.id === null || p.id === "") { write((v) => { v.active = null; }); stopWorker(); return snapshot(); }
      const m = spec(p.id);
      if (!m || !installed(m)) throw Error("Download this model first.");
      write((v) => { v.active = m.id; });
      if (runtime.model && runtime.model !== m.id) stopWorker();
      return snapshot();
    }
    if (action === "configure") {
      if (p.language !== undefined && !LANGUAGES.includes(p.language)) throw Error("Unsupported speech language.");
      if (p.keepLoadedSeconds !== undefined && !KEEP.includes(p.keepLoadedSeconds)) throw Error("Unsupported keep-loaded time.");
      write((v) => { if (p.language !== undefined) v.language = p.language; if (p.keepLoadedSeconds !== undefined) v.keepLoadedSeconds = p.keepLoadedSeconds; });
      if (p.language !== undefined) stopWorker(); else if (worker) scheduleUnload();
      return snapshot();
    }
    if (action === "unload") { stopWorker(); return snapshot(); }
    throw Error("Unknown speech model action.");
  }
  function close() { op?.controller.abort(); stopWorker(); }
  return { rpc, active, transcribeFile, transcribeSamples, close };
}

module.exports = { createLocalSpeech, CATALOG, LANGUAGES, wavSamples, segments, tidy };
