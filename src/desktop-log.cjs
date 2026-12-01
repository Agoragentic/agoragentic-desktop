"use strict";
const fs = require("node:fs");
const path = require("node:path");

// A bounded local lifecycle log. Never accepts messages, URLs, paths or raw errors.
function createDesktopLog(directory, { maxBytes = 256 * 1024 } = {}) {
  const folder = path.join(directory, "logs");
  const file = path.join(folder, "desktop.jsonl");
  function write(event, status = {}) {
    if (!["started", "presence", "tray-error", "quitting"].includes(event)) return;
    const safe = {};
    for (const key of ["active", "attention"]) if (Number.isFinite(status[key])) safe[key] = status[key];
    for (const key of ["awake", "preventSleep", "keepAwake"]) if (typeof status[key] === "boolean") safe[key] = status[key];
    try {
      fs.mkdirSync(folder, { recursive: true });
      if (fs.existsSync(file) && fs.statSync(file).size >= maxBytes) {
        const previous = path.join(folder, "desktop.previous.jsonl");
        fs.rmSync(previous, { force: true });
        fs.renameSync(file, previous);
      }
      fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), event, ...safe }) + "\n", { mode: 0o600 });
    } catch { /* Logging must not prevent startup or shutdown. */ }
  }
  return { folder, file, write };
}
module.exports = { createDesktopLog };
