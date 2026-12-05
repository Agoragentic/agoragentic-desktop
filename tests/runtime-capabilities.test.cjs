"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildRuntimeCapabilities, capabilityLines, readiness } = require("../src/runtime-capabilities.cjs");

test("capabilities keep readiness separate from feature support", () => {
  const caps = buildRuntimeCapabilities({
    local: [{ id: "starter", label: "Starter" }], localReady: true,
    subscriptions: [{ id: "codex", label: "Codex", status: "sign_in_required" }],
    hosted: [{ id: "openai", label: "OpenAI", hasKey: true }, { id: "anthropic", label: "Anthropic", hasKey: false }],
  });
  const codex = caps.runtimes.find((x) => x.id === "codex");
  assert.equal(codex.readiness, "sign_in_required");
  assert.equal(codex.features.tools, "not_exposed");
  assert.equal(codex.features.streaming, "not_exposed");
  assert.equal(codex.features.cancellationScope, "process");
  const openai = caps.runtimes.find((x) => x.id === "provider:openai");
  assert.equal(openai.readiness, "unknown", "a saved key is not a connectivity probe");
  assert.equal(openai.features.streaming, "supported");
  const anthropic = caps.runtimes.find((x) => x.id === "provider:anthropic");
  assert.equal(anthropic.readiness, "not_configured");
});

test("agent inventory stays non-selectable until a host observation exists", () => {
  const caps = buildRuntimeCapabilities({});
  assert.equal(caps.runtimes.length, 0);
  assert.equal(caps.agentRuntimes.prime.readiness, "unknown");
  assert.equal(caps.agentRuntimes.pi.features.tools, "unknown");
  assert.match(capabilityLines(caps.agentRuntimes.prime), /Inference unknown/);
});

test("host observations expose known agent boundaries without granting authority", () => {
  const caps = buildRuntimeCapabilities({ selectedAgentRuntime: "prime", agentRuntimes: { prime: { status: "ready", modelSelection: true }, "desktop-inference": { status: "ready", provider: "api", streaming: true, modelSelection: true }, remote: { status: "not_configured" } } });
  assert.equal(caps.agentRuntimes.prime.features.tools, "supported");
  assert.equal(caps.agentRuntimes.prime.features.approvals, "supported");
  assert.equal(caps.agentRuntimes.prime.features.cancellationScope, "process");
  assert.equal(caps.agentRuntimes["desktop-inference"].features.cancellationScope, "request");
  assert.equal(caps.agentRuntimes.remote.features.tools, "unknown");
  assert.equal(caps.selectedAgentRuntime, "prime");
  const notInstalled = buildRuntimeCapabilities({ agentRuntimes: { pi: { status: "not_installed" } } }).agentRuntimes.pi;
  assert.equal(notInstalled.readinessLabel, "Not installed");
  assert.equal(notInstalled.features.inference, "unknown");
  assert.equal(notInstalled.features.tools, "unknown");
  assert.equal(notInstalled.features.progress, "unknown");
  assert.equal(notInstalled.features.cancellation, "unknown");
});

test("unknown and malformed readiness values fail closed", () => {
  assert.equal(readiness("surprise"), "unknown");
  assert.equal(readiness("ready", false), "not_configured");
});

test("Direct model is the desktop conversation mode, separate from CLI and API inference", () => {
  const snapshot = buildRuntimeCapabilities({
    selectedAgentRuntime: "desktop",
    agentRuntimes: {
      desktop: { available: true, status: "unknown", modelSelection: true, reason: "Desktop checks the model when it sends a reply." },
      "desktop-inference": { available: true, status: "ready", provider: "claude" },
      prime: { available: true, status: "unknown" },
    },
  });
  assert.equal(snapshot.selectedAgentRuntime, "desktop");
  const direct = snapshot.agentRuntimes.desktop;
  const cli = snapshot.agentRuntimes["desktop-inference"];
  assert.equal(direct.label, "Direct model");
  assert.equal(direct.readinessLabel, "Readiness unknown");
  assert.equal(direct.features.inference, "unknown");
  assert.match(direct.featureSummary, /Streaming available.*Tools not exposed.*Progress not exposed.*Approvals not exposed.*Cancellation: request/);
  assert.equal(cli.label, "Desktop inference");
  assert.equal(cli.features.streaming, "not_exposed");
  assert.match(cli.featureSummary, /Cancellation: process/);
  assert.equal(snapshot.agentRuntimes.prime.features.approvals, "supported");
  assert.equal(snapshot.agentRuntimes.prime.features.inference, "unknown");
  assert.equal(buildRuntimeCapabilities({ selectedAgentRuntime: "constructor" }).selectedAgentRuntime, undefined);
});

test("model picker shows local mode readiness, detailed support and configured hosted status", async () => {
  const createElement = tag => ({
    tag, children: [], attrs: {}, value: "", isConnected: true,
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; this.textContent = ""; },
    setAttribute(key, value) { this.attrs[key] = value; },
    addEventListener() {},
    showModal() {},
  });
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  const text = node => flatten(node).map(child => child.textContent || "").join(" ");
  const oldDocument = global.document, oldOption = global.Option;
  const body = createElement("body");
  global.document = { body, createElement };
  global.Option = function (textContent, value) { Object.assign(this, createElement("option"), { textContent, value }); };
  try {
    const ui = fs.readFileSync(path.join(__dirname, "../ui/model-picker.js")).toString("base64");
    const { openModelPicker } = await import("data:text/javascript;base64," + ui);
    const data = {
      current: { provider: "starter" },
      local: [{ id: "starter", label: "Starter", kind: "starter" }], subscriptions: [],
      hosted: [{ id: "openai", label: "OpenAI", hasKey: true }],
    };
    const capabilities = buildRuntimeCapabilities({
      ...data, selectedAgentRuntime: "desktop",
      agentRuntimes: { desktop: { available: true, status: "unknown", reason: "Desktop checks this route when you send a reply." } },
    });
    await openModelPicker({ async settings(action) {
      assert.equal(action, "chatModels");
      return { ...data, capabilities };
    } });
    assert.match(text(body), /Local conversation mode: Direct model\. Readiness unknown\. Desktop checks this route/);
    assert.match(text(body), /Progress not exposed · Approvals not exposed · Cancellation: request/);
    const select = flatten(body).find(node => node.attrs["aria-label"] === "Runtime");
    assert.ok(select.children.some(option => option.textContent === "OpenAI (API key) · Readiness unknown"));
    select.value = "provider:openai";
    select.onchange();
    assert.match(text(body), /API key configured\. Connectivity is checked when you send a request/);
    assert.equal(flatten(body).find(node => node.textContent === "Save").disabled, false, "configured settings are still selectable");
  } finally {
    global.document = oldDocument;
    global.Option = oldOption;
  }
});
