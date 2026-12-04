"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const sourceRoot = process.env.PERFORMANCE_SOURCE_ROOT || path.resolve(__dirname, "..");
const { openStore } = require(path.join(sourceRoot, "src/store.cjs"));
const { createChat } = require(path.join(sourceRoot, "src/chat.cjs"));

const out = process.env.PERFORMANCE_EVIDENCE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "agoragentic-performance-evidence-"));
fs.mkdirSync(out, { recursive: true });
const median = values => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const sourceFingerprint = ["src/store.cjs", "src/chat.cjs", "ui/app.js"].map(file => {
  const bytes = fs.readFileSync(path.join(sourceRoot, file));
  return { file, sha256: require("node:crypto").createHash("sha256").update(bytes).digest("hex") };
});
const measure = fn => { const started = performance.now(); const value = fn(); return { value, elapsedMs: performance.now() - started }; };
const measureAsync = async fn => { const started = performance.now(); const value = await fn(); return { value, elapsedMs: performance.now() - started }; };
const fixture = messages => ({
  id: "synthetic-large-history",
  title: "Synthetic large history",
  updated: "2026-12-04T12:00:00.000Z",
  messages: Array.from({ length: messages }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: "synthetic history payload ".repeat(12),
    created: new Date(1700000000000 + i * 1000).toISOString(),
  })),
});

async function run(messages) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-performance-"));
  const store = openStore(directory, { persistent: true });
  try {
    store.updateState(state => {
      state.conversations.push(fixture(messages));
      state.conversations.push({ id: "send-target", title: "Send target", updated: new Date().toISOString(), messages: [] });
    });
    const chat = createChat({ getState: store.getState, readState: store.readState, updateState: store.updateState,
      usage: { request() {}, describe() { return "No usage recorded."; } } });
    const sendStarted = performance.now();
    await chat("send", { id: "send-target", text: "What did you do today?" });
    const sendSummaryMs = performance.now() - sendStarted;
    const fullRead = [], selectedRead = [], write = [], list = [], page = [], fullChat = [];
    for (let i = 0; i < 5; i++) {
      fullRead.push(measure(() => store.getState()).elapsedMs);
      selectedRead.push(measure(() => store.readState(state => state.conversations[0].messages.slice(-100))).elapsedMs);
      write.push(measure(() => store.updateState(state => { state.syntheticHeartbeat = i; })).elapsedMs);
      list.push((await measureAsync(() => chat("list"))).elapsedMs);
      page.push((await measureAsync(() => chat("get", { id: "synthetic-large-history", tail: 100 }))).elapsedMs);
      fullChat.push((await measureAsync(() => chat("get", { id: "synthetic-large-history" }))).elapsedMs);
    }
    return {
      messages,
      jsonBytes: Buffer.byteLength(JSON.stringify(store.getState())),
      fullReadMedianMs: +median(fullRead).toFixed(3),
      selectedReadMedianMs: +median(selectedRead).toFixed(3),
      writeMedianMs: +median(write).toFixed(3),
      listMedianMs: +median(list).toFixed(3),
      page100MedianMs: +median(page).toFixed(3),
      fullChatMedianMs: +median(fullChat).toFixed(3),
      sendSummaryMs: +sendSummaryMs.toFixed(3),
      samples: { fullRead, selectedRead, write, list, page100: page, fullChat },
    };
  } finally { store.close(); fs.rmSync(directory, { recursive: true, force: true }); }
}

const receipt = {
  sourceHead: require("child_process").execFileSync("git", ["rev-parse", "HEAD"], { cwd: sourceRoot, encoding: "utf8" }).trim(),
  sourceFingerprint,
  node: process.version,
  platform: process.platform,
  cpuCount: os.cpus().length,
  freeRamBytes: os.freemem(),
  kind: "synthetic-history-performance",
  limits: "Synthetic local store; five repetitions; uncontrolled host load; no provider, credential, or network effects. Timings are not installed-app latency.",
  results: [],
};
(async () => {
  for (const messages of [1000, 10000, 50000]) receipt.results.push(await run(messages));
  fs.writeFileSync(path.join(out, "baseline-or-candidate.json"), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt, null, 2));
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
