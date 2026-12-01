"use strict";
// OpenSet LLM (github.com/opensetlabs/openset-llm, MIT): a CPU inference engine for ternary models, for PCs with no
// graphics card. It has no Windows build, so it runs in WSL2 (Ubuntu) and serves an OpenAI-style API on
// 127.0.0.1:8080. Desktop checks the PC, shows the install steps for the user to run in their own Ubuntu terminal
// (the installer downloads about 7 GB, so the user starts it), then starts, stops and connects to the server.
const { execFile, spawn } = require("node:child_process");

const PORT = 8080;
const ENDPOINT = "http://127.0.0.1:" + PORT + "/v1";
const MODEL = "openset-llm";
// The installer is pinned to the v0.3.5 release commit, so the script and engine Desktop installs can't change under it.
const VERSION = "v0.3.5";
const COMMIT = "8732da8a1e71b9f4b653649fa155d2fb6ecc9456";
const INSTALL = "export OPENSET_LLM_VERSION=" + VERSION + "; curl -fsSL https://raw.githubusercontent.com/opensetlabs/openset-llm/" + COMMIT + "/get.sh | bash";
// What the person agrees to before Desktop installs it (from reading the installer, which Desktop doesn't change).
const DISCLOSURE = [
  "Downloads OpenSet LLM " + VERSION + " from GitHub and its model (Ternary Bonsai 27B, about 7 GB) from Hugging Face. Needs about 15 GB free.",
  "Installs only inside Ubuntu (WSL2), in your Ubuntu home folder: ~/.local/bin/openset-llm, ~/.local/share/openset-llm and ~/.openset-llm. Windows itself isn't changed.",
  "If Ubuntu allows it without a password, it installs build tools with apt; otherwise it uses a private Python environment.",
  "It runs the project's own installer and engine, open source (MIT) but new and from a small team. The engine is checked against the release's checksums; the model isn't checked.",
  "It sends nothing about you anywhere; downloads only. You can remove it any time from this card.",
];
const env = { ...process.env, WSL_UTF8: "1" };
// Commands go to bash with wsl --exec: plain "wsl -- cmd" runs them through a shell first, which expands $VARS early.
// The installer puts its launcher in ~/.local/bin, which Ubuntu doesn't put on PATH for every user (root, for one).
const FIND = 'B="$(command -v openset-llm || true)"; [ -n "$B" ] || { [ -x "$HOME/.local/bin/openset-llm" ] && B="$HOME/.local/bin/openset-llm"; }';

function run(file, args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, env, maxBuffer: 1 << 20 }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: String(stdout || "").replace(/\0/g, ""), err: String(stderr || "").replace(/\0/g, "") }));
  });
}

// The CPU path it will take, by the project's own kernels: AVX-512 (VNNI + VBMI) is fast, AVX2 is the common one.
function cpuPath(flags) {
  if (/\bavx512_vnni\b/.test(flags) && /\bavx512_vbmi\b/.test(flags)) return { id: "avx512", label: "Fast path (AVX-512)", note: "About 17-20 words a second on the project's tests." };
  if (/\bavx2\b/.test(flags)) return { id: "avx2", label: "Standard path (AVX2)", note: "Most home PCs. Measured on an Intel Core i9 laptop: loads in about 30 s, then about 3-4 words a second, so a short answer takes 10-20 s. Fine for short chats, slow for long answers." };
  return { id: "slow", label: "Slow path", note: "This processor lacks AVX2; the project calls this path slow." };
}

