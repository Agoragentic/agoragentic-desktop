"use strict";
const os = require("node:os");
const { spawn } = require("node:child_process");

// Two busy samples to enter, four quiet samples to leave. A fullscreen
// foreground window counts immediately, even during a menu or loading screen.
function createPolicy() {
  let hot = 0, quiet = 0, reason = "";
  return ({ fullscreen, gpu, cpu }) => {
    const trigger = fullscreen ? "Fullscreen app" : gpu >= 80 ? "High GPU use" : cpu >= 85 ? "High CPU use" : "";
    hot = trigger ? hot + 1 : 0;
    quiet = !trigger && gpu < 65 && cpu < 70 ? quiet + 1 : 0;
    if (quiet >= 4) reason = "";
    else if (trigger && (fullscreen || hot >= 2 || reason)) reason = trigger;
    return reason;
  };
}

function readCpu() {
  let idle = 0, total = 0;
  for (const { times } of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

function createGameMode({ binary, onChange, platform = process.platform, launch = spawn,
  clock = Date.now, countCpu = readCpu, tickMs = 2000, ownMetalBusy = () => false, desktopFocused = () => false }) {
  let mode = "off", reason = "", policy = createPolicy(), previous, timer, child;
  let last, retryAt = 0, started, stopped = false;
  const snapshot = () => ({ mode, active: !!reason, reason });
  function publish(value, force = false) {
    if (!force && value === reason) return;
    reason = value;
    onChange?.(snapshot());
  }
  function disconnect() {
    const proc = child;
    child = null;
    last = null;
    if (proc && proc.exitCode == null && !proc.killed) proc.kill();
  }
  function monitor() {
    if ((platform !== "win32" && platform !== "darwin") || child || clock() < retryAt) return;
    retryAt = clock() + 60000;
    let proc;
    try {
      proc = launch(binary, ["--game-load", String(process.pid)], {
        stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
      });
    } catch { return; }
    child = proc;
    started = clock();
    let buffer = "";
    const lost = () => {
      if (child !== proc) return;
      child = null;
      last = null;
      retryAt = clock() + 60000;
    };
    proc.once("error", lost);
    proc.once("exit", lost);
    proc.stdout.on("error", () => { if (child === proc) disconnect(); });
    proc.stdout.on("data", chunk => {
      if (child !== proc) return;
      buffer += chunk;
      if (buffer.length > 2048) return disconnect();
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        let value;
        try { value = JSON.parse(line); } catch { continue; }
        const { fullscreen, gpu } = value || {};
        if (typeof fullscreen !== "boolean" || !(gpu === null || (Number.isFinite(gpu) && gpu >= 0 && gpu <= 100))) continue;
        // IOKit measures the device as a whole. Avoid self-triggering on a
        // focused Metal turn, but yield to busy windowed apps in front of us.
        const own = platform === "darwin" && desktopFocused() && ownMetalBusy();
        last = { fullscreen, gpu: own ? null : gpu, at: clock() };
      }
    });
  }
  function tick() {
    const next = countCpu();
    const total = next.total - previous.total;
    const cpu = total > 0 ? 100 * (1 - (next.idle - previous.idle) / total) : 0;
    previous = next;
    if (child && clock() - (last?.at ?? started) > 10000) disconnect();
    monitor();
    const fresh = last && clock() - last.at < 5000;
    const gpu = fresh ? last.gpu : null;
    if (fresh && platform === "darwin") last.gpu = null; // one spike cannot supply two busy samples
    publish(policy({ cpu, gpu, fullscreen: fresh && last.fullscreen }));
  }
  function stop() {
    stopped = true;
    clearInterval(timer);
    disconnect();
  }
  function setMode(next) {
    if (!["auto", "on", "off"].includes(next)) throw Error("Choose Auto, On or Off for Game Mode.");
    if (stopped || next === mode) return;
    clearInterval(timer);
    disconnect();
    mode = next;
    policy = createPolicy();
    if (mode === "auto") {
      previous = countCpu();
      retryAt = 0;
      monitor();
      timer = setInterval(tick, tickMs);
      timer.unref?.();
    }
    publish(mode === "on" ? "Always on" : "", true);
  }
  return { setMode, snapshot, stop };
}

module.exports = { createGameMode, createPolicy };
