"use strict";
const { randomUUID } = require("node:crypto");

const ACTIVITY_STATUSES = new Set(["started", "completed", "failed", "unknown", "awaiting-approval", "interrupted"]);

function cleanActivity(event) {
  if (!event || typeof event !== "object" || !ACTIVITY_STATUSES.has(event.status)) return null;
  const item = {
    id: String(event.id || randomUUID()).slice(0, 256),
    runId: String(event.runId || "").slice(0, 256),
    name: String(event.name || "tool").slice(0, 120),
    status: event.status,
    startedAt: String(event.startedAt || new Date().toISOString()).slice(0, 40),
  };
  if (event.completedAt) item.completedAt = String(event.completedAt).slice(0, 40);
  if (Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0) item.elapsedMs = Math.min(24 * 3600000, Math.floor(event.elapsedMs));
  if (typeof event.agentId === "string" && event.agentId) item.agentId = event.agentId.slice(0, 256);
  if (typeof event.agentName === "string" && event.agentName) item.agentName = event.agentName.slice(0, 160);
  if (event.source && typeof event.source === "object" && (item.name === "web.search" || item.name === "web.open")) {
    const source = {};
    if (item.name === "web.search" && typeof event.source.query === "string") source.query = event.source.query.slice(0, 400);
    if (item.name === "web.open" && typeof event.source.url === "string") source.url = event.source.url.slice(0, 2048);
    if (Object.keys(source).length) item.source = source;
  }
  return item;
}

module.exports = { ACTIVITY_STATUSES, cleanActivity };
