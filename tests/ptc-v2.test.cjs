"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { BASE_URL, buildProgram, createPtcV2 } = require("../src/ptc-v2.cjs");

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

test("builds the bounded two-step program and empty-query source preview", () => {
  const program = buildProgram("  solar panels  ", 3);
  assert.equal(program.steps[0].tool, "search_external_marketplaces");
  assert.deepEqual(program.steps[0].args, { query: "solar panels", limit: 3 });
  assert.deepEqual(program.steps[1].args.external_supply_candidate_id, { $ref: "search.results.0.candidate_id" });
  assert.equal(buildProgram("").steps[0].tool, "list_external_supply_sources");
});

test("missing token is opt-in and never calls the network", async () => {
  let calls = 0;
  const client = createPtcV2({ env: {}, fetchImpl: async () => { calls++; throw Error("network"); } });
  assert.deepEqual(await client.tools(), { enabled: false, tools: [], reason: "Set AGORAGENTIC_PTC_V2_TOKEN to opt in to the local PTC pilot." });
  assert.equal(calls, 0);
});

test("a missing-reference 422 is a friendly no-match with its receipt", async () => {
  const client = createPtcV2({ env: { AGORAGENTIC_PTC_V2_TOKEN: "C".repeat(40) }, fetchImpl: async () => response({ error: "missing_reference", receipt: { run_id: "ptc2_01234567-89ab-cdef-0123-456789abcdef", status: "failed" } }, 422) });
  assert.deepEqual(await client.search({ request_id: "desktop-ptc-1234", query: "no such candidate" }), {
    enabled: true,
    result: null,
    receipt: { run_id: "ptc2_01234567-89ab-cdef-0123-456789abcdef", status: "failed" },
    message: "No matching candidate was available.",
  });
});

test("main-process client uses only the PTC token and fixed local URL", async () => {
  const calls = [];
  const client = createPtcV2({ env: { AGORAGENTIC_PTC_V2_TOKEN: "A".repeat(40), AGORAGENTIC_API_KEY: "normal-key" }, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return response(url.includes("/tools") ? { tools: [{ name: "search_external_marketplaces" }] } : { result: { ok: true }, receipt: { run_id: "ptc2_01234567-89ab-cdef-0123-456789abcdef" } });
  } });
  assert.deepEqual(await client.tools({ q: "solar panels" }), { enabled: true, tools: [{ name: "search_external_marketplaces" }] });
  const run = await client.search({ request_id: "desktop-ptc-1234", query: "solar panels" });
  assert.equal(run.receipt.run_id, "ptc2_01234567-89ab-cdef-0123-456789abcdef");
  assert.equal(calls[0].url, BASE_URL + "/tools?q=solar%20panels");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.headers.Authorization, "Bearer " + "A".repeat(40));
  assert.equal(calls[0].options.headers["X-Api-Key"], undefined);
  const posted = JSON.parse(calls[1].options.body);
  assert.equal(posted.request_id, "desktop-ptc-1234");
  assert.equal(posted.program.steps[0].tool, "search_external_marketplaces");
});

test("run status validates the path and surfaces companion errors", async () => {
  const client = createPtcV2({ env: { AGORAGENTIC_PTC_V2_TOKEN: "B".repeat(40) }, fetchImpl: async (url) => {
    assert.match(url, /\/runs\/ptc2_01234567-89ab-cdef-0123-456789abcdef$/);
    return response({ receipt: { run_id: "ptc2_01234567-89ab-cdef-0123-456789abcdef", status: "completed" } });
  } });
  assert.equal((await client.runStatus({ run_id: "ptc2_01234567-89ab-cdef-0123-456789abcdef" })).receipt.status, "completed");
  await assert.rejects(client.runStatus({ run_id: "bad id" }), /valid run_id/);
});

test("invalid, reflected and oversized responses never cross IPC", async () => {
  const token = "F".repeat(40);
  for (const body of [{ tools: [{ name: token }] }, { [token]: 1 }, { tools: ["x".repeat(65537)] }]) {
    const client = createPtcV2({
      env: { AGORAGENTIC_PTC_V2_TOKEN: token },
      fetchImpl: async () => new Response(JSON.stringify(body)),
    });
    await assert.rejects(client.tools(), /invalid response/);
  }
});

