"use strict";
// Inference through the subscriptions you already pay for, the way Linger does it: the Codex CLI (signed in with
// ChatGPT) and Claude Code (signed in with Claude) run the request with your plan. For each runtime we find the CLI
// (PATH, npm's folder, and Claude Desktop's own copy), read its version, ask who is signed in, and list the models the
// plan offers with their reasoning levels. Status is Ready, Update needed, Sign-in required or Not installed.
// Requests run in an empty folder. Claude disables built-in tools and supplies an empty MCP configuration;
// Codex uses read-only mode, where CLI tools and user configuration can still apply. Desktop exposes only
// their answer in this route. The text goes to the provider, so chat asks before moving a conversation there.
const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const RUNTIMES = {
  codex: { label: "Codex", command: "codex", minimum: "0.120.0", signIn: "Run `codex login` in a terminal and sign in with ChatGPT." },
  claude: { label: "Claude Code", command: "claude", minimum: "2.0.0", signIn: "Run `claude` in a terminal and use /login to sign in with your Claude plan." },
};
const MODEL_ID = /^[A-Za-z0-9._:\-\[\]]{1,80}$/;
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
const CLAUDE_FALLBACK = [
  { id: "sonnet", label: "Sonnet (latest)", efforts: ["low", "medium", "high"] },
  { id: "opus", label: "Opus (latest)", efforts: ["low", "medium", "high"] },
  { id: "haiku", label: "Haiku (latest)", efforts: [] },
];

function versionOf(text) { const m = String(text || "").match(/(\d+)\.(\d+)\.(\d+)/); return m ? m.slice(1, 4).map(Number) : null; }
function atLeast(v, min) { const a = versionOf(v), b = versionOf(min); if (!a || !b) return false; for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true; }

// Windows npm shims are .cmd files, which need a shell; arguments here are fixed or validated, and prompts go on stdin.
function run(exe, args, { input, timeoutMs = 20000, cwd, onLine, signal } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const shell = /\.(cmd|bat)$/i.test(exe);
    const child = spawn(shell ? '"' + exe + '"' : exe, args, { cwd, shell, windowsHide: true, env: { ...process.env, NO_COLOR: "1" } });
    let out = "", err = "", done = false, buf = "";
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) reject(signal.reason);
      else resolve({ code, out, err });
    };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(-1); }, timeoutMs);
    const abort = () => { try { child.kill(); } catch {} };
    child.stdout.on("data", (d) => {
      out += d; if (out.length > 4e6) out = out.slice(-2e6);
      if (onLine) { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { if (onLine(line, child) === true) { try { child.kill(); } catch {} finish(0); } } catch {} } }
    });
    child.stderr.on("data", (d) => { err += d; if (err.length > 2e5) err = err.slice(-1e5); });
    child.on("error", () => finish(-1));
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => {});
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    if (input !== undefined) { child.stdin.write(input); }
    if (!onLine || input !== undefined) child.stdin.end?.();
  });
}

function candidates(kind) {
  const list = [];
  const names = process.platform === "win32" ? [RUNTIMES[kind].command + ".cmd", RUNTIMES[kind].command + ".exe", RUNTIMES[kind].command] : [RUNTIMES[kind].command];
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) for (const n of names) list.push(path.join(dir, n));
  if (process.env.APPDATA) {
    for (const n of names) list.push(path.join(process.env.APPDATA, "npm", n));
    // Claude Desktop keeps versioned copies of Claude Code under %APPDATA%\Claude\claude-code\<version>\claude.exe.
    if (kind === "claude") {
      const root = path.join(process.env.APPDATA, "Claude", "claude-code");
      try { for (const v of fs.readdirSync(root).sort().reverse()) list.push(path.join(root, v, "claude.exe")); } catch {}
    }
  }
  // Claude Desktop on macOS keeps its copies under ~/Library/Application Support/Claude/claude-code/<version>/claude.
  if (kind === "claude" && process.platform === "darwin" && process.env.HOME) {
    const root = path.join(process.env.HOME, "Library", "Application Support", "Claude", "claude-code");
    try { for (const v of fs.readdirSync(root).sort().reverse()) list.push(path.join(root, v, "claude")); } catch {}
  }
  const seen = new Set();
  return list.filter((p) => { const k = p.toLowerCase(); if (seen.has(k)) return false; seen.add(k); try { return fs.statSync(p).isFile(); } catch { return false; } });
}

