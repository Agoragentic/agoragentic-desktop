"use strict";
// Runs one sherpa-onnx recognizer off the main thread. Messages: {type:"load", engine, files, language, threads}
// and {type:"run", id, samples: Float32Array (16 kHz mono)}; replies {id, text, lang} or {id, error}.
const { parentPort } = require("node:worker_threads");
let recognizer = null;

function load({ engine, files, language, threads }) {
  const sherpa = require("sherpa-onnx-node");
  const modelConfig = { tokens: files.tokens, numThreads: threads || 2, provider: "cpu", debug: 0 };
  if (engine === "sensevoice") modelConfig.senseVoice = { model: files.model, language: language || "", useInverseTextNormalization: 1 };
  else if (engine === "whisper") modelConfig.whisper = { encoder: files.encoder, decoder: files.decoder, language: language || "", task: "transcribe", tailPaddings: -1 };
  else throw Error("Unknown speech engine.");
  recognizer = new sherpa.OfflineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig, decodingMethod: "greedy_search" });
}

parentPort.on("message", (msg) => {
  try {
    if (msg.type === "load") { load(msg); parentPort.postMessage({ id: msg.id, ok: true }); return; }
    if (msg.type === "run") {
      if (!recognizer) throw Error("The speech model is not loaded.");
      const stream = recognizer.createStream();
      stream.acceptWaveform({ sampleRate: 16000, samples: msg.samples });
      recognizer.decode(stream);
      const r = recognizer.getResult(stream);
      parentPort.postMessage({ id: msg.id, text: String(r.text || ""), lang: String(r.lang || "").replace(/[<|>]/g, "") });
      return;
    }
    throw Error("Unknown request.");
  } catch (e) {
    parentPort.postMessage({ id: msg.id, error: e.message || String(e) });
  }
});
