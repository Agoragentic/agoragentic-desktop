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

function createEngine(resources, { platform = process.platform, arch = process.arch, spawnImpl = spawn } = {}) {
  let pending,
    child,
    closing = false;
  let activeKey,
    connected,
    queue = Promise.resolve();
  async function start(selection = {}) {
    const began = Date.now();
    // Vulkan (Windows) or Metal (Apple Silicon) when selected and bundled; otherwise the CPU.
    const command = engineCommand(resources, selection, platform, arch);
    const { backend, binary } = command;
    const model = selection.modelPath
      ? path.resolve(selection.modelPath)
      : path.join(resources, "starter.gguf");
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
      "4",
      "--no-webui",
    ];
    args.push(...command.args);
    const proc = spawnImpl(binary, args, {
      cwd: path.dirname(binary),
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, LLAMA_API_KEY: token },
    });
    child = proc;
    let offload = null,
      tail = "";
    proc.stderr.on("data", (b) => {
      const log = tail + b.toString();
      const m = log.match(/offloaded (\d+)\/(\d+) layers to GPU/i);
      if (m) offload = m[1] + "/" + m[2];
      tail = log.slice(-100);
    });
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
          const check = await fetch(url + "/v1/models", {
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
              offload,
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
  let lastUsed = 0;
  return {
    // Marks the model as in use; unloadIfIdle frees it after a quiet period.
    touch() { lastUsed = Date.now(); },
    // Frees the model (its GPU or system memory) when nothing has used it for `ms`. The next use loads it again.
    unloadIfIdle(ms) {
      if (!child || !connected || closing || !(ms > 0) || Date.now() - lastUsed < ms) return false;
      activeKey = undefined; pending = undefined; connected = undefined;
      const result = queue.then(unloadChild);
      queue = result.catch(() => {});
      return true;
    },
    unload() {
      const result = queue.then(unloadChild);
      queue = result.catch(() => {});
      return result;
    },
    current() {
      return child && !closing ? connected : null;
    },
    connect(selection = {}) {
      lastUsed = Date.now();
      const key = JSON.stringify([
        selection.modelPath || "",
        selection.modelId || "",
        selection.backend || "cpu",
        selection.device || "",
      ]);
      const next = queue.then(async () => {
        if (closing) throw new Error("Workspace is closing.");
        if (activeKey === key && pending && child) return pending;
        await unloadChild();
        activeKey = key;
        connected = undefined;
        pending = start(selection);
        try {
          connected = await pending;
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