function createOpensetLlm({ platform = process.platform, runCmd = run, spawnImpl = spawn, fetchImpl = globalThis.fetch, hasGpu = async () => false, onState = () => {} } = {}) {
  let child = null, starting = false, serverTail = [];
  // A running or finished install: its progress lines (latest 300), and how it ended.
  let install = null;

  async function health() {
    try {
      const r = await fetchImpl("http://127.0.0.1:" + PORT + "/v1/models", { signal: AbortSignal.timeout(1500) });
      return r.ok;
    } catch { return false; }
  }

  async function distro() {
    const st = await runCmd("wsl.exe", ["-l", "-q"], 10000);
    if (!st.ok) return null;
    const names = st.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    return names.find((n) => /^ubuntu/i.test(n)) || null;
  }
  const inWsl = (d, script, timeout) => runCmd("wsl.exe", ["-d", d, "--exec", "bash", "-lc", script], timeout);

  // Everything the setup card needs to say, checked fresh.
  async function check() {
    const gpu = await hasGpu().catch(() => false);
    if (platform !== "win32") return { supported: false, reason: "This option is set up for Windows (through WSL2) here. On Linux, run OpenSet LLM directly and connect it as your own server.", gpu };
    const running = await health();
    const d = await distro();
    if (!d) return { supported: true, wsl: false, gpu, running, steps: steps(null), reason: "WSL2 with Ubuntu isn't set up yet.", install: installStatus(), disclosure: DISCLOSURE, version: VERSION };
    const probe = await inWsl(d, FIND + '; [ -n "$B" ] && echo INSTALLED; ' + "grep -m1 '^flags' /proc/cpuinfo; grep -m1 '^MemTotal' /proc/meminfo; ldd --version | head -1", 30000);
    const flags = (probe.out.match(/^flags.*$/m) || [""])[0];
    const memGB = Math.round(Number((probe.out.match(/^MemTotal:\s*(\d+)/m) || [0, 0])[1]) / 1048576);
    const glibc = Number((probe.out.match(/(\d+\.\d+)\s*$/m) || [0, 0])[1]);
    return {
      supported: true, wsl: true, distro: d, installed: /INSTALLED/.test(probe.out), running, gpu,
      cpu: cpuPath(flags), wslMemoryGB: memGB, enoughMemory: memGB >= 8, glibcOk: glibc >= 2.35,
      starting, endpoint: ENDPOINT, model: MODEL, steps: steps(d, memGB), install: installStatus(), disclosure: DISCLOSURE, version: VERSION,
    };
  }

  function steps(d, memGB = 0) {
    const out = [];
    if (!d) out.push({ text: "In PowerShell, install Ubuntu for WSL2 (restart if Windows asks):", command: "wsl --install -d Ubuntu-24.04" });
    if (!d || memGB < 8) out.push({ text: "Give WSL at least 8 GB of memory: in %USERPROFILE%\\.wslconfig put these two lines, then run wsl --shutdown.", command: "[wsl2]\nmemory=10GB" });
    out.push({ text: "In the Ubuntu terminal, install OpenSet LLM. It downloads about 7 GB (its model, Ternary Bonsai 27B) and needs about 15 GB free.", command: INSTALL });
    out.push({ text: "Come back here and press Start." });
    return out;
  }

  async function start() {
    if (await health()) { onState(); return { running: true }; }
    if (child || starting) return { running: false, starting: true };
    const d = await distro();
    if (!d) throw Error("Set up WSL2 with Ubuntu first.");
    const installed = await inWsl(d, FIND + '; [ -n "$B" ] && echo yes', 15000);
    if (!/yes/.test(installed.out)) throw Error("OpenSet LLM isn't installed in Ubuntu yet. Run the install step first.");
    starting = true; onState();
    // "serve --no-webui": the API only (plain "openset-llm" also opens a chat page in a browser).
    serverTail = [];
    child = spawnImpl("wsl.exe", ["-d", d, "--exec", "bash", "-lc", FIND + '; exec "$B" serve --no-webui 2>&1'], { windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] });
    const keep = (chunk) => { for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) serverTail.push(line.trim().slice(0, 300)); serverTail = serverTail.slice(-15); };
    child.stdout?.on("data", keep); child.stderr?.on("data", keep);
    child.on("exit", () => { child = null; starting = false; onState(); });
    // Loading a 6 GB model on a CPU takes a while; wait up to three minutes for the API to answer.
    for (let i = 0; i < 90; i++) {
      if (await health()) { starting = false; onState(); return { running: true }; }
      if (!child) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    starting = false; onState();
    if (await health()) return { running: true };
    throw Error("OpenSet LLM didn't start." + (serverTail.length ? " It said: " + serverTail.slice(-4).join(" / ") : " Open Ubuntu and run openset-llm serve to see what it says."));
  }

  async function stop() {
    const d = await distro();
    try { child?.kill(); } catch {}
    child = null; starting = false;
    // Its server runs inside WSL; end the OpenSet processes there (and only those).
    if (d) await inWsl(d, "pkill -f openset-llm; pkill -f 'llama-server.*openset' ; true", 15000);
    onState();
    return { running: await health() };
  }

  // Install, only after the person agreed in the card. Runs the pinned installer in Ubuntu and keeps its output.
  async function installStart({ agreed } = {}) {
    if (agreed !== true) throw Error("Read what the install does and agree first.");
    if (install?.running) return installStatus();
    const d = await distro();
    if (!d) throw Error("Set up Ubuntu in WSL2 first.");
    install = { running: true, lines: [], code: null, startedAt: new Date().toISOString(), cancelled: false };
    const proc = spawnImpl("wsl.exe", ["-d", d, "--exec", "bash", "-lc", INSTALL + " 2>&1"], { windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] });
    install.proc = proc;
    let partial = "";
    const take = (chunk) => {
      partial += String(chunk).replace(/\u0000/g, "");
      // Progress bars rewrite one line with carriage returns; keep the newest version of it.
      const parts = partial.split(/\r?\n/); partial = parts.pop();
      for (const p of parts) { const line = p.split("\r").pop().trim(); if (line) install.lines.push(line.slice(0, 300)); }
      if (install.lines.length > 300) install.lines = install.lines.slice(-300);
      install.current = partial.split("\r").pop().trim().slice(0, 300);
      onState();
    };
    proc.stdout?.on("data", take); proc.stderr?.on("data", take);
    proc.on("exit", (code) => { install.running = false; install.code = code; delete install.proc; onState(); });
    proc.on("error", (e) => { install.running = false; install.code = -1; install.lines.push(e.message); delete install.proc; onState(); });
    onState();
    return installStatus();
  }
  function installStatus() {
    if (!install) return { running: false, started: false };
    return { started: true, running: install.running, code: install.code, cancelled: install.cancelled, ok: install.code === 0, lines: install.lines.slice(-12), current: install.current || "", startedAt: install.startedAt };
  }
  async function installCancel() {
    if (!install?.running) return installStatus();
    install.cancelled = true;
    try { install.proc?.kill(); } catch {}
    const d = await distro();
    if (d) await inWsl(d, "pkill -f 'openset-llm.*get.sh|install.sh --prebuilt|curl -fsSL.*(openset|huggingface)' ; true", 15000);
    return installStatus();
  }
  // No Ubuntu yet: Windows installs it with its own administrator prompt (the person approves it there); a restart may follow.
  function installUbuntu() {
    spawnImpl("powershell.exe", ["-NoProfile", "-Command", "Start-Process -Verb RunAs -FilePath wsl.exe -ArgumentList 'install','-d','Ubuntu-24.04'"], { windowsHide: true, detached: true, stdio: "ignore" }).unref?.();
    return { started: true };
  }

  return { check, start, stop, health, installStart, installStatus, installCancel, installUbuntu, ENDPOINT, MODEL, INSTALL, DISCLOSURE, VERSION };
}

module.exports = { createOpensetLlm, cpuPath, ENDPOINT, MODEL, INSTALL, DISCLOSURE, VERSION };
