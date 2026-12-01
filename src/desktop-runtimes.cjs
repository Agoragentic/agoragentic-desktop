"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { randomUUID } = require("node:crypto");
const { exe, engineLayout } = require("./platform.cjs");
// Optional command discovery only reads directory entries and package manifests.
function inspectCommand(command, platform = process.platform) {
  const windows = platform === "win32";
  for (const dir of (process.env.PATH || "").split(windows ? ";" : ":")) {
    if (windows ? !/^[a-z]:[\\/]/i.test(dir) : !dir.startsWith("/")) continue;
    for (const suffix of windows ? [".exe", ".cmd", ".bat"] : [""]) {
      const file = path.join(dir, command + suffix);
      if (fs.statSync(file, {throwIfNoEntry:false})?.isFile()) return {stdout:file};
    }
  }
  throw Object.assign(Error("Missing command"), {code:"ENOENT"});
}

const EXTERNAL = [
  ["codex", "Codex", "codex", ["--version"]],
  ["claude", "Claude Code", "claude", ["--version"]],
  ["pi", "Pi", "pi", ["--version"]],
  ["prime", "Prime Agent CLI", "prime-agent", ["--version"]],
];

function localEndpoint(value) {
  try {
    const u = new URL(String(value || ""));
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost") ? u : null;
  } catch { return null; }
}
async function version(command, args, probe) {
  try {
    const out = await probe(command, args);
    const text = String(out.stdout || out).trim().split(/\r?\n/)[0].slice(0, 320);
    return { detected: true, location: text, runnable: false };
  } catch (error) {
    const code = error.code === "ENOENT" ? "not_installed" : "probe_failed";
    return { detected: false, runnable: false, status: code };
  }
}
function createDesktopRuntimes({ resources, nativeResources, appVersion, getState, setRuntime, probe, selectServer, fetchImpl, loopbackEndpoints, platform = process.platform, arch = process.arch } = {}) {
  const root = path.resolve(resources || ".");
  const runProbe = probe || inspectCommand;
  const request = fetchImpl || fetch;
  const endpoints = loopbackEndpoints || [
    { id: "ollama", label: "Ollama", endpoint: "http://127.0.0.1:11434/v1" },
    { id: "lm-studio", label: "LM Studio", endpoint: "http://127.0.0.1:1234/v1" },
  ];
  const proofs = new Map();
  async function bundled() {
    const db = new DatabaseSync(":memory:");
    let sqlite;
    try { sqlite = db.prepare("SELECT sqlite_version() AS version").get().version; }
    finally { db.close(); }
    const engine = engineLayout(root, platform, arch);
    const files = [
      ["electron", "Electron", process.execPath, process.versions.electron],
      ["node", "Node.js", process.execPath, process.versions.node],
      ["sqlite", "SQLite", "node:sqlite", sqlite],
      ["prime-agent", "Prime Agent · upstream agent loop", path.join(nativeResources || path.dirname(root),"prime-agent",exe("agoragentic-pa-runner", platform)), "0.10.5"],
      ["pi", "Pi agent runtime", path.join(__dirname, "..", "node_modules", "@earendil-works", "pi-agent-core", "dist", "index.js"), "1.5.2"],
      ["starter-cpu", "llama.cpp · CPU", engine.cpu.binary],
      // Windows bundles a separate Vulkan build; on Apple Silicon the one macOS build also runs on Metal.
      ...(engine.gpu?.backend === "vulkan" ? [["starter-vulkan", "llama.cpp · Vulkan", engine.gpu.binary]] : []),
      ...(engine.gpu?.backend === "metal" ? [["starter-metal", "llama.cpp · Metal", engine.gpu.binary]] : []),
    ];
    return files.map(([id, label, file, version]) => ({
      id, label, kind:"bundled", path:file, version,
      present: id === "sqlite" || fs.existsSync(file),
    }));
  }
  async function selected() {
    const settings = getState?.().settings || {};
    const endpoint = localEndpoint(settings.endpoint);
    if (settings.provider !== "server" || !endpoint || !settings.model) return { configured: false, runnable: false, reason: "No loopback model server selected." };
    try {
      const response = await request(endpoint.href.replace(/\/$/, "") + "/models", { redirect: "error", signal: AbortSignal.timeout(2500) });
      if (!response.ok) return { configured: true, runnable: false, endpoint: endpoint.origin, model: settings.model, reason: "Model server returned HTTP " + response.status + "." };
      const body = await response.json();
      const models = Array.isArray(body.data) ? body.data.map((x) => x.id).filter(Boolean) : [];
      return { configured: true, runnable: models.includes(settings.model), endpoint: endpoint.origin, model: settings.model, models, reason: models.includes(settings.model) ? "Selected model is available." : "Selected model was not advertised." };
    } catch {
      return { configured: true, runnable: false, endpoint: endpoint.origin, model: settings.model, reason: "Loopback model server did not respond." };
    }
  }
  async function probeServer(candidate) {
    const base = candidate.endpoint.endsWith("/") ? candidate.endpoint.slice(0, -1) : candidate.endpoint;
    try {
      const modelsResponse = await request(base + "/models", { redirect: "error", signal: AbortSignal.timeout(2500) });
      if (!modelsResponse.ok) return { ...candidate, detected: true, runnable: false, reason: "Model server returned HTTP " + modelsResponse.status + "." };
      const modelBody = await modelsResponse.json();
      const models = Array.isArray(modelBody.data) ? modelBody.data.map((x) => String(x.id || "")).filter(Boolean) : [];
      if (!models.length) return { ...candidate, detected: true, runnable: false, models, reason: "No models were advertised." };
      const model = models[0];
      const response = await request(base + "/chat/completions", { method: "POST", redirect: "error", signal: AbortSignal.timeout(60000), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with READY only." }], max_tokens: 8, temperature: 0, stream: false }) });
      if (!response.ok) return { ...candidate, detected: true, runnable: false, models, model, reason: "Chat test returned HTTP " + response.status + "." };
      const body = await response.json();
      if (!body.choices?.[0]?.message?.content?.trim()) return { ...candidate, detected: true, runnable: false, models, model, reason: "Chat test returned no text." };
      const proof = randomUUID();
      proofs.set(proof, { endpoint: candidate.endpoint, model, at: Date.now() });
      return { ...candidate, detected: true, runnable: true, models, model, proof, reason: "Connected and passed a local chat test." };
    } catch { return { ...candidate, detected: false, runnable: false, reason: "Loopback server did not respond." }; }
  }
  return async function rpc(action, p = {}) {
    if (action === "inventory" || action === "snapshot") {
      const [builtins, external, server] = await Promise.all([bundled(), Promise.all(EXTERNAL.map(async ([id, label, command, args]) => ({ id, label, kind: "external", command, ...(await version(command, args, runProbe)) }))), selected()]);
      return { appVersion, resources: root, builtins, external, selectedServer: server, mode:getState?.().agentRuntime || "prime" };
    }
    if (action === "verify" || action === "prepare") {
      const inv = await rpc("inventory");
      const missing = inv.builtins.filter((x) => ["starter-cpu", "starter-vulkan", "starter-metal"].includes(x.id) && !x.present).map((x) => x.id);
      return { ok: missing.length === 0, action, missing, checkedAt: new Date().toISOString(), inventory: inv };
    }
    if (action === "setRuntime") {
      if (!["prime", "pi", "desktop"].includes(p.mode) || !setRuntime) throw Error("Choose an available agent runtime.");
      setRuntime(p.mode);
      return {mode:p.mode};
    }
    if (action === "discoverServers") {
      proofs.clear();
      return Promise.all(endpoints.map(probeServer));
    }
    if (action === "selectServer") {
      const proof = proofs.get(String(p.proof || ""));
      if (!proof || Date.now() - proof.at > 60000 || proof.endpoint !== p.endpoint || proof.model !== p.model)
        throw new Error("Run the local server test again before selecting it.");
      if (typeof selectServer !== "function") throw new Error("Server selection is unavailable.");
      proofs.delete(String(p.proof));
      await selectServer({ endpoint: proof.endpoint, model: proof.model });
      return { selected: true, endpoint: proof.endpoint, model: proof.model };
    }
    throw new Error("Unknown desktop runtime action.");
  };
}
module.exports = { createDesktopRuntimes, localEndpoint };

