"use strict";

const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { htmlToText } = require("../src/web-search.cjs");

const FIXTURES = Object.freeze({
  static: { path: "/static", expected: "obscura-static-proof" },
  javascript: { path: "/javascript", expected: "obscura-js-proof" },
  dynamic: { path: "/dynamic", expected: "obscura-dynamic-proof" },
  todomvc: { path: "/todomvc", expected: "todos" },
  visibility: { path: "/visibility", expected: "Visible status visible-inline-proof" }
});
const REPS = 3;
// Cold startup includes native loading, profile creation and shutdown on a
// potentially busy disk. This watchdog is separate from the page read deadline.
const TIMEOUT_MS = 60_000;
const monitorScript = path.join(__dirname, "benchmark-obscura-monitor.py");

function arg(name, fallback) { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; }
let obscuraPath = arg("obscura");
const outputPath = arg("out", path.join(process.cwd(), "obscura-benchmark.json"));

function fixture(route) {
  if (route === "/static") return "<!doctype html><title>Static</title><main>obscura-static-proof</main>";
  if (route === "/javascript") return "<!doctype html><title>JavaScript</title><main id=out>loading</main><script>document.querySelector('#out').textContent='obscura-js-proof'</script>";
  if (route === "/dynamic") return "<!doctype html><title>Dynamic</title><main id=out>loading</main><script>setTimeout(()=>document.querySelector('#out').textContent='obscura-dynamic-proof',120)</script>";
  if (route === "/todomvc") return `<!doctype html><title>TodoMVC</title>
    <div id="app">Loading</div><script>
      document.querySelector('#app').innerHTML = '<section class="todoapp"><header><h1>todos</h1></header>' +
        '<main class="main" hidden=""><label>Toggle All Input</label><ul><li>hidden-todo-proof</li></ul></main></section>';
    </script>`;
  return `<!doctype html><title>Visibility</title><main>
    <p style="display:none"><span>display-none-proof</span></p>
    <p style="visibility:hidden">visibility-hidden-proof</p><p hidden>hidden-attribute-proof</p>
    <p>Visible status</p><p>visible-inline-proof</p></main>`;
}
function server() {
  return http.createServer((request, response) => {
    if (!Object.values(FIXTURES).some(item => item.path === request.url)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(fixture(request.url));
  });
}

function monitor(argv, profile) {
  // Do not inherit runner credentials, proxy flags, or the user's home.
  const env = { HOME: profile, USERPROFILE: profile, LOCALAPPDATA: profile, APPDATA: profile,
    TEMP: profile, TMPDIR: profile, TMP: profile, PYTHONDONTWRITEBYTECODE: "1", LANG: "en_US.UTF-8" };
  for (const key of ["SystemRoot", "PATH", "PYTHONPATH", "PATHEXT"])
    if (process.env[key]) env[key] = process.env[key];
  if (process.env.BENCHMARK_DEBUG) env.ELECTRON_ENABLE_LOGGING = "1";
  const python = process.env.PYTHON || "python";
  return new Promise((resolve, reject) => {
    const child = spawn(python, [monitorScript, "--command-json", JSON.stringify(argv), "--timeout-ms", String(TIMEOUT_MS)],
      { cwd: profile, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => {
      try {
        const prefix = "MONITOR_RESULT ";
        const line = stdout.split(/\r?\n/).find(item => item.startsWith(prefix));
        if (code || !line) throw Error("Measurement failed. " + stderr.slice(-450));
        const result = JSON.parse(line.slice(prefix.length));
        if (result.timedOut || result.exitCode !== 0 || !result.peakRssBytes || !result.samples)
          throw Error("Invalid engine run. " + JSON.stringify({ exit: result.exitCode, timeout: result.timedOut,
            elapsedMs: result.elapsedMs, samples: result.samples, detail: result.stderr.slice(-650), diagnostic: process.env.BENCHMARK_DEBUG ? result.stdout.slice(0,450) : undefined }));
        resolve(result);
      } catch (error) { reject(error); }
    });
  });
}

const { installRuntime, verifyRuntime, VERSION } = require("../src/obscura.cjs");
let versions;
async function trial(engine, origin, spec, warm = false) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "agora-obscura-"));
  const url = origin + spec.path;
  try {
    if (process.env.BENCHMARK_DEBUG) console.log("Starting", engine, spec.path, warm ? "warm" : "cold");
    const command = engine === "obscura"
      ? [obscuraPath, "fetch", url, "--dump", "html", "--wait-until", "networkidle0", "--timeout", "10", "--allow-private-network"]
      : [require("electron"), path.join(__dirname, "benchmark-obscura-electron.cjs"),
        new URL(origin).port, spec.path, warm ? "warm" : "cold", profile, "--user-data-dir=" + profile];
    const measured = await monitor(command, profile).catch(error => {
      throw Error(engine + " " + spec.path + ": " + error.message);
    });
    let value, elapsedMs = measured.elapsedMs;
    if (engine === "obscura") value = htmlToText(measured.stdout);
    else {
      const prefix = "OBSCURA_ELECTRON_RESULT ";
      const line = measured.stdout.split(/\r?\n/).find(item => item.startsWith(prefix));
      if (!line) throw Error("Missing Electron result. " + measured.stderr.slice(-450));
      const data = JSON.parse(line.slice(prefix.length));
      if (!data.ok || data.electron !== require("electron/package.json").version) throw Error("Unexpected Electron version or result");
      versions = { chromium: data.chromium, electron: data.electron, obscura: VERSION };
      value = warm ? data.warm : data;
      if (warm) elapsedMs = value.elapsedMs;
    }
    // Compare exact words against the same oracle for both engines. Chromium
    // uses body.innerText, independent of the HTML parser used by Desktop.
    const visible = spec.path === "/todomvc" ? value.text.trim().replace(/^# /, "") :
      spec.path === "/visibility" ? value.text.trim().replace(/\s+/g, " ") : value.text.trim();
    if (visible !== spec.expected) throw Error("Incorrect " + engine + " content for " + spec.path);
    if (process.env.BENCHMARK_DEBUG) console.log("Complete", engine, measured.elapsedMs, measured.samples);
    return { engine, fixture: spec.path, mode: warm ? "warm" : "cold", correct: true, elapsedMs,
      ...(warm ? {} : { peakRssBytes: measured.peakRssBytes, cpuMs: measured.cpuMs, samples: measured.samples }) };
  } finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }); }
}
function median(values) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}
async function main() {
  if (arg("install")) obscuraPath = await installRuntime(arg("install"));
  if (!obscuraPath || await verifyRuntime(path.dirname(obscuraPath)) !== obscuraPath)
    throw Error("Provide --install <scratch-dir> or --obscura <verified path>.");
  const web = server();
  await new Promise((resolve, reject) => web.listen(0, "127.0.0.1", resolve).once("error", reject));
  const origin = "http://127.0.0.1:" + web.address().port;
  const results = [];
  try {
    let alternate = false;
    for (const spec of Object.values(FIXTURES)) {
      for (let rep = 0; rep < REPS; rep++) {
        for (const engine of alternate ? ["electron", "obscura"] : ["obscura", "electron"])
          results.push(await trial(engine, origin, spec));
        alternate = !alternate;
      }
    }
    for (let rep = 0; rep < REPS; rep++) results.push(await trial("electron", origin, FIXTURES.javascript, true));
  } finally { web.close(); }
  const summary = {};
  for (const engine of ["obscura", "electron"]) {
    const rows = results.filter(r => r.engine === engine && r.mode === "cold");
    summary[engine] = { correct: rows.filter(r => r.correct).length, medianMs: median(rows.map(r => r.elapsedMs)),
      medianPeakMiB: +(median(rows.map(r => r.peakRssBytes)) / 1048576).toFixed(1),
      medianSampledCpuMs: median(rows.map(r => r.cpuMs)) };
  }
  summary.warmChromiumJsMs = +median(results.filter(r => r.mode === "warm").map(r => r.elapsedMs)).toFixed(2);
  const report = { schema: "agoragentic.desktop.obscura-benchmark.v2", generatedAt: new Date().toISOString(),
    platform: { os: process.platform, arch: process.arch, node: process.version }, versions, repetitions: REPS,
    scope: "Synthetic loopback. Cold includes startup through exit. Warm measures second JS navigation only. Visibility fixtures assert visible markers and reject hidden DOM/style content.",
    summary, results };
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + "\n");
  console.log("BENCHMARK " + JSON.stringify({ platform: report.platform, versions, summary, fixtures: Object.keys(FIXTURES), rows: results.length }));
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
