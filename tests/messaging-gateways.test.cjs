"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMessagingGateways } = require("../src/messaging-gateways.cjs");
const { MAX_COMMAND_CHARS, createSlackAdapter, createDiscordAdapter } = require("../src/messaging-adapters.cjs");

function fixture(messages, sendReply = async () => ({ id: "reply" })) {
  let state = { conversations: [], messagingGateways: { configs: {}, ledger: {} } }, calls = [], replies = 0, clock = 100000;
  const adapter = () => ({ history: async () => ({ messages }), send: async (v) => { replies++; calls.push(v); return sendReply(v); } });
  const raw = createMessagingGateways({ getState: () => state, updateState: fn => { const r = fn(state); if (r) state = r; }, now: () => clock, encrypt: async v => "enc:" + v, decrypt: async v => String(v).slice(4), adapters: { slack: adapter }, send: async input => ({ text: "reply:" + input.text }) });
  const g = { rpc: (action, input = {}) => { if (["poll", "start", "tick"].includes(action)) clock += 60000; return raw.rpc(action, action === "enable" && !input.replyModel ? { ...input, replyModel: { provider: "openai", model: "gpt-test" } } : input); } };
  return { g, state: () => state, calls, replies: () => replies };
}
const base = { id: "1", channelId: "C1", authorId: "U1", text: "/agora hello" };

for (const platform of ["slack", "discord"]) test(platform + " incomplete re-enable reports the missing field without changing state or contacting the provider", async () => {
  const state = { messagingGateways: { configs: { [platform]: { enabled: false, channelId: "C1", ownerId: "U1", agentId: "a", token: `enc:${platform}-previous-token`, revision: "stopped" } }, ledger: { prior: { id: "prior", state: "completed", providerMessageId: "saved-reply" } } } };
  const before = structuredClone(state), effects = [];
  const g = createMessagingGateways({
    getState: () => state, updateState: fn => { effects.push("write"); return fn(state); },
    encrypt: value => { effects.push("encrypt"); return "enc:" + value; },
    decrypt: value => { effects.push("decrypt"); return value.slice(4); },
    adapters: { [platform]: () => { effects.push("adapter"); return { history: async () => { effects.push("history"); return { messages: [] }; } }; } },
    send: async () => { effects.push("reply"); return { text: "unexpected" }; },
  });
  const input = { platform, channelId: "C1", ownerId: "U1", agentId: "a", replyModel: { provider: "starter", model: "test-local" }, confirmOwnerChannel: true };
  const missingToken = `Enter the ${platform === "slack" ? "Slack" : "Discord"} bot token before enabling replies.`;
  for (const token of [undefined, "", " \t\r\n "]) {
    await assert.rejects(g.rpc("enable", { ...input, token }), { message: missingToken });
  }
  await assert.rejects(g.rpc("enable", { ...input, token: "example-fresh-test-token", confirmOwnerChannel: false }), /Confirm the owner, channel and model destination/);
  await assert.rejects(g.rpc("enable", { ...input, token: "example-fresh-test-token", channelId: "invalid channel" }), /Choose a valid channel, owner and agent/);
  assert.deepEqual(effects, [], "Incomplete setup must not encrypt, write, read history or reply");
  assert.deepEqual(state, before, "The stopped configuration and prior receipt must survive validation errors");
  await g.close();
});

