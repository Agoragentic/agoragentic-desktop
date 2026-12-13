"use strict";
const path = require("node:path");
const net = require("node:net");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { engineCommand } = require("./platform.cjs");

function freePort() {
  return new Promise((resolve, reject) => {
    const socket = net.createServer().unref();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const port = socket.address().port;
      socket.close(() => resolve(port));
    });
  });
}

function createEngine(resources, { platform = process.platform, arch = process.arch, spawnImpl = spawn, fetchImpl = fetch, activeCount = () => 0 } = {}) {
  let pending,
    child,
    closing = false;
  let activeKey,
    connected,
    generation = 0,
    queue = Promise.resolve();
  async function start(selection = {}) {
    const began = Date.now();
    // Vulkan (Windows) or Metal (Apple Silicon) when selected and bundled; otherwise the CPU.
    const command = engineCommand(resources, selection, platform, arch);
    const { backend, binary } = command;
    const model = selection.modelPath
      ? path.resolve(selection.modelPath)
      : path.join(resources, "starter.gguf");
    const projector = selection.vision ? path.resolve(String(selection.projectorPath || "")) : null;
    if (selection.projectorPath && !selection.vision) throw new Error("A vision projector requires a vision model selection.");
    if (selection.vision && (!selection.projectorPath || !fs.existsSync(projector) || !fs.statSync(projector).isFile())) throw new Error("The selected vision projector is unavailable.");
    const alias = String(
      selection.modelId ||
        (selection.modelPath
          ? path.basename(model, path.extname(model))
          : "agoragentic-starter"),
    );
    if (!fs.existsSync(binary) || !fs.existsSync(model))
      throw new Error(
        "The local inference engine or model file is unavailable. Check the model drive and app installation.",
      );
    const port = await freePort();
    if (closing) throw new Error("Workspace is closing.");
    const url = "http://127.0.0.1:" + port;
    const token = crypto.randomBytes(32).toString("hex");
    const args = [
      "--model",
      model,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--alias",
      alias,
      "--ctx-size",
      "8192",
      "--parallel",
      "1",
      "--threads",
      selection.gameMode ? "2" : "4",
      ...(selection.gameMode ? ["--threads-batch", "2", "--prio", "-1"] : []),
      "--no-webui",
    ];
    if (projector) args.push("--mmproj", projector);
    args.push(...command.args);
    const proc = spawnImpl(binary, args, {
      cwd: path.dirname(binary),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, LLAMA_API_KEY: token },
    });
    child = proc;
    let offload = null;
    // Current llama.cpp writes informational load evidence to stdout; older
    // engines use stderr. Keep a bounded, separate partial line per stream.
    for (const stream of [proc.stdout, proc.stderr]) {
      let tail = "";
      stream?.on("data", (b) => {
        const log = tail + b.toString();
        const m = log.match(/offloaded (\d+)\/(\d+) layers to GPU/i);
        if (m) offload = m[1] + "/" + m[2];
        tail = log.slice(-100);
      });
    }
    let failure;
    proc.once("error", (error) => {
      failure = error.message;
    });
    proc.once("exit", () => {
      if (child === proc) {
        child = undefined;
        connected = undefined;
        pending = undefined;
      }
    });
    try {
      for (let i = 0; i < 600; i++) {
        if (failure || proc.exitCode !== null || proc.signalCode || closing)
          throw new Error(
            failure || "Local inference engine stopped during startup.",
          );
        try {
          const check = await fetchImpl(url + "/v1/models", {
            redirect: "error",
            headers: { Authorization: "Bearer " + token },
            signal: AbortSignal.timeout(750),
          });
          if (
            check.ok &&
            (await check.json()).data?.some(
              (entry) => entry.id === args[args.indexOf("--alias") + 1],
            )
          )
            return {
              endpoint: url + "/v1",
              model: alias,
              backend,
              device: selection.device || null,
              ...(projector ? { vision: true, projectorPath: projector } : {}),
              offload,
              gameMode: !!selection.gameMode,
              loadMs: Date.now() - began,
              token,
            };
        } catch {
          /* The socket is unavailable while the model loads. */
        }
        await sleep(250);
      }
      throw new Error(
        "The local model took too long to load. Check available memory and try again.",
      );
    } catch (error) {
      proc.kill();
      throw error;
    }
  }
  async function unloadChild() {
    const old = child;
    if (!old || old.exitCode !== null || old.signalCode) return;
    await new Promise((resolve) => {
      old.once("exit", resolve);
      old.kill();
    });
  }
  // llama.cpp exposes /slots. A missing or malformed status is treated as busy:
  // unloading must never interrupt an in-flight request just because inspection
  // is unavailable.
  async function requestActive(config) {
    if (!config?.endpoint || !config?.token) return null;
    const base = String(config.endpoint).replace(/\/v1\/?$/, "");
    try {
      const response = await fetchImpl(base + "/slots", {
        redirect: "error",
        headers: { Authorization: "Bearer " + config.token },
        signal: AbortSignal.timeout(750),
      });
      if (!response.ok) return null;
      const slots = await response.json();
      if (!Array.isArray(slots) || !slots.length) return null;
      const known = slots.every((slot) => {
        if (!slot || typeof slot !== "object") return false;
        const state = String(slot.state || "").toLowerCase();
        return typeof slot.is_processing === "boolean" || ["idle", "processing", "running", "generating"].includes(state);
      });
      if (!known) return null;
      return slots.some((slot) => slot.is_processing === true || ["processing", "running", "generating"].includes(String(slot.state || "").toLowerCase()));
    } catch {
      return null;
    }
  }
  let lastUsed = 0;
  function touch() {
    lastUsed = Date.now();
    // Invalidate a slot check across every use, even if its response arrives
    // after another idle interval has elapsed.
    generation++;
  }
  return {
    // Marks the model as in use; unloadIfIdle frees it after a quiet period.
    touch,
    // Frees the model (its GPU or system memory) when nothing has used it for `ms`. The next use loads it again.
    unloadIfIdle(ms) {
      const age = Date.now() - lastUsed;
      if (!child || !connected || closing || !(ms > 0) || age < ms) return false;
      const expectedGeneration = generation;
      const expectedChild = child;
      const expectedConnected = connected;
      const result = queue.then(async () => {
        if (expectedGeneration !== generation || child !== expectedChild || connected !== expectedConnected || !connected) return false;
        if (activeCount() !== 0) return false;
        // If the server cannot report slot state, defer to the next sweep.
        if (await requestActive(connected) !== false) return false;
        // The request above yields to inference and reconnects. Re-check all
        // ownership and freshness guards before killing the child.
        if (activeCount() !== 0 || expectedGeneration !== generation || child !== expectedChild || connected !== expectedConnected || !connected || Date.now() - lastUsed < ms) return false;
        activeKey = undefined; pending = undefined; connected = undefined;
        generation++;
        await unloadChild();
        return true;
      });
      queue = result.catch(() => {});
      return result;
    },
    unload() {
      const result = queue.then(async () => {
        if (activeCount() !== 0) throw new Error("A local turn is still using the inference engine.");
        if (await requestActive(connected) !== false) throw new Error("The inference engine activity is unknown or still processing a request.");
        return unloadChild();
      });
      queue = result.catch(() => {});
      return result;
    },
    current() {
      return child && !closing ? connected : null;
    },
    connect(selection = {}) {
      touch();
      const key = JSON.stringify([
        selection.modelPath || "",
        selection.modelId || "",
        selection.backend || "cpu",
        !!selection.gameMode,
        selection.device || "",
        selection.vision ? path.resolve(String(selection.projectorPath || "")) : "",
      ]);
      const next = queue.then(async () => {
        if (closing) throw new Error("Workspace is closing.");
        if (activeKey === key && pending && child) return pending;
        if (activeCount() !== 0) throw new Error("A local turn is still using the inference engine.");
        await unloadChild();
        activeKey = key;
        connected = undefined;
        pending = start(selection);
        try {
          connected = await pending;
          generation++;
          return connected;
        } catch (error) {
          pending = undefined;
          throw error;
        }
      });
      queue = next.catch(() => {});
      return next;
    },
    stop() {
      closing = true;
      child?.kill();
    },
  };
}
module.exports = { createEngine };
