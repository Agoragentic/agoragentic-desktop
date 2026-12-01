"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createChat, REACTIONS, messageFingerprint } = require("../src/chat.cjs");

function harness() {
  let state = {
    settings: { provider: "starter" },
    conversations: [{ id: "c1", title: "Room", messages: [
      { role: "user", content: "Ship it?", created: "2026-11-28T10:00:00Z" },
      { role: "assistant", content: "Yes, after the test run." },
    ] }],
  };
  const chat = createChat({
    getState: () => structuredClone(state),
    updateState: (fn) => { const next = structuredClone(state); const r = fn(next); state = next; return r; },
    engine: {},
  });
  return { chat, state: () => state };
}

test("reactions toggle on the right message and persist in order", async () => {
  const h = harness();
  const m = h.state().conversations[0].messages;
  const fp1 = messageFingerprint(m[1]);
  assert.deepEqual((await h.chat("react", { id: "c1", index: 1, fingerprint: fp1, emoji: "🎉" })).reactions, ["🎉"]);
  assert.deepEqual((await h.chat("react", { id: "c1", index: 1, fingerprint: fp1, emoji: "👍" })).reactions, ["👍", "🎉"]);
  assert.deepEqual(h.state().conversations[0].messages[1].reactions, ["👍", "🎉"]);
  assert.deepEqual((await h.chat("react", { id: "c1", index: 1, fingerprint: fp1, emoji: "🎉" })).reactions, ["👍"]);
  await h.chat("react", { id: "c1", index: 1, fingerprint: fp1, emoji: "👍" });
  assert.equal("reactions" in h.state().conversations[0].messages[1], false);
  assert.equal(messageFingerprint(m[0]), "t:2026-11-28T10:00:00Z");
});

test("reactions reject unknown emoji, bad indexes and changed messages", async () => {
  const h = harness();
  const fp0 = messageFingerprint(h.state().conversations[0].messages[0]);
  await assert.rejects(h.chat("react", { id: "c1", index: 0, fingerprint: fp0, emoji: "💣" }), /available reactions/);
  await assert.rejects(h.chat("react", { id: "c1", index: 9, fingerprint: fp0, emoji: "👍" }), /changed/);
  await assert.rejects(h.chat("react", { id: "c1", index: 1, fingerprint: fp0, emoji: "👍" }), /changed/);
  await assert.rejects(h.chat("react", { id: "c1", index: -1, fingerprint: fp0, emoji: "👍" }), /Choose a message/);
  assert.equal(REACTIONS.length, 6);
});