test("projected receipt retains policy evidence, omits principal and private data", async () => {
  const event = { phase: "call", tool: "search_external_marketplaces", index: 0, decision: "allow" };
  const client = createPtcV2({
    env: { AGORAGENTIC_PTC_V2_TOKEN: "G".repeat(40) },
    fetchImpl: async () => response({ receipt: {
      actor: "private", calls: [{ ...event, args: "private" }], executor: "cloudflare-local",
      custody: "frozen", payments_enabled: false, spent_usdc: 0,
    } }),
  });
  const reply = await client.runStatus({ run_id: "ptc2_01234567-89ab-cdef-0123-456789abcdef" });
  assert.deepEqual(reply.receipt, {
    calls: [event], executor: "cloudflare-local", custody: "frozen", payments_enabled: false, spent_usdc: 0,
  });
});

const original = "ptc2_01234567-89ab-cdef-0123-456789abcdef";
const denied = "ptc2_fedcba98-7654-3210-fedc-ba9876543210";
const input = { query: "mcp", request_id: "desktop-ptc-1234" };

function companion(fetchImpl) {
  return createPtcV2({ env: { AGORAGENTIC_PTC_V2_TOKEN: "D".repeat(40) }, fetchImpl });
}

test("recorded refusals retain only projected evidence through the panel response", async () => {
  const receipt = {
    run_id: denied, status: "denied", reason: "tool_denied", executor: "local-isolate",
    custody: "frozen", payments_enabled: false, spent_usdc: 0,
    calls: [{ phase: "plan", tool: "inspect_external_supply_candidate", decision: "deny" }],
  };
  for (const status of [403, 422]) {
    const client = companion(async () => response({
      error: "tool_denied", message: "private", result: { summary: "private" },
      receipt: { ...receipt, actor: "private", calls: [{ ...receipt.calls[0], args: "private" }] },
    }, status));
    await assert.rejects(client.search(input), e => e.status === status && e.receipt.run_id === denied);
    const reply = await client.searchForPanel(input);
    assert.deepEqual(reply.receipt, receipt);
    assert.equal(reply.result, null);
    assert.match(reply.message, /denied/i);
    assert.doesNotMatch(JSON.stringify(reply), /private/);
  }
});

test("only a validated replay ID can link a duplicate to the original run", async () => {
  const client = companion(async () => response({
    error: "replay_rejected", run_id: original, actor: "private",
    receipt: { run_id: denied }, message: "private",
  }, 409));
  await assert.rejects(client.search(input), e => e.status === 409 && e.run_id === original);
  const reply = await client.searchForPanel(input);
  assert.deepEqual(reply, {
    enabled: true, result: null, receipt: null, run_id: original,
    message: "Duplicate request. Refresh the original receipt to see its outcome.",
  });
  for (const body of [
    { error: "conflict", run_id: original },
    ...[undefined, [original], "ptc2_" + "-".repeat(36), original + "/extra"].map(run_id => ({ error: "replay_rejected", run_id })),
  ]) {
    await assert.rejects(companion(async () => response(body, 409)).searchForPanel(input), /HTTP 409/);
  }
  await assert.rejects(companion(async () => response({ error: "replay_rejected", run_id: original }, 403)).searchForPanel(input), /HTTP 403/);
});

test("malformed IDs, mismatched lookups and reflected credentials cannot redirect refresh", async () => {
  const client = companion(async () => response({ receipt: { run_id: denied } }));
  await assert.rejects(client.runStatus({ run_id: [original] }), /valid run_id/);
  await assert.rejects(client.runStatus({ run_id: original }), /invalid response/);
  const bad = companion(async () => response({ receipt: { run_id: [original], status: "denied" } }, 403));
  assert.deepEqual((await bad.searchForPanel(input)).receipt, { status: "denied" });
  const reflected = companion(async () => response({ receipt: { run_id: original, reason: "D".repeat(40) } }, 403));
  await assert.rejects(reflected.searchForPanel(input), /invalid response/);
});

function fakePanel(t) {
  const old = global.document;
  t.after(() => { if (old === undefined) delete global.document; else global.document = old; });
  const elements = [];
  function createElement(tag) {
    const item = {
      tag, value: "", children: [], events: {},
      replaceChildren(...nodes) { this.children = nodes; },
      append(...nodes) { this.children.push(...nodes); },
      setAttribute(key, value) { this[key] = value; },
      addEventListener(key, handler) { this.events[key] = handler; },
    };
    elements.push(item);
    return item;
  }
  global.document = { createElement };
  return { elements, createElement, byText: text => elements.find(x => x.textContent === text) };
}

