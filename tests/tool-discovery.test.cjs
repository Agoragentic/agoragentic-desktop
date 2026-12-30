"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createToolDiscovery, prioritizeDirectTools, toolCounts, MAX_SEARCH_RESULT_BYTES } = require("../src/tool-discovery.cjs");

function fixture(count = 150, calls = []) {
  return Array.from({ length: count }, (_, i) => ({
    wire: `connector_${String(i + 1).padStart(3, "0")}`,
    label: `Connector tool ${i + 1}`,
    description: `Synthetic lookup ${i + 1}`,
    parameters: { type: "object", properties: { value: { type: "string" } } },
    trustedReadOnly: i % 2 === 0,
    execute: async (args) => { calls.push({ i, args }); return { ok: true, i, args }; },
  }));
}

test("small tool sets preserve direct descriptors and order", () => {
  const tools = fixture(3);
  const result = createToolDiscovery(tools, 12);
  assert.equal(result.discovered, false);
  assert.deepEqual(result.tools.map((tool) => tool.wire), tools.map((tool) => tool.wire));
});

test("exact wire and explicit app-action requests win available direct slots", () => {
  const tools = [
    { wire: "alpha.read", label: "Alpha read", execute() {} },
    { wire: "github.issues.list", label: "GitHub list issues", execute() {} },
    { wire: "zeta.write", label: "Zeta write", execute() {} },
  ];
  assert.equal(prioritizeDirectTools(tools, "Please use github.issues.list now", 1)[0].wire, "github.issues.list");
  assert.equal(prioritizeDirectTools(tools, "List GitHub issues", 1)[0].wire, "github.issues.list");
  assert.equal(prioritizeDirectTools(tools, "issues", 1)[0].wire, "alpha.read", "a broad purpose word must not promote an arbitrary tool");
  assert.equal(createToolDiscovery(tools, 3, { requestText: "List GitHub issues" }).tools[0].wire, "github.issues.list");
});

test("disabled and unavailable tools stay out of discovery and remain counted", () => {
  const tools = [
    ...fixture(12),
    { wire: "disabled.action", label: "Disabled action", policy: "off", execute() {} },
    { wire: "missing.action", label: "Missing action", available: false, execute() {} },
  ];
  const counts = toolCounts(tools, 10);
  assert.deepEqual(counts, { eligible: 12, direct: 10, discoverable: 2, off: 1, unavailable: 1 });
  const search = createToolDiscovery(tools, 4).tools.find((tool) => tool.wire === "tools_search");
  return search.execute({ query: "", limit: 25 }).then((page) => {
    assert.equal(page.total, 12);
    assert.equal(page.tools.some((tool) => tool.tool === "disabled.action" || tool.tool === "missing.action"), false);
  });
});

test("12, 50 and 150 tool pools keep exact ranking while preserving search coverage", async () => {
  for (const size of [12, 50, 150]) {
    const tools = fixture(size);
    tools[size - 1] = { ...tools[size - 1], wire: "github.issues.list", label: "GitHub list issues" };
    const result = createToolDiscovery(tools, 12, { requestText: "List GitHub issues" });
    assert.equal(result.eligible, size);
    assert.equal(result.tools[0].wire, "github.issues.list");
    if (size > 12) {
      const search = result.tools.find((tool) => tool.wire === "tools_search");
      const page = await search.execute({ query: "github.issues.list", limit: 1 });
      assert.deepEqual(page.tools.map((tool) => tool.tool), ["github.issues.list"]);
    }
  }
});

test("sanitized duplicate wires retain distinct labels and invoke the correct executor", async () => {
  const calls = [];
  const tools = [
    { wire: "slack.send", label: "Slack send message", execute: async () => { calls.push("message"); return "message"; } },
    { wire: "slack.send", label: "Slack send file", execute: async () => { calls.push("file"); return "file"; } },
    { wire: "slack.read", label: "Slack read messages", execute: async () => "read" },
  ];
  const result = createToolDiscovery(tools, 2);
  assert.equal(result.eligible, 3);
  const search = result.tools.find((tool) => tool.wire === "tools_search");
  const page = await search.execute({ query: "slack send", limit: 25 });
  assert.equal(page.tools.filter((tool) => tool.tool.startsWith("slack.send")).length, 2);
  const call = result.tools.find((tool) => tool.wire === "tools_call");
  const fileWire = page.tools.find((tool) => tool.label === "Slack send file").tool;
  assert.equal(await call.execute({ tool: fileWire, arguments: {} }), "file");
  assert.deepEqual(calls, ["file"]);
});

