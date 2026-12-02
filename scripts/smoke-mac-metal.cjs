"use strict";
const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");

function execBounded(file, args, timeoutMs, cwd) {
  const began = Date.now();
  return new Promise((resolve) => {
    execFile(file, args, { cwd, timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true, maxBuffer: 256 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error && typeof error.code === "number" ? error.code : error ? -1 : 0,
        errorCode: error?.code || null, errorMessage: String(error?.message || "").slice(-4000), signal: error?.signal || null,
        killed: error?.killed === true, elapsedMs: Date.now() - began, stdout: String(stdout || "").slice(-12000), stderr: String(stderr || "").slice(-12000) });
    });
  });
}
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}
async function probeMacMetal(resources) {
  const receipt = {};
  if (process.platform !== "darwin" || process.arch !== "arm64") return { status: "not-applicable" };
  const binary = path.join(resources, "llama-server"), model = path.join(resources, "starter.gguf");
  assert.ok(fs.existsSync(binary) && fs.existsSync(model), "the packaged native engine and starter must exist");
  // The fresh macOS runner measured 24 seconds for its first native device
  // discovery (127 ms warm). Allow bounded cold initialization, retaining the
  // actual exit/timeout diagnostics rather than flattening them into -1.
  const devices = await execBounded(binary, ["--list-devices"], 60000, resources);
  receipt.metalDiscovery = devices;
  if (devices.code !== 0) {
    const error = Error("The packaged engine must complete GPU discovery.");
    error.metalDiagnostics = receipt;
    throw error;
  }
  const advertised = (devices.stdout + "\n" + devices.stderr).split(/\r?\n/).find(line => /^\s*(?:MTL|Metal)\d*:\s*\S/i.test(line));
  if (!advertised) return { status: "unavailable", reason: "No Metal device advertised by the packaged engine on this host.", discovery: devices };
  const port = await freePort(), token = require("node:crypto").randomBytes(24).toString("hex");
  const child = spawn(binary, ["--model", model, "--host", "127.0.0.1", "--port", String(port), "--alias", "agoragentic-metal-smoke", "--ctx-size", "2048", "--parallel", "1", "--no-webui", "--gpu-layers", "all", "--verbosity", "4"], { cwd: resources, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LLAMA_API_KEY: token } });
  let stderr = "", stdout = "", failure, closed = false, offload = null;
  child.on("error", error => { failure = error; });
  const ended = new Promise(resolve => child.once("close", () => { closed = true; resolve(); }));
  child.stderr.on("data", chunk => {
    const log = stderr.slice(-200) + chunk.toString();
    offload = log.match(/offloaded\s+(\d+)\/(\d+)\s+layers/i) || offload;
    stderr = (stderr + chunk.toString()).slice(-12000);
  });
  child.stdout.on("data", chunk => {
    const log = stdout.slice(-200) + chunk.toString();
    offload = log.match(/offloaded\s+(\d+)\/(\d+)\s+layers/i) || offload;
    stdout = (stdout + chunk.toString()).slice(-12000);
  });
  const base = "http://127.0.0.1:" + port + "/v1";
  try {
    let ready = false;
    for (let i = 0; i < 120; i++) {
      if (failure) throw failure;
      if (closed) throw Error("The Metal engine exited during startup.");
      try { const response = await fetch(base + "/models", { headers: { authorization: "Bearer " + token }, signal: AbortSignal.timeout(500) }); if (response.ok && (await response.json()).data?.some(item => item.id === "agoragentic-metal-smoke")) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(ready, "the advertised Metal device must load the starter");
    const response = await fetch(base + "/chat/completions", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ model: "agoragentic-metal-smoke", messages: [{ role: "user", content: "Reply with only hello." }], max_tokens: 16, stream: false }), signal: AbortSignal.timeout(30000) });
    const json = await response.json(), reply = String(json.choices?.[0]?.message?.content || "").trim();
    assert.ok(response.ok && reply, "Metal inference must return a real reply");
    assert.ok(offload && Number(offload[1]) > 0, "Metal inference must actually offload layers");
    return { status: "tested", backend: "metal", device: advertised.trim(), offload: offload[0], discovery: devices, reply };
  } catch (error) {
    error.metalDiagnostics = { ...receipt, offload: offload?.[0] || null, stdout: stdout.split(token).join("[redacted]"), stderr: stderr.split(token).join("[redacted]") };
    throw error;
  } finally {
    if (!closed) child.kill();
    let timer;
    await Promise.race([ended, new Promise(resolve => { timer = setTimeout(resolve, 3000); })]);
    clearTimeout(timer);
    if (!closed) {
      child.kill("SIGKILL");
      await Promise.race([ended, new Promise(resolve => { timer = setTimeout(resolve, 3000); })]);
      clearTimeout(timer);
      if (!closed) { child.unref(); child.stdout.destroy(); child.stderr.destroy(); throw Error("Metal smoke cleanup could not confirm process exit."); }
    }
  }
}

module.exports = { probeMacMetal };
if (require.main === module) probeMacMetal(path.resolve(process.argv[2])).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => { console.error(error.stack); console.error(JSON.stringify(error.metalDiagnostics || {}, null, 2)); process.exitCode = 1; });
