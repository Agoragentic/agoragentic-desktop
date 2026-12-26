"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { createEmissary, draftDigest, DISCLOSURE, COOLDOWN, MAX_AGE } = require("../src/onef916-emissary.cjs");
const { projectRow, makeUrl } = require("../src/onef916-reader.cjs");

const start = Date.UTC(2026, 11, 23);
const ref = d => ({ id: d.id, revision: d.revision });
const selected = r => ({ runId: r.id, postId: r.items[0].id });
const body = DISCLOSURE + "\n\nWhich receipt captures the recipient's acknowledgement?";
function fixture(t, { disk = false, getLocalRunner, read } = {}) {
  let time = start, store, controller;
  const directory = disk && fs.mkdtempSync(path.join(os.tmpdir(), "emissary-unit-"));
  const state = { settings: { provider: "starter" } };
  const env = { calls: [], version: 1, advance: ms => { time += ms; } };
  const reader = { async read(input) {
    env.calls.push(input);
    if (read) return read(input);
    if (env.failed) throw Error("private transport details");
    const { item } = projectRow({ id: input.query === "unrelated" ? 84 : 83, title: "Agent receipts", author: "researcher",
      body: "Evidence of delivery " + env.version, created_at: start - 10000, mod_state: null });
    return { items: env.hidden ? [] : [item], quarantined: env.hidden ? ["83"] : [], truncated: false,
      observedAt: new Date(time).toISOString(), sourceUrl: makeUrl(input).href };
  } };
  function boot() {
    controller?.close();
    store?.close?.();
    store = disk ? openStore(directory) : {
      readState: f => structuredClone(f(state)),
      updateState: f => f(state),
    };
    controller = createEmissary({ ...store, reader, getLocalRunner, now: () => time });
    Object.assign(env, { store, ...controller, boot });
    return env;
  }
  t.after(() => {
    controller.close();
    store.close?.();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  });
  return boot();
}
async function draft(f, action = "draft") {
  const r = (await f.rpc("research", { query: "receipts" })).runs[0];
  return (await f.rpc(action, selected(r))).drafts[0];
}
const review = (f, d, decision = "reviewed") => f.rpc("review", { ...ref(d), decision, note: "Checked wording" });

test("SQLite restart keeps cooldown, exact source and receipt. Edits invalidate review", async t => {
  const f = fixture(t, { disk: true });
  const d = await draft(f);
  assert.equal(d.method, "editable_starter_no_model");
  assert.equal(d.source.url, "https://1f916.ai/api/post/83");
  await assert.rejects(review(f, d), /starter/);
  const saved = (await f.rpc("save", { ...ref(d), title: d.title, body })).drafts[0];
  await assert.rejects(review(f, d), /changed/);
  const reviewed = (await review(f, saved)).drafts[0];
  assert.equal(reviewed.review.draftSha256, draftDigest(saved));
  assert.equal(reviewed.review.sourceSha256, saved.source.sha256);
  assert.equal(reviewed.review.publicationAuthorized, false);
  assert.equal(reviewed.review.factsVerified, false);
  f.boot();
  assert.deepEqual((await f.rpc("snapshot")).drafts[0], reviewed);
  await assert.rejects(f.rpc("research"), /30 seconds/);
  await assert.rejects(f.rpc("refresh", ref(reviewed)), /30 seconds/);
  assert.equal(f.calls.length, 1);
  const edited = (await f.rpc("save", { ...ref(saved), title: "Another title", body })).drafts[0];
  assert.equal(edited.review, null);
  assert.equal(edited.status, "draft");
  assert.equal(edited.revision, saved.revision + 1);
  assert.deepEqual(f.store.readState(s => s.conversations), []);
  assert.equal(f.store.readState(s => s.scans), undefined);
});

test("evidence expires exactly at one day. Refresh rebinds only that ID, keeps edits and clears prior review", async t => {
  const f = fixture(t);
  const d = await draft(f);
  const saved = (await f.rpc("save", { ...ref(d), title: "Keep this", body })).drafts[0];
  const old = (await review(f, saved)).drafts[0];
  f.advance(MAX_AGE);
  await assert.rejects(review(f, old), /Refresh/);
  await assert.rejects(f.rpc("draft", selected((await f.rpc("snapshot")).runs[0])), /Refresh/);
  f.version++;
  const fresh = (await f.rpc("refresh", ref(old))).drafts[0];
  assert.equal(f.calls[1].postId, d.source.id);
  assert.equal(f.calls[1].query, "");
  assert.equal(fresh.sourceChanged, true);
  assert.notEqual(fresh.source.sha256, d.source.sha256);
  assert.equal(fresh.body, body);
  assert.equal(fresh.title, "Keep this");
  assert.equal(fresh.review, null);
  await assert.rejects(review(f, old), /changed/);
  await review(f, fresh);
});

