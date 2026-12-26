"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const {
  createOnef916Reader,
  containsSecretOrPii,
  makeUrl,
  privateAddress,
  validateTopic,
} = require("../src/onef916-reader.cjs");

const address = { address: "93.184.216.34", family: 4 };

function detail(id, overrides = {}) {
  return {
    id,
    title: `Post ${id}`,
    body: `Evidence for post ${id}`,
    author: "researcher",
    created_at: 1700000000000 + id,
    mod_state: null,
    ...overrides,
  };
}

function transportFor(routes, calls = []) {
  return async (url, options) => {
    calls.push({ url, options });
    const parsed = new URL(url);
    const body = routes[parsed.pathname];
    if (body instanceof Error) throw body;
    if (body === undefined) throw new Error(`unexpected route ${parsed.pathname}`);
    return {
      status: 200,
      headers: { "content-type": "application/json", "content-encoding": "identity" },
      body: Readable.from([JSON.stringify(body)]),
    };
  };
}

function lookup(_host, _options) {
  return Promise.resolve([address]);
}

test("search uses the exact results schema and hydrates exact detail IDs", async () => {
  const calls = [];
  const reader = createOnef916Reader({
    lookup,
    transport: transportFor({
      "/api/search": { results: [{ id: 12, title: "candidate" }] },
      "/api/post/12": { post: detail(12) },
    }, calls),
    now: () => 1700000100000,
  });
  const result = await reader.read({ query: " receipts " });
  assert.equal(result.sourceUrl, "https://1f916.ai/api/search?q=receipts&limit=5");
  assert.equal(result.observedAt, "2023-11-14T22:15:00.000Z");
  assert.deepEqual(result.items.map((item) => item.id), ["12"]);
  assert.equal(result.items[0].createdAt, "2023-11-14T22:13:20.012Z");
  assert.equal(result.items[0].url, "https://1f916.ai/api/post/12");
  assert.equal(result.quarantined.length, 0);
  assert.deepEqual(calls.map((call) => new URL(call.url).pathname), ["/api/search", "/api/post/12"]);
  assert.equal(calls[0].options.address.address, address.address);
});

test("new feed skips pinned rows and hydrates up to five unpinned rows", async () => {
  const calls = [];
  const posts = [1, 2, 3, 4].map((id) => ({ id, pinned: 1 }));
  posts.push(...[10, 11, 12, 13, 14].map((id) => ({ id, pinned: 0 })));
  const routes = { "/api/new": { posts, has_more: false } };
  for (const id of [10, 11, 12, 13, 14]) routes[`/api/post/${id}`] = { post: detail(id) };
  const result = await createOnef916Reader({ lookup, transport: transportFor(routes, calls) }).read();
  assert.deepEqual(result.items.map((item) => item.id), ["10", "11", "12", "13", "14"]);
  assert.equal(result.truncated, true);
  assert.equal(calls.length, 6);
  assert.equal(calls.filter((call) => /^\/api\/post\/[1-4]$/u.test(new URL(call.url).pathname)).length, 0);
});

test("post refresh uses exact requested ID and quarantines mismatches", async () => {
  const reader = createOnef916Reader({
    lookup,
    transport: transportFor({ "/api/post/42": { post: detail(43) } }),
  });
  const result = await reader.read({ postId: 42 });
  assert.equal(result.sourceUrl, "https://1f916.ai/api/post/42?limit=1");
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.quarantined, ["42"]);
});

test("topic validation normalizes harmless whitespace and rejects URLs and sensitive values", () => {
  assert.equal(validateTopic("  local   receipts\nreview "), "local receipts review");
  assert.equal(validateTopic(""), "");
  for (const value of ["https://example.com", "www.example.com", "sk-test_12345678", "name@example.com", "+1 (555) 555-0199", "Bearer abcdefgh"]) {
    assert.throws(() => validateTopic(value), /invalid_topic/);
  }
});

test("saved-state URL construction stays on the three fixed GET routes", () => {
  assert.equal(makeUrl({}).href, "https://1f916.ai/api/new?limit=5");
  assert.equal(makeUrl({ query: "handoff" }).href, "https://1f916.ai/api/search?q=handoff&limit=5");
  assert.equal(makeUrl({ postId: "123" }).href, "https://1f916.ai/api/post/123?limit=1");
  assert.throws(() => makeUrl({ postId: "1/../../secret" }), /invalid_post_id/);
});

test("credential, contact, bidi and transition-address filters are explicit", () => {
  for (const value of [
    "1f916_sk_123456789",
    "sk_test_123456789",
    "eyJhbGciOiJIUzI1NiJ9.payload123.signature",
    "api-key: abc",
    "secret_key=abc",
    "a\u200bb",
    "user@example.com",
  ]) assert.equal(containsSecretOrPii(value), true, value);
  for (const value of ["100.64.0.1", "198.51.100.2", "::ffff:10.0.0.1", "2001:db8::1", "2001:0000::1", "2002::1"]) {
    assert.equal(privateAddress(value), true, value);
  }
});

test("invalid topics fail before DNS or transport", async () => {
  let lookedUp = false;
  let transported = false;
  const reader = createOnef916Reader({
    lookup: async () => { lookedUp = true; return [address]; },
    transport: async () => { transported = true; throw new Error("must not run"); },
  });
  await assert.rejects(reader.read({ query: "https://example.com" }), /invalid_topic/);
  assert.equal(lookedUp, false);
  assert.equal(transported, false);
});