async function codexAccountAndModels(exe) {
  const result = { signedIn: null, plan: null, models: [] };
  const send = (child, o) => { try { child.stdin.write(JSON.stringify(o) + "\n"); } catch {} };
  let got = 0;
  await new Promise((resolve) => {
    const shell = /\.(cmd|bat)$/i.test(exe);
    const child = spawn(shell ? '"' + exe + '"' : exe, ["app-server", "--listen", "stdio://"], { shell, windowsHide: true });
    let buf = "";
    const end = () => { clearTimeout(timer); try { child.kill(); } catch {} resolve(); };
    const timer = setTimeout(end, 25000);
    child.on("error", end);
    child.on("close", end);
    child.stdin.on("error", end);
    child.stdout.on("data", (d) => {
      buf += d; let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) { send(child, { method: "initialized" }); send(child, { id: 2, method: "account/read", params: { refreshToken: false } }); send(child, { id: 3, method: "model/list", params: { limit: 50, includeHidden: false } }); }
        if (m.id === 2) { const r = m.result; result.signedIn = r ? (r.requiresOpenaiAuth === false || !!r.account?.type) : null; result.plan = r?.account?.type || null; got++; }
        if (m.id === 3) {
          for (const x of m.result?.data || []) if (MODEL_ID.test(x.id || "")) result.models.push({ id: x.id, label: x.displayName || x.id, efforts: (x.supportedReasoningEfforts || []).map((e) => e.reasoningEffort).filter((e) => EFFORTS.includes(e)), defaultEffort: x.defaultReasoningEffort || null, isDefault: !!x.isDefault, description: x.description || "" });
          got++;
        }
        if (got >= 2) end();
      }
    });
    send(child, { id: 1, method: "initialize", params: { clientInfo: { name: "agoragentic-desktop", version: "1" }, capabilities: null } });
  });
  return result;
}

async function claudeModels(exe) {
  const models = [];
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config", "--mcp-config", '"{\\"mcpServers\\":{}}"', "--tools", '""'];
  const request = JSON.stringify({ type: "control_request", request_id: "agoragentic-catalog", request: { subtype: "initialize" } }) + "\n";
  await run(exe, args, { input: request, timeoutMs: 20000, onLine: (line) => {
    const j = JSON.parse(line);
    if (j.type !== "control_response") return false;
    for (const e of j.response?.response?.models || []) {
      const id = MODEL_ID.test(e.value || "") ? e.value : e.resolvedModel;
      if (!MODEL_ID.test(id || "")) continue;
      models.push({ id, label: e.displayName || id, efforts: e.supportsEffort === false ? [] : (e.supportedEffortLevels || []).filter((x) => EFFORTS.includes(x)), isDefault: e.value === "default" });
    }
    return true;
  } });
  return models;
}

// Windows can hold the folder open for a moment while the CLI exits.
function removeLater(dir, tries = 6) {
  try { fs.rmSync(dir, { recursive: true, force: true }); }
  catch { if (tries > 0) setTimeout(() => removeLater(dir, tries - 1), 1500).unref?.(); }
}

const DISCOVERY_TTL_MS = 5 * 60 * 1000;
const VERSION_PROBE_TIMEOUT_MS = 5000;