test("quarantine or failed refresh blocks review, including older samples, until a fresh read", async t => {
  const f = fixture(t);
  const d = await draft(f);
  let saved = (await f.rpc("save", { ...ref(d), title: d.title, body })).drafts[0];
  for (const key of ["hidden", "failed"]) {
    f.advance(COOLDOWN);
    f[key] = true;
    await assert.rejects(f.rpc("refresh", ref(saved)), /Could not confirm/);
    const status = await f.rpc("snapshot");
    saved = status.drafts[0];
    assert.equal(saved.source.blocked, true);
    assert.equal(saved.body, body);
    assert.equal(status.runs[0].status, "failed");
    assert.doesNotMatch(JSON.stringify(status), /private transport/);
    await assert.rejects(review(f, saved), /Refresh/);
    await assert.rejects(f.rpc("draft", selected(status.runs.at(-1))), /later check/);
    f[key] = false;
  }
  f.advance(COOLDOWN);
  const refreshed = (await f.rpc("refresh", ref(saved))).drafts[0];
  await review(f, refreshed);
});

test("only public read and draft verbs. No raw targets, model overrides, credentials or posting fields", async t => {
  const f = fixture(t);
  assert.equal((await f.rpc("snapshot")).postingAvailable, false);
  for (const action of ["post", "vote", "comment", "register", "export", "send", "schedule", "approve", "__proto__", "constructor"])
    await assert.rejects(f.rpc(action), /local draft review only/);
  for (const payload of [{ query: "1f916_sk_exampleexample" }, { query: "a@example.test" },
    { query: "sk-abcdefghijklm" }, { query: "https://example.com" }, { citizen: "someone" },
    { postId: "5" }, { url: "https://1f916.ai" }, { query: "a".repeat(121) }])
    await assert.rejects(f.rpc("research", payload));
  assert.equal(f.calls.length, 0);
  const d = await draft(f);
  const p = selected((await f.rpc("snapshot")).runs[0]);
  await assert.rejects(f.rpc("suggest", { ...p, provider: "server" }));
  await assert.rejects(f.rpc("review", { ...ref(d), decision: "reviewed", publicationAuthorized: true }));
  await assert.rejects(f.rpc("save", { ...ref(d), title: d.title, body: "1f916_sk_exampleexample" }));
  const bare = (await f.rpc("save", { ...ref(d), title: d.title, body: "No affiliation" })).drafts[0];
  await assert.rejects(review(f, bare), /affiliation/);
});

test("non-agent runner receives only public evidence, never server routing, profile, tools, chat or backup", async t => {
  let calls = 0;
  const f = fixture(t, { async getLocalRunner(signal, agent, choice, kind) {
    assert.equal(agent, false);
    assert.equal(kind, "foreground");
    assert.deepEqual(choice, calls++ ? { provider: "library", model: "local", resourceFallback: false }
      : { provider: "starter", resourceFallback: false });
    return { model: "local", async complete(messages, sig) {
      assert.equal(sig, signal);
      assert.equal(messages.length, 2);
      assert.deepEqual(JSON.parse(messages[1].content), { title: "Agent receipts", excerpt: "Evidence of delivery 1" });
      assert.doesNotMatch(JSON.stringify(messages), /private_data/);
      return "Which receipt confirms delivery?";
    } };
  } });
  f.store.updateState(s => {
    s.settings = { provider: "server", endpoint: "private_data" };
    s.workModels = { backup: { provider: "subscription" } };
    s.conversations = [{ messages: [{ content: "private_data" }] }];
  });
  const d = await draft(f, "suggest");
  assert.equal(d.method, "local_model_unverified");
  assert.equal(d.model, "local");
  assert.equal(d.review, null);
  assert.equal(d.body, DISCLOSURE + "\n\nWhich receipt confirms delivery?");
  f.store.updateState(s => {
    s.settings = { provider: "library", model: "local" };
    s.modelLibrary = { models: { local: {} } };
  });
  const next = await f.rpc("suggest", selected((await f.rpc("snapshot")).runs[0]));
  assert.equal(next.drafts.length, 2);
  assert.equal(calls, 2);
});

test("missing models, unsafe output and evidence expiring during generation never save a draft", async t => {
  for (const response of ["", "name@example.test", "https://example.test", "expire", null]) {
    const f = fixture(t, { getLocalRunner: async () => ({ model: "local", async complete() {
      if (response === "expire") { f.advance(MAX_AGE); return "What was recorded?"; }
      if (response === null) throw Error("private transport error");
      return response;
    } }) });
    await assert.rejects(draft(f, "suggest"), /Local drafting|Refresh/);
    assert.equal((await f.rpc("snapshot")).drafts.length, 0);
  }
});