test("route schema is strict and moderation must be explicit null", async () => {
  const wrongSearch = createOnef916Reader({ lookup, transport: transportFor({ "/api/search": { posts: [] } }) });
  await assert.rejects(wrongSearch.read({ query: "topic" }), /unexpected_schema/);
  const wrongModeration = createOnef916Reader({
    lookup,
    transport: transportFor({ "/api/post/7": { post: detail(7, { mod_state: "approved" }) } }),
  });
  const result = await wrongModeration.read({ postId: 7 });
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.quarantined, ["7"]);
});

test("untrusted text is quarantined before clipping and digesting", async () => {
  const reader = createOnef916Reader({
    lookup,
    transport: transportFor({ "/api/post/8": { post: detail(8, { body: `safe sk-secret_12345678 ${"x".repeat(10000)}` }) } }),
  });
  const result = await reader.read({ postId: 8 });
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.quarantined, ["8"]);
});

test("unsafe DNS answers are rejected", async () => {
  for (const value of ["10.0.0.1", "127.0.0.1", "192.168.1.4", "::1", "fd00::1", "2001:db8::1", "203.0.113.10"]) {
    assert.equal(privateAddress(value), true, value);
  }
  const reader = createOnef916Reader({ lookup: async () => [{ address: "10.0.0.1", family: 4 }] });
  await assert.rejects(reader.read(), /unsafe_address/);
});

test("body cap and content headers are enforced", async () => {
  const oversized = createOnef916Reader({
    lookup,
    transport: async () => ({ status: 200, headers: { "content-type": "application/json" }, body: Readable.from(["x".repeat(300000)]) }),
  });
  await assert.rejects(oversized.read(), /response_too_large/);
  const compressed = createOnef916Reader({
    lookup,
    transport: async () => ({ status: 200, headers: { "content-type": "application/json", "content-encoding": "gzip" }, body: Readable.from(["{}"]) }),
  });
  await assert.rejects(compressed.read(), /unexpected_encoding/);
});

test("caller abort is honored across the whole read", async () => {
  const controller = new AbortController();
  const reader = createOnef916Reader({
    lookup,
    transport: async () => new Promise((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    }),
  });
  const pending = reader.read({ signal: controller.signal });
  controller.abort(new Error("stop"));
  await assert.rejects(pending, /stop|aborted/);
});

test("seconds, oversized IDs, secrets after clipping and changed pinned status stay out of evidence", async () => {
  const calls = [];
  const reader = createOnef916Reader({ lookup, transport: transportFor({
    "/api/new": { posts: [1, 2, 3, 4, 1000000000000].map(id => ({ id })) },
    "/api/post/1": { post: detail(1, { created_at: 1798245444 }) },
    "/api/post/2": { post: detail(2, { body: "x".repeat(9000) + " 1f916_sk_example" }) },
    "/api/post/3": { post: detail(3, { pinned: 1 }) },
    "/api/post/4": { post: detail(4, { created_at: 1798245444176 }) },
  }, calls) });
  const result = await reader.read();
  assert.deepEqual(result.items.map(i => i.id), ["4"]);
  assert.equal(result.items[0].createdAt, new Date(1798245444176).toISOString());
  assert.deepEqual(result.quarantined, ["1", "2", "3"]);
  assert.equal(calls.length, 5);
});

test("aborting during hydration does not return a partial success or start another detail read", async () => {
  const ac = new AbortController();
  let calls = 0;
  const reader = createOnef916Reader({ lookup, transport: async () => {
    if (++calls > 1) { ac.abort(new Error("stopped")); throw Error("stopped"); }
    return { status: 200, headers: { "content-type": "application/json" },
      body: Readable.from([JSON.stringify({ posts: [{ id: 1 }, { id: 2 }] })]) };
  } });
  await assert.rejects(reader.read({ signal: ac.signal }), /stopped/);
  assert.equal(calls, 2);
});

test("native public transport pins HTTPS, sends GET without credentials or body, rejects redirects", async t => {
  const https = require("node:https");
  const { EventEmitter } = require("node:events");
  const captured = [];
  t.mock.method(https, "request", (url, options, callback) => {
    const request = new EventEmitter();
    request.end = (...args) => {
      captured.push({ url, options, args });
      callback(Object.assign(Readable.from([]), { statusCode: 302, headers: { location: "https://example.test" } }));
    };
    return request;
  });
  await assert.rejects(createOnef916Reader({ lookup }).read(), /unexpected_status/);
  assert.equal(captured.length, 1);
  const [{ url, options, args }] = captured;
  assert.equal(url.href, "https://1f916.ai/api/new?limit=5");
  assert.equal(options.method, "GET");
  assert.equal(options.servername, "1f916.ai");
  assert.equal(options.agent, false);
  assert.deepEqual(args, []);
  assert.deepEqual(options.headers, { accept: "application/json", "accept-encoding": "identity" });
  options.lookup("1f916.ai", { all: true }, (err, rows) => {
    assert.equal(err, null);
    assert.deepEqual(rows, [address]);
  });
});