for (const platform of ["slack", "discord"]) test(platform + " re-enable uses the supplied token unchanged and a fresh baseline without replaying stopped-period messages", async () => {
  const state = { messagingGateways: { configs: { [platform]: { enabled: false, channelId: "C1", ownerId: "U1", agentId: "a", token: `enc:${platform}-old-token`, revision: "stopped", checkpointMessageId: "2" } }, ledger: { prior: { id: "prior", state: "completed", providerMessageId: "saved-reply", receiptProjected: true } } } };
  const originalReceipt = structuredClone(state.messagingGateways.ledger.prior);
  const messages = [{ ...base, id: "4", text: "!agora arrived while stopped" }], encrypted = [], observedTokens = [], replies = [], sent = [];
  let clock = 100000;
  const g = createMessagingGateways({
    getState: () => state, updateState: fn => fn(state), now: () => clock,
    encrypt: value => { encrypted.push(value); return "enc:" + value; }, decrypt: value => value.slice(4),
    adapters: { [platform]: token => { observedTokens.push(token); return { history: async () => ({ messages }), send: async input => { sent.push(input); return { id: "new-reply" }; } }; } },
    send: async input => { replies.push(input); return { text: "new owner response" }; },
  });
  const token = " synthetic-token-with-surrounding-spaces ";
  await g.rpc("enable", { platform, channelId: "C1", ownerId: "U1", agentId: "a", token, confirmOwnerChannel: true, replyModel: { provider: "starter", model: "test-local" } });
  assert.deepEqual(encrypted, [token], "Blank checking must not silently modify a nonblank credential");
  assert.equal(observedTokens[0], token);
  assert.notEqual(state.messagingGateways.configs[platform].revision, "stopped");
  assert.equal(state.messagingGateways.configs[platform].checkpointMessageId, "4");
  await g.rpc("poll", { platform });
  assert.equal(replies.length, 0);
  messages.push({ ...base, id: "5", text: "!agora new owner request" }); clock += 61000;
  await g.rpc("poll", { platform });
  assert.deepEqual(replies.map(row => row.text), ["new owner request"]);
  assert.equal(sent.length, 1);
  assert.deepEqual(state.messagingGateways.ledger.prior, originalReceipt);
  const snapshot = JSON.stringify(await g.rpc("snapshot"));
  assert.ok(!snapshot.includes("synthetic-token") && !snapshot.includes("old-token") && !snapshot.includes("enc:"));
  await g.close();
});

test("official adapter routes stay bounded and preserve reply target", async () => {
  const calls = [];
  const slack = createSlackAdapter({ token: "s".repeat(20), fetchImpl: async (url, init) => { calls.push({ url, init }); return Response.json({ ok: true, ts: "2" }); } });
  await slack.send({ channelId: "C1", threadId: "1", text: "reply" });
  assert.match(calls[0].url, /slack\.com\/api\/chat\.postMessage/); assert.equal(JSON.parse(calls[0].init.body).thread_ts, "1");
  const discord = createDiscordAdapter({ token: "d".repeat(20), fetchImpl: async (url) => { calls.push({ url }); return Response.json({ id: "3" }); } });
  await discord.send({ channelId: "123", text: "reply" }); assert.match(calls.at(-1).url, /discord\.com\/api\/v10\/channels\/123\/messages/);
});