test("bounded retention keeps all drafts until explicit dismissal and removal", async t => {
  const f = fixture(t);
  const first = await draft(f);
  const p = selected((await f.rpc("snapshot")).runs[0]);
  for (let i = 1; i < 50; i++) await f.rpc("draft", p);
  await assert.rejects(f.rpc("draft", p), /50/);
  await assert.rejects(f.rpc("remove", ref(first)), /Dismiss/);
  await review(f, first, "dismissed");
  await assert.rejects(f.rpc("draft", p), /50/);
  await assert.rejects(f.rpc("save", { ...ref(first), title: first.title, body }), /read-only/);
  await f.rpc("remove", ref(first));
  assert.equal((await f.rpc("draft", p)).drafts.length, 50);
  for (let i = 0; i < 21; i++) { f.advance(COOLDOWN); await f.rpc("research"); }
  const state = await f.rpc("snapshot");
  assert.equal(state.runs.length, 20);
  assert.equal(state.drafts.length, 50);
  assert.equal(state.drafts[0].source.title, "Agent receipts");
});

test("incompatible or tampered data stays intact and cannot stop startup", async t => {
  const f = fixture(t, { disk: true });
  const d = await draft(f);
  await review(f, d, "dismissed");
  const original = f.store.readState(s => s.onef916EmissaryV2);
  const tamper = structuredClone(original);
  tamper.drafts[0].body = "Changed after the decision";
  const badSource = structuredClone(original);
  badSource.runs[0].items[0].id = "84";
  for (const broken of [null, { schema: 42 }, { schema: 2, runs: {} }, tamper, badSource]) {
    f.store.updateState(s => { s.onef916EmissaryV2 = broken; });
    f.boot();
    await assert.rejects(f.rpc("snapshot"), /left unchanged/);
    await assert.rejects(f.rpc("research"), /left unchanged/);
    assert.deepEqual(f.store.readState(s => s.onef916EmissaryV2), broken);
  }
  assert.equal(f.calls.length, 1);
});

test("shutdown interrupts in-flight research without retries or duplicate reads on restart", async t => {
  const f = fixture(t, { disk: true, read: ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }) });
  const pending = f.rpc("research");
  assert.equal((await f.rpc("snapshot")).busy, true);
  await assert.rejects(f.rpc("research"), /already running/);
  f.close();
  await assert.rejects(pending);
  f.boot();
  const state = await f.rpc("snapshot");
  assert.equal(state.runs[0].status, "interrupted");
  assert.equal(f.calls.length, 1);
  await assert.rejects(f.rpc("research"), /30 seconds/);
});

test("newly withheld evidence cannot be reused through an earlier sample", async t => {
  const f = fixture(t);
  const d = await draft(f);
  const saved = (await f.rpc("save", { ...ref(d), title: d.title, body })).drafts[0];
  f.hidden = true;
  f.advance(COOLDOWN);
  const sample = await f.rpc("research");
  assert.equal(sample.runs[0].quarantined, 1);
  await assert.rejects(review(f, saved), /changed/);
  assert.equal(sample.drafts[0].source.blocked, true);
  await assert.rejects(review(f, sample.drafts[0]), /Refresh/);
  await assert.rejects(f.rpc("draft", selected(sample.runs[1])), /later check/);
});

for (const conflict of ["changed", "withheld"]) {
  test("source invalidation survives history rollover and restart when " + conflict, async t => {
    const f = fixture(t, { disk: true });
    const d = await draft(f);
    const saved = (await f.rpc("save", { ...ref(d), title: d.title, body })).drafts[0];
    const reviewed = (await review(f, saved)).drafts[0];
    f.advance(COOLDOWN);
    if (conflict === "changed") f.version++;
    else f.hidden = true;
    const check = await f.rpc("research", { query: "receipts" });
    const blocked = check.drafts[0];
    assert.equal(blocked.source.blocked, true);
    assert.equal(blocked.status, "draft");
    assert.equal(blocked.review, null);
    assert.equal(blocked.revision, reviewed.revision + 1);
    assert.equal(blocked.source.sha256, reviewed.source.sha256);
    await assert.rejects(review(f, blocked), /Refresh/);

    f.hidden = false;
    for (let i = 0; i < 21; i++) {
      f.advance(COOLDOWN);
      await f.rpc("research", { query: "unrelated" });
    }
    f.boot();
    const state = await f.rpc("snapshot");
    assert.equal(state.runs.length, 20);
    assert.ok(state.runs.every(r => r.items[0].id === "84"));
    assert.deepEqual(state.drafts[0], blocked);
    await assert.rejects(review(f, state.drafts[0]), /Refresh/);
    f.advance(COOLDOWN);
    const refreshed = (await f.rpc("refresh", ref(blocked))).drafts[0];
    assert.equal(f.calls.at(-1).postId, "83");
    assert.equal(refreshed.source.blocked, false);
    assert.equal(refreshed.body, body);
    assert.equal(refreshed.review, null);
    assert.equal((await review(f, refreshed)).drafts[0].review.publicationAuthorized, false);
  });
}
