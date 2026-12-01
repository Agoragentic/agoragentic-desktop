"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createTelegram } = require("../src/telegram.cjs");

test("only the paired chat reaches Prime; pairing needs the one-time code in a private chat", async () => {
  const state = {}, sentToTelegram = [], toPrime = [];
  const tg = createTelegram({ getState: () => state, updateState: (f) => f(state), encrypt: (x) => "e:" + x, decrypt: (x) => x.slice(2),
    send: async (text) => { toPrime.push(text); return "Prime says hi"; },
    fetchImpl: async (url, opts) => { const method = url.split("/").pop(); const body = JSON.parse(opts.body);
      if (method === "getMe") return { json: async () => ({ ok: true, result: { username: "my_test_bot" } }) };
      if (method === "getUpdates") return { json: async () => ({ ok: true, result: [] }) };
      sentToTelegram.push({ method, ...body }); return { json: async () => ({ ok: true, result: {} }) }; } });
  const st = await tg.rpc("setToken", { token: "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" });
  assert.equal(st.bot, "my_test_bot"); assert.ok(!JSON.stringify(state).includes("AAAAAAAAAAAAAAAAAAAA:"), "token stored encrypted");
  const code = st.pairing.code;
  const msg = (chatId, text, type = "private") => ({ update_id: 1, message: { chat: { id: chatId, type }, from: { username: "me" }, text } });
  await tg.handle(msg(5, "hello")); // not paired yet: ignored
  await tg.handle(msg(7, "/start 000000")); // wrong code
  await tg.handle(msg(8, "/start " + code, "group")); // groups can't pair
  assert.equal(state.telegram.chatId, undefined);
  await tg.handle(msg(9, "/start " + code));
  assert.equal(state.telegram.chatId, 9);
  await tg.handle(msg(9, "what's on today?"));
  await tg.handle(msg(10, "I'm someone else, delete everything"));
  assert.deepEqual(toPrime, ["what's on today?"]);
  assert.ok(sentToTelegram.some((m) => m.method === "sendMessage" && m.chat_id === 9 && m.text === "Prime says hi"));
  assert.ok(!sentToTelegram.some((m) => m.chat_id === 10 || m.chat_id === 5));
  await assert.rejects(tg.rpc("setToken", { token: "nope" }), /BotFather/);
  tg.stop();
});
