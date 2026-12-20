// Display only. The host supplies the status. No model text participates.
export function roomCue(status) {
  switch (status) {
    case "Working": case "Sending": return "working";
    case "Needs approval": return "review";
    case "Delivery unconfirmed": case "Source changed": return "uncertain";
    case "Completed": return "complete";
    case "Failed": case "Interrupted": return "error";
    case "Declined": case "Skipped": case "Stopped":
    case "Cancelled": case "Stopping": return "stopped";
    case "Up next": case "Queued": case "Submitting": return "waiting";
    default: return typeof status === "string" && status.startsWith("Waiting for ") ? "waiting" : "idle";
  }
}

// Only two adjacent snapshots from this mounted room can produce a nod.
// Ambiguous row keys, changed owners and historical completions stay still.
export function trackCompletions() {
  let previous = new Map();
  return (rows) => {
    const next = new Map();
    const completed = new Set();
    for (const row of rows) {
      if (!row.key || !row.agentId) continue;
      const id = JSON.stringify([row.key, row.agentId, row.type]);
      next.set(id, next.has(id) ? null : row);
    }
    for (const [id, row] of next) {
      if (row?.status === "Completed" && roomCue(previous.get(id)?.status) === "working") completed.add(row);
    }
    previous = next;
    return completed;
  };
}

// A muted microphone does not stop the agent's output.
export function voiceCue(phase, muted) {
  if (phase === "error") return { pose: "error", label: "Voice unavailable" };
  const input = muted ? "Microphone muted" : "Listening";
  if (phase === "speaking") return { pose: "speaking", label: muted ? "Speaking · Microphone muted" : "Speaking…" };
  if (phase === "listening") return { pose: muted ? "muted" : "listening", label: input };
  return { pose: "idle", label: muted ? "Connecting · Microphone muted" : "Connecting…" };
}
