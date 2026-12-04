"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

function node() {
  return {
    attrs: {}, children: [], dataset: {},
    setAttribute(name, value) { this.attrs[name] = value; },
    append(...children) { this.children.push(...children); },
    querySelectorAll(tag) { return this.children.filter(child => child.tag === tag); },
  };
}

test("approval UI separates POST request, charge, and unknown-outcome reconciliation", async () => {
  const previous = global.document;
  global.document = { createElement(tag) { return { ...node(), tag }; } };
  try {
    const { appendMcpApprovals } = await import("../ui/mcp-connectors.js");
    const buttons = (card) => card.children.find(child => child.className === "agent-card-actions").children;
    const text = (element) => [element.textContent, ...element.children.map(text)].filter(Boolean).join(" ");
    const base = { serverId: "builtin:x402", serverName: "Wallet", conversationId: "c1", created: new Date().toISOString(),
      args: { url: "https://fixture.invalid/post", method: "POST", body: "Synthetic body" } };
    const request = { ...base, id: "first", tool: "request", status: "waiting" };
    const charge = { ...base, id: "charge", tool: "pay", status: "waiting",
      args: { ...base.args, amountUsd: 0.000001, address: "from fixture", payTo: "to fixture" } };
    const unknown = { ...request, id: "unknown", status: "unknown", error: "Response lost." };
    const running = { ...request, id: "running", status: "running" };
    const external = { ...request, serverId: "builtin:market", serverName: "Marketplace", tool: "buy", id: "external",
      status: "awaiting-external-approval", error: "Approve in the marketplace account." };
    const calls = [];
    const container = node();
    await appendMcpApprovals(container, { mcpConnectors: async (action, payload) => {
      calls.push([action, payload]);
      return { pending: [request, charge], receipts: [running, unknown, external] };
    } }, "c1");
    const [runningCard, unknownCard, externalCard, requestCard, chargeCard] = container.children;
    assert.match(text(runningCard), /is running/);
    assert.doesNotMatch(text(runningCard), /Approve|Send POST|Verified/);
    assert.match(text(unknownCard), /Response lost.*Check the destination/);
    assert.deepEqual(buttons(unknownCard).map(b => b.textContent), ["Verified completed", "Verified did not run"]);
    assert.match(text(externalCard), /waiting for approval at the destination.*Approve in the marketplace account/s);
    assert.deepEqual(buttons(externalCard).map(b => b.textContent), ["Verified completed", "Verified did not run"]);
    assert.match(text(requestCard), /Any charge requires a separate approval.*Synthetic body/s);
    assert.deepEqual(buttons(requestCard).map(b => b.textContent), ["Send POST once", "Decline"]);
    assert.match(text(chargeCard), /\$0\.000001.*resends this POST/);
    assert.deepEqual(buttons(chargeCard).map(b => b.textContent), ["Approve charge and resend", "Decline"]);
    await buttons(unknownCard)[1].onclick();
    assert.deepEqual(calls[1], ["reconcile", { pendingId: "unknown", conversationId: "c1", outcome: "not_performed" }]);
  } finally { global.document = previous; }
});
