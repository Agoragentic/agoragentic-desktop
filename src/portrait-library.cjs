"use strict";
// Agent portraits come from the library of 100 animal agents (ui/agent-portraits-100.webp). An avatarSeed picks
// portrait (seed - 1) % 100. New agents get a portrait no other agent has yet, while any are left.
const crypto = require("node:crypto");
const PORTRAIT_COUNT = 100;
const indexOf = (seed) => (Math.max(1, Math.floor(Number(seed) || 1)) - 1) % PORTRAIT_COUNT;
function pickSeed(usedSeeds = []) {
  const used = new Set(usedSeeds.filter((s) => Number.isSafeInteger(s) && s > 0).map(indexOf));
  const free = [];
  for (let i = 0; i < PORTRAIT_COUNT; i++) if (!used.has(i)) free.push(i);
  const pool = free.length ? free : [...Array(PORTRAIT_COUNT).keys()];
  return pool[crypto.randomInt(pool.length)] + 1;
}
// Every avatarSeed in the workspace: personal agents and registered room agents.
const usedSeeds = (state) => [...(state?.personalAgents?.agents || []), ...(state?.workspace?.agents || [])].map((a) => a.avatarSeed);
module.exports = { PORTRAIT_COUNT, pickSeed, usedSeeds, indexOf };
