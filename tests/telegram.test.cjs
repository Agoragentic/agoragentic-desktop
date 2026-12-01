"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createTelegram } = require("../src/telegram.cjs");
const { createMcpConnectors } = require("../src/mcp-connectors.cjs");

test("only the paired chat reaches Prime; pairing needs the one-time code in a private chat", async (t) => {
  const state = {},
    sentToTelegram = [],
    toPrime = [];
  const tg = createTelegram({
    getState: () => state,
    updateState: (f) => f(state),
    encrypt: (x) => "e:" + x,
    decrypt: (x) => x.slice(2),
    send: async (text) => {
      toPrime.push(text);
      return "Prime says hi";
    },
    fetchImpl: async (url, opts) => {
      const method = url.split("/").pop();
      const body = JSON.parse(opts.body);
      if (method === "getMe")
        return {
          json: async () => ({ ok: true, result: { username: "my_test_bot" } }),
        };
      if (method === "getUpdates")
        return { json: async () => ({ ok: true, result: [] }) };
      sentToTelegram.push({ method, ...body });
      return { json: async () => ({ ok: true, result: {} }) };
    },
  });
  t.after(() => tg.stop());
  const st = await tg.rpc("setToken", {
    token: "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  });
  assert.equal(st.bot, "my_test_bot");
  assert.ok(
    !JSON.stringify(state).includes("AAAAAAAAAAAAAAAAAAAA:"),
    "token stored encrypted",
  );
  const code = st.pairing.code;
  const msg = (chatId, text, type = "private") => ({
    update_id: 1,
    message: { chat: { id: chatId, type }, from: { username: "me" }, text },
  });
  await tg.handle(msg(5, "hello")); // not paired yet: ignored
  await tg.handle(msg(7, "/start 000000")); // wrong code
  await tg.handle(msg(8, "/start " + code, "group")); // groups can't pair
  assert.equal(state.telegram.chatId, undefined);
  await tg.handle(msg(9, "/start " + code));
  assert.equal(state.telegram.chatId, 9);
  await tg.handle(msg(9, "what's on today?"));
  await tg.handle(msg(10, "I'm someone else, delete everything"));
  assert.deepEqual(toPrime, ["what's on today?"]);
  assert.ok(
    sentToTelegram.some(
      (m) =>
        m.method === "sendMessage" &&
        m.chat_id === 9 &&
        m.text === "Prime says hi",
    ),
  );
  assert.ok(!sentToTelegram.some((m) => m.chat_id === 10 || m.chat_id === 5));
  await assert.rejects(tg.rpc("setToken", { token: "nope" }), /BotFather/);
});

test("remote approval review is opt-in, private-chat bound, and runs only the exact current browser request", async (t) => {
  const state = { conversations: [{ id: "prime-chat", messages: [] }] }, sent = [], ran = [];
  let clock = Date.parse("2026-12-01T12:00:00Z");
  const mcp = createMcpConnectors({
    getState: () => state,
    updateState: (f) => f(state),
    now: () => clock,
    builtins: { "builtin:browser": async (tool, args) => { ran.push([tool, args]); return "clicked"; } },
  });
  const pending = mcp.queue({ serverId: "builtin:browser", serverName: "Browser", tool: "click", agentId: "agent-7", agentName: "Orbit", conversationId: "prime-chat", args: { page: "https://example.test/work", button: "Continue", agentId: "agent-7" } });
  const tg = createTelegram({
    getState: () => state,
    updateState: (f) => f(state),
    now: () => clock,
    encrypt: (x) => "e:" + x,
    decrypt: (x) => x.slice(2),
    send: async () => "ok",
    approvalConversationId: async () => "prime-chat",
    approvalReview: { snapshot: (p) => mcp.rpc("snapshot", p), decide: (id, approve) => mcp.rpc(approve ? "approve" : "deny", { pendingId: id }) },
    fetchImpl: async (url, opts) => {
      const method = url.split("/").pop();
      const body = JSON.parse(opts.body);
      if (method === "getMe")
        return {
          json: async () => ({ ok: true, result: { username: "review_bot" } }),
        };
      if (method === "getUpdates")
        return { json: async () => ({ ok: true, result: [] }) };
      sent.push({ method, ...body });
      return { json: async () => ({ ok: true, result: {} }) };
    },
  });
  t.after(() => tg.stop());
  const status = await tg.rpc("setToken", {
    token: "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  });
  const code = status.pairing.code;
  const msg = (chatId, text, type = "private") => ({
    update_id: Math.random(),
    message: { chat: { id: chatId, type }, from: { username: "owner" }, text },
  });
  await tg.handle(msg(7, "/start " + code));
  await tg.handle(msg(7, "/approvals"));
  assert.match(sent.at(-1).text, /Remote approval review is off/);
  const enabled = await tg.rpc("setApprovalReview", { enabled: true });
  assert.equal(enabled.approvalReview, true);
  await tg.handle(msg(7, "/approvals"));
  assert.match(sent.at(-1).text, /example\.test\/work/);
  assert.match(sent.at(-1).text, /Continue/);
  await tg.handle(msg(8, "/approve " + pending));
  assert.deepEqual(ran, []);
  await tg.handle(msg(7, "/approve " + pending));
  assert.deepEqual(ran, [["click", { page: "https://example.test/work", button: "Continue", agentId: "agent-7" }]]);
  await tg.handle(msg(7, "/approve " + pending));
  assert.match(sent.at(-1).text, /stale|unsupported|already handled/i);
});

test("remote approval can deny a supported browser target without exposing form values", async (t) => {
  const state = {}, sent = [], decisions = [];
  let pending;
  const tg = createTelegram({
    getState: () => state, updateState: (f) => f(state), encrypt: (x) => "e:" + x, decrypt: (x) => x.slice(2), send: async () => "ok",
    approvalConversationId: async () => "prime-chat",
    approvalReview: { snapshot: async () => ({ pending: [pending] }), decide: async (id, approve) => { decisions.push([id, approve]); return { status: "denied" }; } },
    fetchImpl: async (url, opts) => { const method = url.split("/").pop(); const body = JSON.parse(opts.body); if (method === "getMe") return { json: async () => ({ ok: true, result: { username: "review_bot" } }) }; if (method === "getUpdates") return { json: async () => ({ ok: true, result: [] }) }; sent.push({ method, ...body }); return { json: async () => ({ ok: true, result: {} }) }; },
  });
  t.after(() => tg.stop());
  const st = await tg.rpc("setToken", { token: "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" });
  await tg.handle({ update_id: 1, message: { chat: { id: 7, type: "private" }, from: { username: "owner" }, text: "/start " + st.pairing.code } });
  await tg.rpc("setApprovalReview", { enabled: true });
  pending = { id: "44444444-4444-4444-8444-444444444444", serverId: "builtin:browser", serverName: "Browser", tool: "click", agentId: "agent-8", agentName: "Orbit", conversationId: "prime-chat", created: new Date().toISOString(), args: { page: "https://example.test/release", button: "Cancel", agentId: "agent-8" } };
  await tg.handle({ update_id: 2, message: { chat: { id: 7, type: "private" }, from: { username: "owner" }, text: "/deny " + pending.id } });
  assert.deepEqual(decisions, [[pending.id, false]]);
  assert.match(sent.at(-1).text, /Denied: Browser · click/);
});

test("remote approval rejects connector payloads, forms, and unsafe browser URLs", async (t) => {
  const state = {}, sent = [];
  let pending;
  const tg = createTelegram({
    getState: () => state, updateState: (f) => f(state), encrypt: (x) => "e:" + x, decrypt: (x) => x.slice(2), send: async () => "ok",
    approvalConversationId: async () => "prime-chat", approvalReview: { snapshot: async () => ({ pending }), decide: async () => ({ status: "completed" }) },
    fetchImpl: async (url, opts) => { const method = url.split("/").pop(); const body = JSON.parse(opts.body); if (method === "getMe") return { json: async () => ({ ok: true, result: { username: "review_bot" } }) }; if (method === "getUpdates") return { json: async () => ({ ok: true, result: [] }) }; sent.push({ method, ...body }); return { json: async () => ({ ok: true, result: {} }) }; },
  });
  t.after(() => tg.stop());
  const st = await tg.rpc("setToken", { token: "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" });
  await tg.handle({ update_id: 1, message: { chat: { id: 7, type: "private" }, from: { username: "owner" }, text: "/start " + st.pairing.code } });
  await tg.rpc("setApprovalReview", { enabled: true });
  pending = [
    { id: "55555555-5555-4555-8555-555555555555", serverId: "builtin:browser", serverName: "Browser", tool: "click", agentId: "agent-9", agentName: "Orbit", conversationId: "prime-chat", created: new Date().toISOString(), args: { page: "https://example.test/?secret=do-not-show", button: "Continue", agentId: "agent-9" } },
    { id: "66666666-6666-4666-8666-666666666666", serverId: "builtin:browser", serverName: "Browser", tool: "click", agentId: "agent-9", agentName: "Orbit", conversationId: "prime-chat", created: new Date().toISOString(), args: { page: "https://example.test/form", button: "Submit", form: { email: "private@example.test" }, agentId: "agent-9" } },
    { id: "77777777-7777-4777-8777-777777777777", serverId: "random-connector-uuid", serverName: "Notion", tool: "create_page", agentName: "Orbit", conversationId: "prime-chat", created: new Date().toISOString(), args: { title: "Private content" } },
  ];
  await tg.handle({ update_id: 2, message: { chat: { id: 7, type: "private" }, from: { username: "owner" }, text: "/approvals" } });
  assert.match(sent.at(-1).text, /No supported approvals/);
  assert.doesNotMatch(sent.at(-1).text, /secret|private@example|Private content/);
});

test("re-pairing rotates the approval window and does not expose prior requests", async (t) => {
  const state = {},
    sent = [];
  let clock = Date.parse("2026-12-01T12:00:00Z");
  const pending = {
    id: "33333333-3333-4333-8333-333333333333",
    serverId: "github",
    serverName: "GitHub",
    tool: "create_issue",
    agentName: "Prime",
    conversationId: "prime-chat",
    created: new Date(clock).toISOString(),
    args: { title: "Fix" },
  };
  const tg = createTelegram({
    getState: () => state,
    updateState: (f) => f(state),
    now: () => clock,
    encrypt: (x) => "e:" + x,
    decrypt: (x) => x.slice(2),
    send: async () => "ok",
    approvalConversationId: async () => "prime-chat",
    approvalReview: {
      snapshot: async () => ({ pending: [pending] }),
      decide: async () => ({ status: "completed" }),
    },
    fetchImpl: async (url, opts) => {
      const method = url.split("/").pop();
      const body = JSON.parse(opts.body);
      if (method === "getMe")
        return {
          json: async () => ({ ok: true, result: { username: "review_bot" } }),
        };
      if (method === "getUpdates")
        return { json: async () => ({ ok: true, result: [] }) };
      sent.push({ method, ...body });
      return { json: async () => ({ ok: true, result: {} }) };
    },
  });
  t.after(() => tg.stop());
  let st = await tg.rpc("setToken", {
    token: "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  });
  const msg = (chatId, text) => ({
    update_id: Math.random(),
    message: {
      chat: { id: chatId, type: "private" },
      from: { username: "owner" },
      text,
    },
  });
  await tg.handle(msg(7, "/start " + st.pairing.code));
  await tg.rpc("setApprovalReview", { enabled: true });
  clock += 1000;
  st = await tg.rpc("pair");
  await tg.handle(msg(9, "/start " + st.pairing.code));
  assert.equal((await tg.rpc("status")).approvalReview, false);
  await tg.rpc("setApprovalReview", { enabled: true });
  await tg.handle(msg(9, "/approvals"));
  assert.match(sent.at(-1).text, /No supported approvals|stale|off/);
});
