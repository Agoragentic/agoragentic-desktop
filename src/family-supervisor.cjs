"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { createAgentFamilies, DEFAULT_ORIGIN } = require("./agent-families.cjs");
const { createDeploymentRecovery } = require("./family-deployment-storage.cjs");

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const RUNTIME_NAME = "agent-os-local-runtime.mjs";
const READY_TIMEOUT_MS = 10000;
const STOP_TIMEOUT_MS = 5000;

function absoluteRuntime(value) {
  if (!value) return "";
  const resolved = path.resolve(String(value));
  if (!path.isAbsolute(String(value)) || path.basename(resolved) !== RUNTIME_NAME || !fs.statSync(resolved, { throwIfNoEntry: false })?.isFile())
    throw Error("AGORAGENTIC_FAMILY_RUNTIME must name an installed agent-os-local-runtime.mjs.");
  return resolved;
}

async function confirmOwnerResolution(record) {
  const { dialog, BrowserWindow } = require("electron");
  const window = BrowserWindow.getFocusedWindow();
  if (!window || !window.webContents.getURL().startsWith("workspace://desktop/")) return false;
  const result = await dialog.showMessageBox(window, {
    type: "warning", title: "Review an unresolved family deployment",
    message: "Have you verified the final outcome with the original owner service?",
    detail: [
      "Request " + record.requestRef,
      "Supervisor " + record.mode + (record.workerPool ? " · pool " + record.workerPool + " · writer " + (record.writerEpoch || "unfenced") : ""),
      "An empty list cannot rule out a later commit. Check the authoritative ledger and confirm no request is still in flight.",
      "Only continue after resolving this exact incident. Desktop will archive the warning and allow new mandates. It will not retry or stop any family.",
    ].join("\n\n"),
    buttons: ["Keep blocked", "I verified the final outcome"], defaultId: 0, cancelId: 0, noLink: true,
  });
  return result.response === 1;
}

function createFamilySupervisor({ runtimePath, ownerDirectory, externalToken = "", externalOrigin = DEFAULT_ORIGIN,
  execPath = process.execPath, spawnImpl = spawn, confirmResolution = confirmOwnerResolution } = {}) {
  let configuredRuntime = "", configurationError = null;
  try { configuredRuntime = absoluteRuntime(runtimePath); } catch (error) { configurationError = error.message; }
  const external = TOKEN_RE.test(String(externalToken));
  if (external) configuredRuntime = ""; // Never mix a managed process with an external owner session.
  const deployment = createDeploymentRecovery(ownerDirectory, external ? "external" : "local", confirmResolution);
  let child = null, stopping = null, closing = false;
  let adapter = external ? createAgentFamilies({ token: externalToken, origin: externalOrigin }) : null;
  let origin = external ? externalOrigin : "";
  let state = external ? "external" : configuredRuntime ? "stopped" : "unavailable";
  let lastError = external ? null : configurationError ||
    (configuredRuntime ? null : "Set AGORAGENTIC_FAMILY_RUNTIME or AGORAGENTIC_FAMILY_TOKEN.");

  function status() {
    return {
      mode: external ? "external" : configuredRuntime ? "local" : "unavailable",
      state, active: Boolean(adapter), origin: origin || null, runtimeConfigured: Boolean(configuredRuntime), lastError,
    };
  }

  async function start() {
    if (closing) throw Error("Family supervisor is shutting down.");
    if (!configuredRuntime) throw Error("Local family runtime is not configured.");
    if (state === "running") return status();
    if (child || stopping) throw Error("Family supervisor is changing state.");
    const token = randomUUID() + randomUUID();
    const env = { ELECTRON_RUN_AS_NODE: "1", AGORAGENTIC_FAMILY_TOKEN: token };
    if (process.platform === "win32" && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    state = "starting";
    lastError = null;
    try {
      fs.mkdirSync(ownerDirectory, { recursive: true, mode: 0o700 });
      child = spawnImpl(execPath, [configuredRuntime, "family", "supervise", ownerDirectory], {
        cwd: ownerDirectory, env, shell: false, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
    } catch {
      state = "failed";
      lastError = "Unable to launch the local family supervisor.";
      throw Error(lastError);
    }
    const current = child;
    return new Promise((resolve, reject) => {
      function fail(reason) {
        if (child !== current) return;
        clearTimeout(timer);
        lastError = reason;
        state = "failed";
        adapter = null;
        origin = "";
        reject(Error(reason));
      }
      const timer = setTimeout(() => {
        fail("Family supervisor did not become ready within 10 seconds.");
        current.kill();
      }, READY_TIMEOUT_MS);
      current.on("message", message => {
        if (child !== current || state !== "starting" || message?.type !== "family-ready" ||
            !Number.isInteger(message.port) || message.port < 1 || message.port > 65535) return;
        clearTimeout(timer);
        origin = `http://127.0.0.1:${message.port}`;
        adapter = createAgentFamilies({ token, origin });
        state = "running";
        resolve(status());
      });
      current.on("error", () => {
        fail("Family supervisor process error.");
        if (!current.pid && current === child) child = null;
      });
      function exited() {
        if (child !== current) return;
        clearTimeout(timer);
        if (state === "stopping") {
          state = "stopped";
          reject(Error("Family supervisor startup cancelled."));
        } else if (state !== "failed") {
          fail("Family supervisor exited unexpectedly.");
        }
        child = null;
        adapter = null;
        origin = "";
      }
      current.once("exit", exited);
    });
  }

  async function stop() {
    if (stopping) return stopping;
    if (!child) return status();
    const current = child;
    state = "stopping";
    adapter = null;
    origin = "";
    stopping = new Promise((resolve, reject) => {
      const kill = setTimeout(() => { if (child === current) current.kill(); }, STOP_TIMEOUT_MS);
      const limit = setTimeout(() => {
        // A failed spawn can emit error and close without an exit event.
        // Never let an absent child turn shutdown into an unbounded wait.
        current.off("exit", done);
        lastError = "Could not confirm supervisor shutdown.";
        reject(Error(lastError));
      }, STOP_TIMEOUT_MS * 2);
      function done() {
        clearTimeout(kill);
        clearTimeout(limit);
        resolve(status());
      }
      current.once("exit", done);
      if (current.connected) {
        try { current.send({ type: "family-shutdown" }); } catch { /* Wait for confirmed exit. */ }
      }
    });
    try { return await stopping; } finally { stopping = null; }
  }

  async function rpc(action, payload = {}) {
    if (action === "supervisorStatus") return { ...status(), pendingDeployment: deployment.status() };
    if (action === "deploymentReceived") return deployment.received(payload);
    if (action === "supervisorStart") return start();
    if (action === "supervisorStop") return stop();
    if (action === "supervisorRestart") { await stop(); return start(); }
    if (!adapter) throw Error(configuredRuntime ? "Start the local family supervisor before using family controls." : "Family control service is unavailable.");
    if (action === "preview") return adapter.rpc("preview", payload);
    if (action === "deploy") return deployment.deploy(adapter, payload);
    if (action === "reconcileDeployment" || action === "reviewDeployment") {
      const selected = adapter;
      const check = action === "reviewDeployment" ? deployment.review : deployment.reconcile;
      return check(selected, payload, () => adapter === selected && !closing);
    }
    if (action === "capabilities") return adapter.rpc("capabilities", payload);
    return adapter.rpc(action, payload);
  }

  function close() { closing = true; return stop(); }
  return { rpc, status, start, stop, close };
}

module.exports = { RUNTIME_NAME, createFamilySupervisor };
