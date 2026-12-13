"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUsage, askedWhatYouDid } = require("../src/usage.cjs");
const { createProviders } = require("../src/providers.cjs");

const T = Date.parse("2026-11-29T15:00:00Z");
function fresh() { const state = {}; const u = createUsage({ getState: () => state, updateState: (f) => f(state), now: () => T }); return { state, u }; }

test("records requests, model calls with estimated cost, and actions by source", async () => {
  const { u } = fresh();
  await u.run("chat", async () => {
    u.request({ text: "Email Sam about lunch" });
    u.model({ provider: "openai", model: "gpt-x", inTokens: 1_000_000, outTokens: 100_000 });
    u.model({ provider: "subscription:codex", model: "gpt-5.6-terra", inTokens: 5000, outTokens: 200 });
    u.model({ provider: "local", model: "qwen3-4b", inTokens: 300, outTokens: 40 });
  });
  u.action({ app: "Gmail", tool: "send_email", agentName: "Prime", result: "ran" });
  const snap = await u.rpc("snapshot");
  assert.equal(snap.today.requests, 1); assert.equal(snap.today.modelCalls, 3); assert.equal(snap.today.actions, 1);
  assert.equal(Math.round(snap.monthSpend * 100) / 100, 3.5); // 1M in × $2.50 + 0.1M out × $10
  assert.equal(snap.recent.find((e) => e.provider === "local").source, "chat");
  assert.equal(snap.recent.find((e) => e.type === "action").source, "background");
  assert.match(u.describe(), /1 request from you, 3 model calls/);
  assert.match(u.describe(), /Prime: Gmail · send_email \(ran\)/);
});

test("the monthly limit stops API-key calls but not subscriptions or local models", async () => {
  const { u } = fresh();
  await u.rpc("setLimit", { limit: 1 });
  u.model({ provider: "anthropic", model: "c", inTokens: 400_000, outTokens: 0 }); // $1.20
  assert.throws(() => u.guard("anthropic"), /monthly spending limit of \$1\.00/);
  assert.doesNotThrow(() => u.guard("subscription:codex"));
  assert.doesNotThrow(() => u.guard("local"));
  await u.rpc("setLimit", { limit: 0 });
  assert.doesNotThrow(() => u.guard("anthropic"));
  await assert.rejects(u.rpc("setLimit", { limit: -3 }), /Enter a limit/);
});

test("your own rates and OpenRouter's reported cost are used; CSV escapes text", async () => {
  const { u } = fresh();
  await u.rpc("setRate", { provider: "openai", in: 1, out: 1 });
  const r = u.model({ provider: "openai", model: "m", inTokens: 500_000, outTokens: 500_000 });
  assert.equal(r.cost, 1);
  assert.equal(u.model({ provider: "openrouter", model: "m", inTokens: 9e6, cost: 0.0123 }).cost, 0.0123);
  u.request({ text: 'Say "hi", then stop' });
  const csv = u.csv().split("\n");
  assert.equal(csv[0].split(",")[0], "time");
  assert.ok(csv.some((l) => l.includes('"Say ""hi"", then stop"')));
});

test("providers report tokens and check the limit before calling", async () => {
  const seen = [];
  let blocked = false;
  const providers = createProviders({ getKey: () => "k", setKey: () => {}, beforeCall: () => { if (blocked) throw Error("limit"); }, onUsage: (x) => seen.push(x),
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "hi" }], usage: { input_tokens: 12, output_tokens: 3 } }) }) });
  assert.equal(await providers.complete({ provider: "anthropic", model: "c", messages: [{ role: "user", content: "x" }] }), "hi");
  assert.equal(seen[0].inTokens, 12); assert.equal(seen[0].outTokens, 3); assert.equal(seen[0].provider, "anthropic");
  blocked = true;
  await assert.rejects(providers.complete({ provider: "anthropic", model: "c", messages: [{ role: "user", content: "x" }] }), /limit/);
});

test("provider admission receives a conservative estimate and releases it after transport failure", async () => {
  const { u } = fresh(); const admissions = []; let fail = true;
  const providers = createProviders({ getKey: () => "k", setKey: () => {},
    beforeCall: (provider, context) => { admissions.push(context); return u.guard(provider, u.estimate({ provider, inTokens: context.inTokens, outTokens: context.outTokens })); },
    onUsage: value => u.model(value),
    fetchImpl: async () => { if (fail) throw Error("synthetic transport failure"); return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } }) }; },
  });
  await u.runTask({ id: "provider-task", source: "chat", limit: 0.02 }, async () => {
    await assert.rejects(providers.complete({ provider: "anthropic", model: "c", messages: [{ role: "user", content: "short" }] }), /synthetic transport failure/);
    fail = false;
    assert.equal(await providers.complete({ provider: "anthropic", model: "c", messages: [{ role: "user", content: "short" }] }), "ok");
  });
  assert.equal(admissions.length, 2); assert.ok(admissions[0].inTokens >= 1); assert.equal(admissions[0].outTokens, 1024);
  assert.equal(admissions[0].estimateBasis, "utf8-bytes-plus-bounded-overhead");
  assert.equal(admissions[0].inputBytes, Buffer.byteLength(JSON.stringify([{ role: "user", content: "short" }]), "utf8"));
});

test("one task cap covers concurrent hosted turns and denies the second reservation", async () => {
  const { u } = fresh(); let release;
  const pending = new Promise(resolve => { release = resolve; });
  const providers = createProviders({ getKey: () => "k", setKey: () => {},
    beforeCall: (provider, context) => u.guard(provider, u.estimate({ provider, inTokens: context.inTokens, outTokens: context.outTokens })),
    onUsage: value => u.model(value),
    fetchImpl: async () => { await pending; return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } }) }; },
  });
  await u.runTask({ id: "concurrent-chat", source: "chat", limit: 0.02 }, async () => {
    const first = providers.complete({ provider: "anthropic", model: "c", messages: [{ role: "user", content: "CJK 中文 and code `x()`" }] });
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(providers.complete({ provider: "anthropic", model: "c", messages: [{ role: "user", content: "second" }] }), /cap/);
    release();
    assert.equal(await first, "ok");
  });
  const snap = await u.rpc("snapshot");
  assert.equal(snap.recent.some(e => e.type === "task-limit" && e.taskId === "concurrent-chat"), true);
});

test("'what did you do today?' is recognised, and other questions aren't", () => {
  const now = new Date("2026-11-29T12:00:00Z");
  assert.equal(askedWhatYouDid("What did you do today?", now), "");
  assert.equal(askedWhatYouDid("what have you done so far", now), "");
  assert.equal(askedWhatYouDid("What did you do yesterday?", now), "2026-11-28");
  assert.equal(askedWhatYouDid("show my usage", now), "");
  assert.equal(askedWhatYouDid("What did you do with the old config file in the repo I gave you last week, and why?", now), null);
  assert.equal(askedWhatYouDid("Write a poem about today", now), null);
});

test("chat answers 'what did you do today?' from the ledger without a model", async () => {
  const { createChat } = require("../src/chat.cjs");
  const { u } = fresh();
  u.request({ text: "earlier thing" });
  const state = { settings: { provider: "starter" }, conversations: [{ id: "c", title: "New", updated: "x", messages: [] }] };
  const chat = createChat({ getState: () => state, updateState: (f) => f(state), engine: {}, providers: {}, usage: u, fetchImpl: async () => { throw Error("no model should be called"); } });
  const c = await chat("send", { id: "c", text: "What did you do today?" });
  assert.equal(c.messages.at(-1).kind, "usage-summary");
  assert.match(c.messages.at(-1).content, /2 requests from you/);
});
