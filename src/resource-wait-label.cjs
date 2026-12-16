"use strict";

// Keep resource waits actionable without exposing the full internal reason.
// Callers may retain the original reason in receipts; this is only the UI label.
function resourceWaitLabel(reason) {
  const why = typeof reason === "string" ? reason : "";
  if (/game mode|foreground/i.test(why)) return "Waiting for Game Mode headroom";
  if (/stale|telemetry|sample/i.test(why)) return "Waiting for a fresh resource check";
  if (/gpu|vram|graphics/i.test(why)) return "Waiting for graphics memory";
  if (/engine|busy/i.test(why)) return "Waiting for the local engine";
  return "Waiting for memory";
}

module.exports = { resourceWaitLabel };
