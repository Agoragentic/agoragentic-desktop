"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createOpensetLlm, cpuPath } = require("../src/openset-llm.cjs");

const fakeWsl = ({ installed = true, flags = "flags : fpu avx2 fma", memKb = 16 * 1048576, distros = "Ubuntu-24.04\n" } = {}) => async (file, args) => {
  if (args[0] === "-l") return { ok: true, out: distros };
  const script = args.at(-1);
  if (/echo INSTALLED/.test(script)) return { ok: true, out: (installed ? "INSTALLED\n" : "") + flags + "\nMemTotal:       " + memKb + " kB\nldd (Ubuntu GLIBC 2.39-0ubuntu8) 2.39\n" };
  if (/echo yes/.test(script)) return { ok: true, out: installed ? "yes" : "" };
  return { ok: true, out: "" };
};

test("the CPU path follows the project's kernels", () => {
  assert.equal(cpuPath("avx2 avx512_vnni avx512_vbmi").id, "avx512");
  assert.equal(cpuPath("sse4_2 avx2 fma").id, "avx2");
  assert.equal(cpuPath("sse4_2").id, "slow");
});

test("check reports WSL, memory, CPU path, install and running state", async () => {
  const o = createOpensetLlm({ platform: "win32", runCmd: fakeWsl(), fetchImpl: async () => ({ ok: false }) });
  const s = await o.check();
  assert.equal(s.wsl, true); assert.equal(s.distro, "Ubuntu-24.04"); assert.equal(s.installed, true);
  assert.equal(s.wslMemoryGB, 16); assert.equal(s.enoughMemory, true); assert.equal(s.glibcOk, true);
  assert.equal(s.cpu.id, "avx2"); assert.equal(s.running, false);
});

test("with no Ubuntu, the steps start with installing it; with too little memory they include .wslconfig", async () => {
  const none = await createOpensetLlm({ platform: "win32", runCmd: fakeWsl({ distros: "" }), fetchImpl: async () => ({ ok: false }) }).check();
  assert.equal(none.wsl, false); assert.match(none.steps[0].command, /wsl --install -d Ubuntu-24.04/);
  const small = await createOpensetLlm({ platform: "win32", runCmd: fakeWsl({ memKb: 6 * 1048576 }), fetchImpl: async () => ({ ok: false }) }).check();
  assert.equal(small.enoughMemory, false); assert.ok(small.steps.some((x) => /memory=10GB/.test(x.command || "")));
});

test("start refuses until it's installed, and doesn't download anything itself", async () => {
  const spawned = [];
  const o = createOpensetLlm({ platform: "win32", runCmd: fakeWsl({ installed: false }), fetchImpl: async () => ({ ok: false }), spawnImpl: (...a) => { spawned.push(a); } });
  await assert.rejects(o.start(), /isn't installed/);
  assert.equal(spawned.length, 0);
});

test("start runs openset-llm in Ubuntu and waits for its API", async () => {
  let up = false; const spawned = [];
  const o = createOpensetLlm({ platform: "win32", runCmd: fakeWsl(), fetchImpl: async () => ({ ok: up }),
    spawnImpl: (file, args) => { spawned.push([file, args]); setTimeout(() => { up = true; }, 10); return { on() {}, kill() {} }; } });
  assert.deepEqual(await o.start(), { running: true });
  assert.deepEqual(spawned[0][1].slice(0, 5), ["-d", "Ubuntu-24.04", "--exec", "bash", "-lc"]);
  assert.match(spawned[0][1][5], /\.local\/bin\/openset-llm/); assert.match(spawned[0][1][5], /exec "\$B" serve --no-webui/);
});

const { EventEmitter } = require("node:events");
function fakeProc() { const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => { p.killed = true; }; return p; }

test("install runs only after the person agrees, uses the pinned installer, and shows progress", async () => {
  const procs = [];
  const o = createOpensetLlm({ platform: "win32", runCmd: fakeWsl({ installed: false }), fetchImpl: async () => ({ ok: false }), spawnImpl: (file, args) => { const p = fakeProc(); procs.push({ file, args, p }); return p; } });
  await assert.rejects(o.installStart({}), /agree first/);
  assert.equal(procs.length, 0);
  await o.installStart({ agreed: true });
  const { file, args, p } = procs[0];
  assert.equal(file, "wsl.exe"); assert.deepEqual(args.slice(0, 5), ["-d", "Ubuntu-24.04", "--exec", "bash", "-lc"]);
  assert.match(args[5], /OPENSET_LLM_VERSION=v0\.3\.5/);
  assert.match(args[5], /openset-llm\/8732da8a1e71b9f4b653649fa155d2fb6ecc9456\/get\.sh \| bash/, "pinned to the release commit, not main");
  p.stdout.emit("data", "Downloading engine\nmodel  10%\rmodel  55%\rmodel  90%");
  let st = o.installStatus();
  assert.equal(st.running, true); assert.deepEqual(st.lines, ["Downloading engine"]); assert.equal(st.current, "model  90%");
  p.stdout.emit("data", "\nDone. Run openset-llm\n"); p.emit("exit", 0);
  st = o.installStatus();
  assert.equal(st.running, false); assert.equal(st.ok, true); assert.deepEqual(st.lines.slice(-2), ["model  90%", "Done. Run openset-llm"]);
});

test("a failed install keeps its last lines; cancel stops it", async () => {
  let p;
  const o = createOpensetLlm({ platform: "win32", runCmd: fakeWsl({ installed: false }), fetchImpl: async () => ({ ok: false }), spawnImpl: () => (p = fakeProc()) });
  await o.installStart({ agreed: true });
  p.stderr.emit("data", "error: not enough disk space\n"); p.emit("exit", 1);
  assert.equal(o.installStatus().ok, false); assert.deepEqual(o.installStatus().lines, ["error: not enough disk space"]);
  await o.installStart({ agreed: true });
  const st = await o.installCancel();
  assert.equal(p.killed, true); assert.equal(st.cancelled, true);
});