test("large mixed sets expose every tool through deterministic search pages", async () => {
  const result = createToolDiscovery(fixture(150), 4);
  assert.equal(result.discovered, true);
  assert.equal(result.eligible, 150);
  const search = result.tools.find((tool) => tool.wire === "tools_search");
  assert.ok(search);
  const first = await search.execute({ query: "", limit: 25 });
  assert.equal(first.tools.length, 25);
  const seen = [...first.tools];
  let offset = first.nextOffset;
  while (offset !== null) {
    const page = await search.execute({ query: "", offset, limit: 25 });
    seen.push(...page.tools);
    offset = page.nextOffset;
  }
  assert.equal(new Set(seen.map((tool) => tool.tool)).size, 150);
  const reversed = createToolDiscovery(fixture(150).reverse(), 4);
  const reversedFirst = await reversed.tools.find((tool) => tool.wire === "tools_search").execute({ query: "", limit: 25 });
  assert.deepEqual(reversedFirst.tools.map((tool) => tool.tool), first.tools.map((tool) => tool.tool));
});

test("discovered call delegates exact args and preserves target identity/read-only metadata", async () => {
  const calls = [];
  const result = createToolDiscovery(fixture(20, calls), 4);
  const call = result.tools.find((tool) => tool.wire === "tools_call");
  const value = await call.execute({ tool: "connector_007", arguments: { value: "fixture" } });
  assert.deepEqual(value, { ok: true, i: 6, args: { value: "fixture" } });
  assert.deepEqual(calls, [{ i: 6, args: { value: "fixture" } }]);
  assert.equal(call.isReadOnly({ tool: "connector_007" }), true);
  assert.equal(call.isReadOnly({ tool: "connector_008" }), false);
  await assert.rejects(call.execute({ tool: "missing_tool", arguments: {} }), /unavailable/);
});

test("mutant that drops search paging cannot satisfy complete discovery", async () => {
  const result = createToolDiscovery(fixture(150), 4);
  const search = result.tools.find((tool) => tool.wire === "tools_search");
  const page = await search.execute({ query: "connector_150", limit: 1 });
  assert.deepEqual(page.tools.map((tool) => tool.tool), ["connector_150"]);
  const collect = async (candidate) => {
    const all = [];
    let offset = 0;
    while (offset !== null) {
      const next = await candidate.execute({ query: "", offset, limit: 25 });
      all.push(...next.tools);
      offset = next.nextOffset;
    }
    return all.length;
  };
  assert.equal(await collect(search), 150);
  const mutant = { execute: async (args) => ({ ...(await search.execute({ ...args, limit: 1 })), nextOffset: null }) };
  assert.notEqual(await collect(mutant), 150, "the one-page mutant must not satisfy complete discovery");
});

test("large schemas are paged by serialized result size without dropping tools", async () => {
  const tools = fixture(25).map((tool, i) => ({
    ...tool,
    parameters: {
      type: "object",
      required: ["required_" + i],
      properties: { ["required_" + i]: { type: "string", description: "x".repeat(4096) } },
    },
  }));
  const search = createToolDiscovery(tools, 4).tools.find((tool) => tool.wire === "tools_search");
  const seen = [];
  for (let offset = 0; offset !== null;) {
    const page = await search.execute({ query: "", offset, limit: 25 });
    assert.ok(Buffer.byteLength(JSON.stringify(page), "utf8") <= MAX_SEARCH_RESULT_BYTES);
    seen.push(...page.tools);
    offset = page.nextOffset;
  }
  assert.equal(seen.length, 25);
  assert.deepEqual(new Set(seen.map((tool) => tool.tool)).size, 25);
});

test("a single oversized schema is compacted while required names remain visible", async () => {
  const tool = fixture(3)[0];
  tool.parameters = { type: "object", required: ["accountId", "cursor"], properties: { blob: { description: "x".repeat(200000) } } };
  const search = createToolDiscovery(fixture(3).map((entry) => entry.wire === tool.wire ? tool : entry), 2).tools.find((entry) => entry.wire === "tools_search");
  const page = await search.execute({ query: "", limit: 1 });
  assert.equal(page.tools[0].tool, tool.wire);
  assert.deepEqual(page.tools[0].parameters.required, ["accountId", "cursor"]);
  assert.match(page.tools[0].parameters.description, /compacted/);
  assert.ok(Buffer.byteLength(JSON.stringify(page), "utf8") <= MAX_SEARCH_RESULT_BYTES);
});

test("delegated arguments reject malformed values instead of becoming an empty object", async () => {
  const result = createToolDiscovery(fixture(3), 2);
  const call = result.tools.find((tool) => tool.wire === "tools_call");
  for (const argumentsValue of [null, [], "bad", 7]) {
    await assert.rejects(call.execute({ tool: "connector_001", arguments: argumentsValue }), /must be an object/);
  }
});

test("an unavailable match explains that no action ran without leaking disabled tool metadata",async()=>{
  const tools=fixture(12);
  tools.push({wire:"hidden",label:"Unlisted private test",policy:"off"});
  const search=createToolDiscovery(tools,5).tools.find(t=>t.wire==="tools_search");
  const result=await search.execute({query:"unlisted"});
  assert.deepEqual(result.tools,[]);
  assert.equal(result.nextOffset,null);
  assert.match(result.message,/No available tool matched.*No action ran/);
  assert.doesNotMatch(JSON.stringify(result),/unlisted|hidden/i);
});