async function boundedMap(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function createSubscriptionRuntimes({ now = () => Date.now(), runImpl = run, candidatesImpl = candidates } = {}) {
  let cache = null, pending = null;

  async function inspect(kind) {
    const def = RUNTIMES[kind];
    const found = candidatesImpl(kind);
    if (!found.length) return { id: kind, label: def.label, status: "not_installed", message: "Install " + def.label + " to use your subscription.", models: [] };
    // The newest copy wins (PATH, npm, or Claude Desktop's own).
    let best = null;
    const probes = await boundedMap(found, 4, (exe) => runImpl(exe, ["--version"], { timeoutMs: VERSION_PROBE_TIMEOUT_MS }));
    for (let i = 0; i < found.length; i++) {
      const exe = found[i], v = probes[i];
      const version = (String(v.out).match(/\d+\.\d+\.\d+/) || [])[0];
      if (version && (!best || atLeast(version, best.version))) best = { exe, version };
    }
    if (!best) return { id: kind, label: def.label, status: "error", message: def.label + " didn't report its version.", models: [] };
    const base = { id: kind, label: def.label, version: best.version, path: best.exe };
    if (!atLeast(best.version, def.minimum)) return { ...base, status: "update_needed", message: def.label + " " + best.version + " is older than " + def.minimum + ". Update it, then refresh.", models: [] };
    if (kind === "codex") {
      const r = await codexAccountAndModels(best.exe);
      if (r.signedIn === false) return { ...base, status: "sign_in_required", message: def.signIn, models: [] };
      if (r.signedIn === null) return { ...base, status: "error", message: "Couldn't check the Codex sign-in.", models: [] };
      return { ...base, status: "ready", plan: r.plan, models: r.models };
    }
    const auth = await runImpl(best.exe, ["auth", "status", "--json"], { timeoutMs: 20000 });
    let loggedIn = null;
    try { loggedIn = JSON.parse(String(auth.out).trim()).loggedIn; } catch {}
    if (loggedIn === false) return { ...base, status: "sign_in_required", message: def.signIn, models: [] };
    if (loggedIn !== true) return { ...base, status: "error", message: "Couldn't check the Claude Code sign-in.", models: [] };
    const models = await claudeModels(best.exe).catch(() => []);
    return { ...base, status: "ready", models: models.length ? models : CLAUDE_FALLBACK };
  }

  async function discover({ refresh = false } = {}) {
    if (!refresh && cache && now() - cache.at < DISCOVERY_TTL_MS) return cache.list;
    pending ??= (async () => {
      const list = await Promise.all(Object.keys(RUNTIMES).map(async (kind) => {
        try { return await inspect(kind); }
        catch (e) { return { id: kind, label: RUNTIMES[kind].label, status: "error", message: e.message, models: [] }; }
      }));
      cache = { at: now(), list };
      return list;
    })().finally(() => { pending = null; });
    return pending;
  }
  const publicList = (list) => list.map(({ path: _p, ...r }) => r);

  // The model picker must not wait on CLI startup, account reads or model catalog calls.
  // A snapshot returns the last completed result and starts one coalesced background refresh.
  function snapshot({ refresh = false } = {}) {
    const fresh = !!cache && now() - cache.at < DISCOVERY_TTL_MS;
    const shouldCheck = refresh || !fresh;
    if (shouldCheck) void discover({ refresh }).catch(() => {});
    const list = cache?.list || Object.keys(RUNTIMES).map((id) => ({
      id, label: RUNTIMES[id].label, status: "checking", message: "Checking " + RUNTIMES[id].label + "…", models: [],
    }));
    return { list: publicList(list), checking: !!pending || shouldCheck };
  }

  // One answer from a subscription model. Messages are flattened into one prompt (system, then the conversation).
  async function complete({ runtime, model, effort, messages, timeoutMs = 240000, signal }) {
    signal?.throwIfAborted();
    const list = await discover();
    signal?.throwIfAborted();
    const r = list.find((x) => x.id === runtime);
    if (!r || r.status !== "ready") throw Error((r?.label || runtime) + " isn't ready: " + (r?.message || "not found"));
    if (!MODEL_ID.test(model || "")) throw Error("Choose a model for " + r.label + ".");
    if (effort && !EFFORTS.includes(effort)) throw Error("Unknown reasoning level.");
    const prompt = messages.map((m) => (m.role === "system" ? "Instructions:\n" : m.role === "assistant" ? "Assistant:\n" : "User:\n") + m.content).join("\n\n") + "\n\nReply to the last User message.";
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "agoragentic-sub-"));
    try {
      if (runtime === "codex") {
        const args = ["exec", "--json", "--skip-git-repo-check", "-s", "read-only", "-m", model, ...(effort ? ["-c", "model_reasoning_effort=" + effort] : []), "-"];
        let text = "", usage = null, error = "";
        const res = await runImpl(r.path, args, { input: prompt, timeoutMs, cwd, signal, onLine: (line) => {
          const j = JSON.parse(line);
          if (j.type === "item.completed" && j.item?.type === "agent_message") text = j.item.text || text;
          if (j.type === "turn.completed") { usage = j.usage || null; return true; }
          if (j.type === "turn.failed" || j.type === "error") { error = j.error?.message || j.message || "Codex failed."; return true; }
          return false;
        } });
        signal?.throwIfAborted();
        if (error) throw Error(error);
        if (!text) throw Error(res.code === -1 ? "Codex timed out." : "Codex returned no answer.");
        return { text, usage, model, runtime };
      }
      const args = ["-p", "--output-format", "json", "--model", model, ...(effort ? ["--effort", effort] : []), "--no-session-persistence", "--strict-mcp-config", "--mcp-config", '"{\\"mcpServers\\":{}}"', "--tools", '""'];
      const res = await runImpl(r.path, args, { input: prompt, timeoutMs, cwd, signal });
      signal?.throwIfAborted();
      let j = null; try { j = JSON.parse(String(res.out).trim().split("\n").pop()); } catch {}
      if (!j || j.is_error || typeof j.result !== "string") throw Error(j?.result || "Claude Code returned no answer.");
      return { text: j.result, usage: j.usage || null, model, runtime };
    } finally { removeLater(cwd); }
  }

  async function rpc(action, p = {}) {
    if (action === "list") return publicList(await discover({ refresh: !!p.refresh }));
    if (action === "snapshot") return snapshot({ refresh: !!p.refresh });
    throw Error("Unknown subscription runtime action.");
  }
  return { rpc, discover, complete };
}

module.exports = { createSubscriptionRuntimes, atLeast, RUNTIMES };
