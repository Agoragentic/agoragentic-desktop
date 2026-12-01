"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPersonalAgents } = require("../src/personal-agents.cjs");
const { createRoomLibrary } = require("../src/room-library.cjs");

function harness() {
  let s = { conversations: [], workspace: { agents: [{ id: "room-only", name: "Scout", goal: "Find sources", capabilities: [], status: "available" }] } };
  const store = { getState: () => structuredClone(s), updateState: (fn) => { const n = structuredClone(s); const r = fn(n); s = n; return r; } };
  return { store, pa: createPersonalAgents(store), state: () => s };
}

test("personal agents, Prime included, are room agents too, and room-only agents stay", async () => {
  const h = harness();
  const snap = await h.pa.rpc("snapshot");
  const prime = snap.agents.find((a) => a.primary);
  const room = h.state().workspace.agents;
  assert.ok(room.some((r) => r.id === "room-only"));
  const mirrored = room.find((r) => r.id === prime.id);
  assert.equal(mirrored.name, "Prime"); assert.equal(mirrored.personal, true); assert.equal(mirrored.avatarSeed, prime.avatarSeed);
  assert.match(mirrored.goal, /primary agent/);
});

test("renaming, model changes and removal carry over; a removed agent leaves its rooms", async () => {
  const h = harness();
  await h.pa.rpc("snapshot");
  const made = await h.pa.rpc("save", { name: "Ledger", role: "Tracks spending", instructions: "Be exact." });
  const id = (await h.pa.rpc("snapshot")).agents.find((a) => a.name === "Ledger").id;
  const rooms = createRoomLibrary(h.store);
  await rooms("createRoom", { name: "Money", memberAgentIds: [id], ownerAgentId: id });
  assert.ok(h.state().roomLibrary.rooms[0].memberAgentIds.includes(id));
  assert.ok(h.state().workspace.agents.some((r) => r.id === id && r.goal.includes("Tracks spending")));
  const a = (await h.pa.rpc("snapshot")).agents.find((x) => x.id === id);
  await h.pa.rpc("save", { ...a, name: "Ledger Pro" });
  assert.equal(h.state().workspace.agents.find((r) => r.id === id).name, "Ledger Pro");
  await h.pa.rpc("remove", { id });
  assert.ok(!h.state().workspace.agents.some((r) => r.id === id));
  assert.ok(!h.state().roomLibrary.rooms[0].memberAgentIds.includes(id));
});

test("a room-only agent shows in the snapshot and can become a full agent, keeping its id, look and rooms", async () => {
  const h = harness();
  const before = await h.pa.rpc("snapshot");
  assert.deepEqual(before.roomAgents.map((r) => r.name), ["Scout"]);
  await h.pa.rpc("adopt", { id: "room-only" });
  const after = await h.pa.rpc("snapshot");
  assert.equal(after.roomAgents.length, 0);
  const scout = after.agents.find((a) => a.id === "room-only");
  assert.equal(scout.name, "Scout"); assert.equal(scout.instructions, "Find sources"); assert.ok(scout.conversationId);
  assert.equal(h.state().workspace.agents.find((r) => r.id === "room-only").personal, true);
  await assert.rejects(h.pa.rpc("adopt", { id: "room-only" }), /already a full agent/);
});

test("what an agent remembers comes along into rooms", async () => {
  const h = harness();
  const prime = (await h.pa.rpc("snapshot")).agents.find((a) => a.primary);
  h.store.updateState((s) => { s.personalAgents.agents.find((a) => a.id === prime.id).memory = [{ id: "m1", text: "Prefers short answers" }]; });
  await h.pa.rpc("snapshot");
  await h.pa.rpc("save", { ...prime });
  assert.deepEqual(h.state().workspace.agents.find((r) => r.id === prime.id).memoryNotes, ["Prefers short answers"]);
});