test("panel separates denied, duplicate and unrecorded attempts and never resubmits on refresh", async t => {
  const { mountAssistantTools } = await import("../ui/assistant-tools.js");
  const { elements, createElement, byText } = fakePanel(t);
  const calls = [];
  const responses = [
    response({ receipt: { run_id: original }, result: { summary: "First result" } }),
    response({ error: "tool_denied", receipt: { run_id: denied, status: "denied", actor: "private" } }, 403),
    response({ receipt: { run_id: denied, status: "denied" } }),
    response({ error: "replay_rejected", run_id: original }, 409),
    response({ receipt: { run_id: original, status: "completed" } }),
    response({ error: "tool_denied", message: "private" }, 403),
    response({ receipt: { run_id: denied, status: "denied" } }),
  ];
  const client = companion(async (url, options) => {
    calls.push([options.method || "GET", url.slice(BASE_URL.length)]);
    if (!responses.length) throw Error("private");
    return responses.shift();
  });
  await mountAssistantTools(createElement("main"), {
    assistantTools: async () => [],
    ptcV2: (action, body) => {
      if (action === "status") return client.configuration();
      if (action === "search") return client.searchForPanel(body);
      assert.equal(action, "statusRun");
      return client.runStatus(body);
    },
  });
  const refresh = byText("Refresh receipt");
  const summary = elements.find(x => x.role === "status");
  const data = elements.find(x => x.tag === "pre");
  const details = elements.find(x => x.tag === "details");
  const search = byText("Search").events.click;
  await search();
  assert.equal(summary.textContent, "First result");
  await search();
  assert.match(summary.textContent, /denied/i);
  assert.equal(refresh.hidden, false);
  assert.equal(details.hidden, false);
  assert.deepEqual(JSON.parse(data.textContent).receipt, { run_id: denied, status: "denied" });
  assert.ok(!data.textContent.includes(original));
  await refresh.events.click();
  await search();
  assert.match(summary.textContent, /duplicate/i);
  assert.equal(refresh.hidden, false);
  assert.equal(JSON.parse(data.textContent).run_id, original);
  assert.ok(!data.textContent.includes(denied));
  await refresh.events.click();
  assert.match(summary.textContent, /completed/);
  await search();
  assert.match(summary.textContent, /HTTP 403/);
  assert.equal(data.textContent, "");
  assert.equal(details.hidden, true);
  assert.equal(refresh.hidden, true);
  elements.find(x => x["aria-label"] === "Previous run ID").value = denied;
  await byText("Look up receipt").events.click();
  assert.equal(JSON.parse(data.textContent).receipt.run_id, denied);
  assert.equal(refresh.hidden, false);
  await search();
  assert.match(summary.textContent, /unavailable/);
  assert.equal(refresh.hidden, true);
  assert.equal(data.textContent, "");
  assert.deepEqual(calls, [
    ["POST", "/runs"], ["POST", "/runs"], ["GET", "/runs/" + denied],
    ["POST", "/runs"], ["GET", "/runs/" + original], ["POST", "/runs"],
    ["GET", "/runs/" + denied], ["POST", "/runs"],
  ]);
});

test("panel preserves existing tools, stays disabled until configured and refreshes the returned receipt", async t => {
  const { mountAssistantTools } = await import("../ui/assistant-tools.js");
  const { elements, createElement, byText } = fakePanel(t);
  for (const enabled of [false, true]) {
    elements.length = 0;
    const requests = [];
    const run_id = "ptc2_01234567-89ab-cdef-0123-456789abcdef";
    const api = {
      async assistantTools(action) {
        assert.equal(action, "catalog");
        return [{ name: "marketplace.search", description: "Public catalog" }];
      },
      async ptcV2(action, body) {
        requests.push({ action, body });
        if (action === "status") return { enabled };
        if (action === "tools") return { tools: [{ name: "search_external_marketplaces" }] };
        if (action === "search") return { result: { summary: "First match" }, receipt: { run_id } };
        assert.equal(action, "statusRun");
        return { receipt: { status: "completed", run_id, executor: "local-isolate" } };
      },
    };
    await mountAssistantTools(createElement("main"), api);
    assert.ok(byText("Public catalog"));
    const refresh = byText("Refresh receipt");
    const search = byText("Search");
    assert.equal(refresh.hidden, true);
    assert.equal(search.disabled, !enabled);
    if (!enabled) {
      assert.deepEqual(requests, [{ action: "status", body: undefined }]);
      continue;
    }
    const summary = elements.find(x => x.role === "status");
    await byText("Available tools").events.click();
    assert.equal(summary.textContent, "search_external_marketplaces");
    elements.find(x => x.tag === "input").value = "mcp";
    await search.events.click();
    assert.equal(summary.textContent, "First match");
    assert.equal(refresh.hidden, false);
    assert.equal(requests.at(-1).body.query, "mcp");
    assert.match(requests.at(-1).body.request_id, /^[0-9a-f-]{36}$/);
    await refresh.events.click();
    assert.deepEqual(requests.at(-1), { action: "statusRun", body: { run_id } });
    assert.match(summary.textContent, /completed/);
  }
});