test("first enable baselines history and ignores hostile authors and bot-like messages", async () => {
  const f = fixture([base, { ...base, id: "2", authorId: "U2" }, { ...base, id: "3", text: "agora no prefix" }]);
  assert.equal((await f.g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", replyModel: { provider: "openai", model: "gpt-test" }, token: "t".repeat(20), confirmOwnerChannel: true })).status, "baseline_set");
  assert.equal((await f.g.rpc("poll", { platform: "slack" })).status, "idle");
  assert.equal(f.replies(), 0);
});

test("empty first baseline initializes once and later owner message is processed", async () => {
  const messages = [], f = fixture(messages);
  assert.equal((await f.g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", token: "t".repeat(20), confirmOwnerChannel: true })).status, "baseline_set");
  assert.equal((await f.g.rpc("poll", { platform: "slack" })).status, "idle");
  messages.push({ ...base, id: "2" });
  assert.equal((await f.g.rpc("poll", { platform: "slack" })).status, "idle"); assert.equal(f.replies(), 1);
});

test("automated same-owner messages are ignored and checkpointed", async () => {
  const f = fixture([{ ...base, id: "1", automated: true }]);
  await f.g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", token: "t".repeat(20), confirmOwnerChannel: true });
  await f.g.rpc("poll", { platform: "slack" }); Object.assign(f.state().messagingGateways.configs.slack, { baselineMessageId: "0", checkpointMessageId: null, baselineInitialized: true });
  await f.g.rpc("poll", { platform: "slack" }); assert.equal(f.replies(), 0); assert.equal(f.state().messagingGateways.configs.slack.checkpointMessageId, "1");
});

test("accepted message reserves once and completed message is not replayed", async () => {
  const f = fixture([{ ...base, id: "1" }]);
  await f.g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", token: "t".repeat(20), confirmOwnerChannel: true });
  await f.g.rpc("poll", { platform: "slack" });
  Object.assign(f.state().messagingGateways.configs.slack, { baselineMessageId: "0", checkpointMessageId: null, baselineInitialized: true });
  assert.equal((await f.g.rpc("poll", { platform: "slack" })).status, "idle");
  assert.equal(f.replies(), 1);
  assert.deepEqual(f.state().messagingGateways.configs.slack.replyModel, { provider: "openai", model: "gpt-test", label: "gpt-test", destination: "" });
  const receiptId = Object.values(f.state().messagingGateways.ledger)[0].id;
  await f.g.rpc("projectReceipt", { id: receiptId });
  assert.equal(f.state().messagingGateways.ledger[receiptId].receiptProjected, true);
  assert.equal((await f.g.rpc("tick")).length, 1);
  assert.equal(Object.values(f.state().messagingGateways.ledger)[0].providerMessageId, "reply");
  assert.equal((await f.g.rpc("poll", { platform: "slack" })).status, "idle");
  assert.equal(f.replies(), 1);
});

test("completed ledger survives a fresh gateway instance", async () => {
  const f = fixture([{ ...base, id: "1" }]);
  await f.g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", token: "t".repeat(20), confirmOwnerChannel: true });
  await f.g.rpc("poll", { platform: "slack" }); Object.assign(f.state().messagingGateways.configs.slack, { baselineMessageId: "0", checkpointMessageId: null, baselineInitialized: true }); await f.g.rpc("poll", { platform: "slack" });
  const restarted = createMessagingGateways({
    getState: f.state, updateState: fn => fn(f.state()), encrypt: async v => "enc:" + v, decrypt: async v => String(v).slice(4),
    adapters: { slack: () => ({ history: async () => ({ messages: [{ ...base, id: "1" }] }), send: async () => ({ id: "again" }) }) },
    send: async () => ({ text: "no retry" }),
  });
  assert.equal((await restarted.rpc("poll", { platform: "slack" })).status, "idle"); assert.equal(f.replies(), 1);
});

test("agent uncertainty pauses and never automatically retries", async () => {
  const f = fixture([{ ...base, id: "1" }]);
  await f.g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", token: "t".repeat(20), confirmOwnerChannel: true });
  await f.g.rpc("poll", { platform: "slack" }); Object.assign(f.state().messagingGateways.configs.slack, { baselineMessageId: "0", checkpointMessageId: null, baselineInitialized: true });
  const failed = createMessagingGateways({
    getState: f.state, updateState: fn => fn(f.state()),
    encrypt: async v => "enc:" + v, decrypt: async v => String(v).slice(4),
    adapters: { slack: () => ({ history: async () => ({ messages: [{ ...base, id: "1" }] }), send: async () => ({ id: "x" }) }) },
    send: async () => { throw Error("uncertain"); },
  });
  assert.equal((await failed.rpc("poll", { platform: "slack" })).status, "unknown");
  assert.equal(f.state().messagingGateways.configs.slack.paused, true); assert.equal(f.state().messagingGateways.ledger["slack:C1:1"].state, "unknown");
  assert.equal((await failed.rpc("reconcile", { id: "slack:C1:1", decision: "accept-unknown" })).status, "skipped");
  f.state().messagingGateways.configs.slack.nextPollAt = 0;
  assert.equal((await failed.rpc("poll", { platform: "slack" })).status, "idle");
  assert.equal(f.replies(), 0);
});

test("pagination overflow fails closed", async () => {
  const f = fixture([]); await f.g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", token: "t".repeat(20), confirmOwnerChannel: true }); Object.assign(f.state().messagingGateways.configs.slack, { baselineInitialized: true, checkpointMessageId: "0" });
  let clock = 0; const many = createMessagingGateways({ getState: f.state, updateState: fn => fn(f.state()), now: () => clock, encrypt: async v => "enc:" + v, decrypt: async v => String(v).slice(4), adapters: { slack: () => ({ history: async () => ({ messages: [], nextCursor: "forever" }) }) }, send: async () => ({ text: "x" }) });
  for (let i = 0; i < 20; i++) { clock += 60000; assert.equal((await many.rpc("poll", { platform: "slack" })).status, "collecting"); }
  clock += 60000; await assert.rejects(many.rpc("poll", { platform: "slack" }), /bounded page limit/);
});

test("concurrent polls do not duplicate a reserved message", async () => {
  let release; const gate = new Promise(resolve => { release = resolve; }); let state = { messagingGateways: { configs: { slack: { enabled: true, paused: false, channelId: "C1", ownerId: "U1", agentId: "a", token: "enc:" + "t".repeat(20), revision: "r", baselineMessageId: "0", checkpointMessageId: null, baselineInitialized: true } }, ledger: {} } };
  const g = require("../src/messaging-gateways.cjs").createMessagingGateways({ getState: () => state, updateState: fn => fn(state), encrypt: async v => "enc:" + v, decrypt: async v => v.slice(4), adapters: { slack: () => ({ history: async () => { await gate; return { messages: [{ ...base, id: "1" }] }; }, send: async () => ({ id: "reply" }) }) }, send: async () => ({ text: "reply" }) });
  const pending = g.rpc("poll", { platform: "slack" }); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await g.rpc("poll", { platform: "slack" })).status, "busy"); release(); await pending;
});

test("numeric message ordering does not skip 10 after checkpoint 9", async () => {
  const messages = [{ ...base, id: "9" }], f = fixture(messages);
  await f.g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", token: "t".repeat(20), confirmOwnerChannel: true });
  await f.g.rpc("poll", { platform: "slack" });
  Object.assign(f.state().messagingGateways.configs.slack, { baselineInitialized: true, checkpointMessageId: "9" });
  messages.push({ ...base, id: "10" });
  await f.g.rpc("poll", { platform: "slack" });
  assert.equal(f.replies(), 1);
  assert.equal(f.state().messagingGateways.configs.slack.checkpointMessageId, "10");
});

test("Discord paginated backlog processes more than one hundred messages without skipping", async () => {
  const state = { conversations: [], messagingGateways: { configs: { discord: { enabled: true, paused: false, channelId: "C1", ownerId: "U1", agentId: "a", replyModel: { provider: "openai", model: "m" }, token: "enc:t", revision: "r", baselineInitialized: true, checkpointMessageId: "0" } }, ledger: {} } };
  const pages = [Array.from({ length: 100 }, (_, i) => ({ ...base, id: String(i + 1), channelId: "C1" })), Array.from({ length: 100 }, (_, i) => ({ ...base, id: String(i + 101), channelId: "C1" }))];
  let calls = 0, sent = 0;
  const g = createMessagingGateways({ getState: () => state, updateState: fn => fn(state), encrypt: async v => v, decrypt: async v => v.slice(4), adapters: { discord: () => ({ history: async () => ({ messages: pages[calls++] || [], nextCursor: calls < 2 ? "next" : null, cursorMode: "before" }), send: async () => { sent++; return { id: String(sent) }; } }) }, send: async () => ({ text: "ok" }) });
  assert.equal((await g.rpc("poll", { platform: "discord" })).status, "idle");
  assert.equal(calls, 2); assert.equal(sent, 200);
});

test("aborting inference marks the first message unknown and never dispatches the next", async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const state = { conversations: [], messagingGateways: { configs: { slack: { enabled: true, paused: false, channelId: "C1", ownerId: "U1", agentId: "a", replyModel: { provider: "openai", model: "m" }, token: "enc:t", revision: "r", baselineInitialized: true, checkpointMessageId: "0" } }, ledger: {} } };
  const messages = [{ ...base, id: "1" }, { ...base, id: "2" }]; let sends = 0;
  const g = createMessagingGateways({ getState: () => state, updateState: fn => fn(state), encrypt: async v => v, decrypt: async v => v.slice(4), adapters: { slack: () => ({ history: async () => ({ messages }), send: async () => ({ id: "p" }) }) }, send: async () => { sends++; await gate; return { text: "late" }; } });
  const running = g.rpc("poll", { platform: "slack" });
  for (let i = 0; i < 20 && sends === 0; i++) await new Promise(resolve => setImmediate(resolve));
  await g.rpc("stop", { platform: "slack" }); release(); await running;
  assert.equal(sends, 1); assert.equal(Object.values(state.messagingGateways.ledger)[0].state, "unknown");
});

test("provider rate limit backs off at least sixty seconds", async () => {
  let clock = 1000, calls = 0;
  const state = { conversations: [], messagingGateways: { configs: { slack: { enabled: true, paused: false, channelId: "C1", ownerId: "U1", agentId: "a", replyModel: { provider: "openai", model: "m" }, token: "enc:t", revision: "r", baselineInitialized: true, checkpointMessageId: "0" } }, ledger: {} } };
  const g = createMessagingGateways({ getState: () => state, updateState: fn => fn(state), encrypt: async v => v, decrypt: async v => v.slice(4), now: () => clock, adapters: { slack: () => ({ history: async () => { calls++; const e = Error("rate"); e.retryAfterMs = 1; throw e; } }) }, send: async () => ({ text: "ok" }) });
  assert.equal((await g.rpc("poll", { platform: "slack" })).status, "backoff");
  assert.equal(state.messagingGateways.configs.slack.nextPollAt, 61000);
  clock += 59999; assert.equal((await g.rpc("poll", { platform: "slack" })).status, "backoff"); assert.equal(calls, 1);
});

test("unprojected terminal receipts apply backpressure before new work", async () => {
  const f = fixture([{ ...base, id: "new" }]);
  await f.g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", token: "t".repeat(20), confirmOwnerChannel: true });
  const ledger = f.state().messagingGateways.ledger;
  for (let i = 0; i < 2048; i++) ledger[`old:${i}`] = { id: `old:${i}`, state: "completed", receiptProjected: false, at: i, platform: "slack", messageId: String(i) };
  Object.assign(f.state().messagingGateways.configs.slack, { baselineInitialized: true, checkpointMessageId: "0" });
  assert.equal((await f.g.rpc("poll", { platform: "slack" })).status, "paused");
  assert.equal(f.state().messagingGateways.configs.slack.paused, true);
});

test("malformed successful provider responses fail closed", async () => {
  const slack = createSlackAdapter({ token: "s".repeat(20), fetchImpl: async () => Response.json({ ok: false, messages: [] }) });
  await assert.rejects(slack.history({ channelId: "C1" }), /Slack rejected the gateway request/);
  const discord = createDiscordAdapter({ token: "d".repeat(20), fetchImpl: async () => Response.json({ messages: [] }) });
  await assert.rejects(discord.history({ channelId: "C1" }), /Discord returned an invalid history response/);
  const incomplete = createSlackAdapter({token:"s".repeat(20),fetchImpl:async()=>Response.json({ok:true,messages:[],has_more:true})});
  await assert.rejects(incomplete.history({channelId:"C1"}),/no continuation cursor/);
});

test("inbound command normalization preserves line breaks and accepts the bounded 4000-character body", async () => {
  const body = "/agora " + "x".repeat(2000) + "\r\n" + "y".repeat(MAX_COMMAND_CHARS - 7 - 2000 - 2);
  const adapter = createSlackAdapter({ token: "s".repeat(20), fetchImpl: async () => Response.json({ ok: true, messages: [{ ts: "1", user: "U1", text: body }] }) });
  const result = await adapter.history({ channelId: "C1" });
  assert.ok(result.messages[0].text.length <= MAX_COMMAND_CHARS);
  assert.match(result.messages[0].text, /\n/);
});

test("a 3801-character inbound command reaches the agent with line breaks preserved", async () => {
  const command = "/agora " + "x".repeat(1800) + "\r\n" + "y".repeat(1992), sent = [];
  const state = { messagingGateways: { configs: { slack: { enabled: true, paused: false, channelId: "C1", ownerId: "U1", agentId: "a", replyModel: { provider: "openai", model: "m" }, token: "enc:t", revision: "r", baselineInitialized: true, checkpointMessageId: "0" } }, ledger: {} } };
  const g = createMessagingGateways({ getState: () => state, updateState: fn => fn(state), decrypt: async v => v.slice(4), encrypt: async v => v, adapters: { slack: () => ({ history: async () => ({ messages: [{ id: "1", channelId: "C1", authorId: "U1", automated: false, text: command }] }), send: async value => { sent.push(value); return { id: "reply" }; } }) }, send: async input => ({ text: input.text }) });
  await g.rpc("poll", { platform: "slack" });
  assert.equal(sent[0].text.length, 3793); assert.match(sent[0].text, /\n/);
});

test("baseline failure or stop cannot leave a gateway enabled", async () => {
  let release; const wait = new Promise(resolve => { release = resolve; });
  const state = { messagingGateways: { configs: {}, ledger: {} } };
  const g = createMessagingGateways({ getState: () => state, updateState: fn => fn(state), encrypt: async v => v, decrypt: async v => v, adapters: { slack: () => ({ history: async () => { await wait; throw Error("baseline unavailable"); } }) }, send: async () => ({ text: "never" }) });
  const pending = g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", replyModel: { provider: "openai", model: "m" }, token: "t".repeat(20), confirmOwnerChannel: true });
  await new Promise(resolve => setImmediate(resolve));
  await g.rpc("stop", { platform: "slack" }); release();
  await assert.rejects(pending, /aborted|baseline unavailable|configuration changed/i);
  assert.equal(state.messagingGateways.configs.slack.enabled, false);
});

test("stop during encryption supersedes an enable before it can publish", async () => {
  let release; const wait = new Promise(resolve => { release = resolve; });
  let candidateWrites = 0, baselineReads = 0;
  const state = { messagingGateways: { configs: {}, ledger: {} } };
  const g = createMessagingGateways({ getState: () => state, updateState: fn => { fn(state); if (state.messagingGateways.configs.slack?.enabling) candidateWrites++; }, encrypt: async value => { await wait; return "enc:" + value; }, decrypt: async value => value.slice(4), adapters: { slack: () => ({ history: async () => { baselineReads++; return { messages: [] }; } }) }, send: async () => ({ text: "never" }) });
  const enabling = g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", replyModel: { provider: "openai", model: "m" }, token: "t".repeat(20), confirmOwnerChannel: true });
  await new Promise(resolve => setImmediate(resolve));
  await g.rpc("stop", { platform: "slack" }); release();
  await assert.rejects(enabling, /superseded|changed/i);
  assert.equal(state.messagingGateways.configs.slack, undefined);
  assert.equal(candidateWrites, 0, "Stop must fence persistence before stale setup writes");
  assert.equal(baselineReads, 0, "Stop must fence remote history before stale setup reads");
});

test("reconfigure and close fence a pending history collection", async () => {
  let release; const wait = new Promise(resolve => { release = resolve; }); let calls = 0;
  const state = { messagingGateways: { configs: { slack: { enabled: true, paused: false, channelId: "old", ownerId: "U1", agentId: "a", replyModel: { provider: "openai", model: "m" }, token: "enc:t", revision: "old", baselineInitialized: true, checkpointMessageId: "0" } }, ledger: {} } };
  const g = createMessagingGateways({ getState: () => state, updateState: fn => fn(state), encrypt: async value => "enc:" + value, decrypt: async value => value.slice(4), adapters: { slack: () => ({ history: async () => { calls++; if (calls === 1) { await wait; return { messages: [], nextCursor: "old-cursor" }; } return { messages: [] }; }, send: async () => ({ id: "reply" }) }) }, send: async () => ({ text: "reply" }) });
  const polling = g.rpc("poll", { platform: "slack" }); await new Promise(resolve => setImmediate(resolve));
  const reconfigured = g.rpc("enable", { platform: "slack", channelId: "new", ownerId: "U1", agentId: "a", replyModel: { provider: "openai", model: "m" }, token: "t".repeat(20), confirmOwnerChannel: true });
  release(); await assert.rejects(polling, /changed|aborted|unknown/i); await reconfigured;
  assert.equal(state.messagingGateways.configs.slack.channelId, "new"); assert.equal(state.messagingGateways.configs.slack.enabled, true);
  const closed = createMessagingGateways({ getState: () => state, updateState: fn => fn(state), encrypt: async value => "enc:" + value, decrypt: async value => value.slice(4), adapters: { slack: () => ({ history: async () => { await new Promise(resolve => { release = resolve; }); return { messages: [] }; } }) }, send: async () => ({ text: "never" }) });
  const pending = closed.rpc("poll", { platform: "slack" }); await new Promise(resolve => setImmediate(resolve)); await closed.close(); release(); await assert.rejects(pending, /aborted|changed|closed/i);
});

test("a command arriving immediately after baseline is not lost before the first poll", async () => {
  const messages = [], f = fixture(messages);
  await f.g.rpc("enable", { platform: "slack", channelId: "C1", ownerId: "U1", agentId: "a", token: "t".repeat(20), confirmOwnerChannel: true });
  messages.push({ ...base, id: "2", text: "/agora arrived after enable" });
  await f.g.rpc("poll", { platform: "slack" });
  assert.equal(f.replies(), 1); assert.equal(f.state().messagingGateways.configs.slack.checkpointMessageId, "2");
});

test("settings projection excludes collected channel content and cursors",async()=>{
 const f=fixture([]);await f.g.rpc("enable",{platform:"slack",channelId:"C1",ownerId:"U1",agentId:"a",token:"t".repeat(20),confirmOwnerChannel:true});
 f.state().messagingGateways.configs.slack.pendingHistory={messages:[{text:"PRIVATE OTHER AUTHOR TEXT"}],cursor:"PRIVATE_CURSOR",pages:1};
 const snapshot=await f.g.rpc("snapshot");assert.equal(snapshot.gateways.slack.pendingHistory.count,1);assert.ok(!JSON.stringify(snapshot).includes("PRIVATE"));assert.ok(!JSON.stringify(snapshot).includes("enc:"));
});

test("recovery of a previous grant does not pause or advance its replacement",async()=>{
 const f=fixture([]);await f.g.rpc("enable",{platform:"slack",channelId:"C1",ownerId:"U1",agentId:"a",token:"t".repeat(20),confirmOwnerChannel:true});
 const old=f.state().messagingGateways.configs.slack;
 f.state().messagingGateways.ledger["slack:C1:2"]={id:"slack:C1:2",runId:"old-run",platform:"slack",channelId:"C1",ownerId:"U1",revision:old.revision,state:"reserved",messageId:"2"};
 await f.g.rpc("stop",{platform:"slack"});await f.g.rpc("enable",{platform:"slack",channelId:"C1",ownerId:"U1",agentId:"a",token:"t".repeat(20),confirmOwnerChannel:true});
 await f.g.rpc("recover");assert.equal(f.state().messagingGateways.configs.slack.paused,false);
 await f.g.rpc("reconcile",{id:"slack:C1:2",decision:"accept-unknown"});assert.equal(f.state().messagingGateways.configs.slack.checkpointMessageId,null);
});

// Read evidence, delivery and account replacement for both platforms.
function botEvidenceRig(platform) {
  let clock = 100000, posts = 0, pending, sent = {id:"42"};
  const state = {};
  const input = { platform, channelId:"123", ownerId:"77", agentId:"a", token:"t".repeat(20),
    confirmOwnerChannel:true, replyModel:{provider:"starter",model:"test"} };
  const options = { getState:()=>structuredClone(state), updateState:f=>f(state), now:()=>clock,
    encrypt:()=> "encrypted", decrypt:()=>input.token, send:async()=>({text:"DOKOKOK"}),
    adapters:{ [platform]:token=>{
      const create = platform==="slack" ? createSlackAdapter : createDiscordAdapter;
      const http = create({ token, fetchImpl:async()=>pending() });
      return {history:args=>http.history(args), send:async()=>{posts++;return sent;}};
    } } };
  let g=createMessagingGateways(options);
  const self = {
    history:fn=>{ pending=fn; },
    data:(rows=[],cursor="")=>self.history(()=>Response.json(platform==="slack"
      ? {ok:true, messages:rows, response_metadata:{next_cursor:cursor}}:rows)),
    ask:()=>self.data([platform==="slack"?{ts:"3",user:"77",text:"!agora reply OK"}:
      {id:"3",channel_id:"123",author:{id:"77"},content:"!agora reply OK"}]),
    enable:(patch={})=>g.rpc("enable",{...input,...patch}), stop:()=>g.rpc("stop",{platform}),
    poll:()=>{ clock+=61000; return g.rpc("poll",{platform}); },
    snapshot:()=>g.rpc("snapshot"), bot:async()=>(await self.snapshot()).gateways[platform],
    restart:async()=>{await g.close();g=createMessagingGateways(options);await g.rpc("recover");},
    setSent:v=>{sent=v;}, postCount:()=>posts, close:()=>g.close()
  };
  self.data();
  return self;
}

for (const platform of ["slack","discord"]) {
  test(platform+" attempts, access denial and recovery preserve only successful history reads", async t=>{
    const f=botEvidenceRig(platform); t.after(f.close); await f.enable();
    assert.equal((await f.bot()).lastReadAt,100000);
    assert.equal((await f.bot()).lastReadKind,"baseline");
    await f.poll(); await f.restart();
    assert.equal((await f.bot()).lastReadAt,161000);
    assert.equal((await f.bot()).lastReadKind,"history");
    f.history(()=>Response.json({sensitive:"private sample"},{status:403}));
    await assert.rejects(f.poll());
    const failed=await f.bot();
    assert.equal(failed.lastCheckedAt,222000);
    assert.equal(failed.lastReadAt,161000);
    assert.match(failed.lastError,/permission/i);
    f.history(()=>Response.json(platform==="slack"
      ? {ok:false,error:"token_expired",detail:"private sample"}:{detail:"private sample"},
      {status:platform==="slack"?200:401}));
    await assert.rejects(f.poll());
    assert.match((await f.bot()).lastError,platform==="slack"?/expired/i:/token/i);
    assert.doesNotMatch(JSON.stringify(await f.snapshot()),/private sample|encrypted|tttttt/);
    f.data(); await f.poll();
    assert.equal((await f.bot()).lastError,null);
    assert.equal((await f.bot()).lastReadAt,344000);
    assert.equal(f.postCount(),0);
  });

  test(platform+" stopped and replaced configurations cannot inherit a delivery",async t=>{
    const f=botEvidenceRig(platform); t.after(f.close); await f.enable(); f.ask(); await f.poll();
    assert.equal(f.postCount(),1);
    const receipt=async()=>(await f.snapshot()).receipts[0];
    assert.equal((await receipt()).currentConfiguration,true);
    assert.equal((await receipt()).channelId,"123");
    await f.stop();
    assert.equal((await receipt()).currentConfiguration,false);
    assert.ok(!(await f.bot()).lastReadAt);
    f.data();await f.enable();
    assert.equal((await receipt()).currentConfiguration,false,"same destination, new configuration");
    await f.stop();await f.enable({channelId:"999"});
    assert.equal((await receipt()).currentConfiguration,false);
    assert.equal((await receipt()).channelId,"123");
    assert.equal(f.postCount(),1);
  });

  test(platform+" late result after stop cannot certify the replacement channel",async t=>{
    const f=botEvidenceRig(platform); t.after(f.close); await f.enable();
    let started,finish;
    const began=new Promise(r=>{started=r;});
    f.history(()=>new Promise(r=>{finish=r;started();}));
    const pending=assert.rejects(f.poll());await began;
    await f.stop();f.data();await f.enable({channelId:"999"});
    finish(Response.json(platform==="slack"?{ok:true,messages:[]}:[]));await pending;
    assert.equal((await f.bot()).lastReadKind,"baseline");
    assert.equal((await f.bot()).channelId,"999");
    assert.equal((await f.bot()).lastError,null);
  });

  test(platform+" missing send acknowledgement stays uncertain and does not retry",async t=>{
    const f=botEvidenceRig(platform);t.after(f.close);await f.enable();f.ask();f.setSent({});
    const result=await f.poll();assert.equal(result.status,"unknown");
    await f.restart();assert.equal((await f.poll()).status,"paused");
    assert.equal(f.postCount(),1);assert.equal((await f.snapshot()).receipts[0].state,"unknown");
    assert.equal((await f.bot()).lastReadAt,161000);
  });
}

test("partial Slack reads and revoked access never advance the last complete check",async t=>{
  const f=botEvidenceRig("slack");t.after(f.close);await f.enable();f.data([],"more");
  assert.equal((await f.poll()).status,"collecting");await f.restart();
  assert.equal((await f.bot()).lastReadKind,"baseline");
  f.history(()=>Response.json({ok:false,error:"token_revoked"}));await assert.rejects(f.poll());
  assert.match((await f.bot()).lastError,/revoked/i);assert.equal((await f.bot()).lastReadAt,100000);
  f.data();await f.poll();assert.equal((await f.bot()).lastReadAt,283000);
  assert.equal((await f.bot()).pendingHistory,null);
});

for (const platform of ["slack","discord"]) {
  test(platform+" adapter requires a well-formed acknowledgement for the requested channel", async()=>{
    const create=platform==="slack"?createSlackAdapter:createDiscordAdapter;
    const envelope=(id,channel)=>platform==="slack"?{ok:true,ts:id,channel}:{id,channel_id:channel};
    for (const body of [envelope("3","456"),envelope(" ","123"),envelope({},"123")]) {
      const adapter=create({token:"t".repeat(20),fetchImpl:async()=>Response.json(body)});
      await assert.rejects(adapter.send({channelId:"123",text:"test"}),/did not confirm/);
    }
    const ok=create({token:"t".repeat(20),fetchImpl:async()=>Response.json(envelope("3","123"))});
    assert.deepEqual(await ok.send({channelId:"123",text:"test"}),{id:"3"});
  });
}