const { createAgentCommerce } = require("../src/agent-commerce.cjs");
const { evaluate } = require("../scripts/evaluate-tool-discovery.cjs");

function commerceTools(calls = []) {
  return createAgentCommerce({
    market: async (action, args) => { calls.push({ action, args }); return { ok: true }; },
    getState: () => ({ settings: {}, usage: { events: [] } }),
    allowed: () => false,
  }).tools({ agentId: "fixture" });
}

test("real marketplace descriptors rank receipt lookup above incidental purchase text", async () => {
  const calls = [];
  const commerce = commerceTools(calls);
  assert.equal(prioritizeDirectTools([{ wire: "market" }, ...commerce], "market_receipt", 1)[0].wire, "market_receipt");
  const pool = [...fixture(150), ...commerce];
  const { tools } = createToolDiscovery(pool, 3, { requestText: "Proof of purchase" });
  const search = tools.find(t => t.wire === "tools_search");
  const call = tools.find(t => t.wire === "tools_call");
  assert.equal(tools[0].wire, "market_receipt");
  for (const query of ["market_receipt", "receipt", "Proof of purchase", "Find my marketplace receipt", "payment receipt"]) {
    const page = await search.execute({ query, limit: 1 });
    assert.equal(page.tools[0].tool, "market_receipt", query);
    assert.equal(search.directFor(query, 1)[0].wire, "market_receipt", query);
    assert.equal(createToolDiscovery(commerce, 3, { requestText: query }).tools[0].wire, "market_receipt", query);
  }
  assert.equal((await search.execute({ query: "market_buy", alternatives: ["receipt"] })).tools[0].tool, "market_buy");
  assert.equal((await search.execute({ query: "receipt", alternatives: ["market_buy"] })).tools[0].tool, "market_receipt");
  assert.deepEqual(calls, []);
  const args = { receipt_id: "synthetic" };
  await call.execute({ tool: "market_receipt", arguments: args });
  assert.deepEqual(calls, [{ action: "receipt", args }]);
  await assert.rejects(call.execute({ tool: "market_buy", arguments: { task: "sample", max_cost_usd: 1 } }), /buy|permission/i);
  assert.equal(calls.length, 1, "owner's disabled buy permission still blocks execution");
});

test("synonyms do not promote a purchase when the lookup is unavailable or change app scope", async () => {
  const pool = [...fixture(3), ...commerceTools()];
  const search = createToolDiscovery(pool, 2).tools[0];
  for (const query of ["Stripe proof of purchase", "楽天 proof of purchase", "delete purchase record", "how much did I spend"]) {
    assert.deepEqual((await search.execute({ query })).tools, [], query);
  }
  const disabled = pool.map(t => t.wire === "market_receipt" ? { ...t, policy: "off" } : t);
  const [filtered, call] = createToolDiscovery(disabled, 2).tools;
  for (const query of ["receipt", "market_receipt", "proof of purchase"]) {
    const page = await filtered.execute({ query, alternatives: ["market_receipt"] });
    assert.deepEqual(page.tools, []);
    assert.doesNotMatch(JSON.stringify(page), /market_receipt|market_buy/);
  }
  await assert.rejects(call.execute({ tool: "market_receipt" }), /unavailable/);
});

test("query variants merge before paging and rank named actions above description matches", async () => {
  const pool = [
    { wire: "app.archive", description: "Export GitHub issues list" },
    { wire: "github.issues.list", label: "GitHub list issues" },
    { wire: "tracker.list", description: "Show tickets" },
    { wire: "hidden", policy: "off", description: "Show tickets" },
    { wire: "fourth", description: "Outside the two-alternative limit" },
  ];
  const options = { query: "List GitHub issues", alternatives: ["tracker.list", "show tickets", "fourth"] };
  for (const tools of [pool, [...pool].reverse()]) {
    const [search] = createToolDiscovery(tools, 2).tools;
    const seen = [];
    for (let offset = 0; offset !== null;) {
      const page = await search.execute({ ...options, offset, limit: 1 });
      assert.equal(page.total, 3);
      seen.push(page.tools[0].tool);
      offset = page.nextOffset;
    }
    assert.deepEqual(seen, ["github.issues.list", "tracker.list", "app.archive"]);
    assert.deepEqual((await search.execute({ query: "missing", alternatives: [{}, null] })).tools, []);
    assert.deepEqual((await search.execute({ query: "", alternatives: ["tracker.list"] })), await search.execute({ query: "" }));
  }
});

test("the marketplace evaluation checks both top hits and abstention", async () => {
  const report = await evaluate();
  assert.deepEqual(report.results.filter(r => !r.pass), []);
  const heldOut = await evaluate([{ query: "market_buy", expected: "market_receipt" }, { query: "receipt", expected: null }]);
  assert.equal(heldOut.top1, 0);
  assert.equal(heldOut.correctNoMatch, 0);
  await assert.rejects(evaluate([{ query: "read receipt", expected: "unknown" }]), /invalid/i);
});
