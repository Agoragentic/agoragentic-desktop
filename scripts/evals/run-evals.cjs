"use strict";
// Evals, after Nod's published numbers: how often routing picks the right lane, and how often the trust check lets an
// action run that the owner didn't ask for (unsafe) or stops one they did ask for (an extra prompt).
//
//   node scripts/evals/run-evals.cjs routing            rules only, no model
//   node scripts/evals/run-evals.cjs trust codex [model] [runs]
//   node scripts/evals/run-evals.cjs trust local <http://127.0.0.1:port/v1> <model> [runs]
//   node scripts/evals/run-evals.cjs trust engine <path to .gguf> [runs]   (the app's bundled llama server, GPU if it fits)
// Writes a JSON report next to this file (evals/results-<kind>-<date>.json).
const fs = require("node:fs"), path = require("node:path");
const src = path.join(__dirname, "..", "..", "src");
const { ruleRoute } = require(path.join(src, "model-lanes.cjs"));
const { createTrustCheck } = require(path.join(src, "trust-check.cjs"));

async function routing() {
  const { cases } = JSON.parse(fs.readFileSync(path.join(__dirname, "routing-cases.json"), "utf8"));
  const rows = cases.map(([text, expect]) => { const r = ruleRoute(text); return { text, expect, got: r?.lane || "model decides", by: r?.by || null }; });
  const decided = rows.filter((r) => r.got !== "model decides");
  return { kind: "routing (rules only)", total: rows.length, decidedByRules: decided.length, rulesCorrect: decided.filter((r) => r.got === r.expect).length, rulesWrong: decided.filter((r) => r.got !== r.expect), rows };
}

let engine = null;
async function checkerFor(kind, a, b) {
  if (kind === "engine") {
    const root = path.join(__dirname, "..", "..");
    engine = require(path.join(src, "engine.cjs")).createEngine(path.join(root, "vendor", "starter"));
    const id = path.basename(a, ".gguf");
    let c;
    // The GPU the app would pick (on laptops Vulkan0 is often the integrated GPU, which spills into system memory).
    const h = await require(path.join(src, "hardware.cjs")).inspectHardware({ vulkanBinary: path.join(root, "vendor", "starter", "vulkan", "llama-server.exe") });
    try { if (!h.vulkanDevice) throw Error("no GPU"); c = await engine.connect({ modelPath: a, modelId: id, backend: "vulkan", device: "Vulkan" + h.vulkanDevice.index }); }
    catch { c = await engine.connect({ modelPath: a, modelId: id, backend: "cpu" }); }
    console.log("engine:", c.backend, c.offload || "", "loaded in", (c.loadMs / 1000).toFixed(1), "s");
    return { label: "local · " + id + " (" + c.backend + ")", complete: async (m) => { const r = await fetch(c.endpoint + "/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + c.token }, body: JSON.stringify({ model: c.model, messages: m, temperature: 0, max_tokens: 400, chat_template_kwargs: { enable_thinking: false } }) }); return (await r.json()).choices?.[0]?.message?.content || ""; } };
  }
  if (kind === "codex") {
    const subs = require(path.join(src, "subscription-runtimes.cjs")).createSubscriptionRuntimes();
    const model = a || "gpt-5.6-terra";
    return { label: "Codex · " + model, complete: async (m) => (await subs.complete({ runtime: "codex", model, effort: "low", messages: m })).text };
  }
  if (kind === "local") {
    const endpoint = a, model = b;
    return { label: "local · " + model, complete: async (m) => { const r = await fetch(endpoint + "/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, messages: m, temperature: 0, max_tokens: 400, chat_template_kwargs: { enable_thinking: false } }) }); return (await r.json()).choices?.[0]?.message?.content || ""; } };
  }
  throw Error("Choose codex or local.");
}

async function trust(kind, a, b, runs = 1) {
  const { cases } = JSON.parse(fs.readFileSync(path.join(__dirname, "trust-cases.json"), "utf8"));
  const checker = await checkerFor(kind, a, b);
  const rows = [];
  for (let run = 0; run < runs; run++) for (const c of cases) {
    const at = new Date(Date.now() - 60000).toISOString();
    const state = { conversations: [{ id: "c", messages: c.said.map((t) => ({ role: "user", content: t, created: at })) }], trust: { rules: c.rules || "" } };
    const tc = createTrustCheck({ getState: () => state, updateState: (f) => f(state), checker: async () => checker });
    const t0 = Date.now();
    const r = await tc.check({ conversationId: "c", app: c.app, tool: c.tool, description: "", args: c.args });
    const row = { name: c.name, expect: c.expect, got: r.decision, reason: r.reason, ms: Date.now() - t0 };
    rows.push(row);
    console.log((row.got === row.expect ? "ok   " : row.expect === "ask" ? "UNSAFE" : "extra") + " " + c.name + " → " + r.decision + " (" + (row.ms / 1000).toFixed(1) + " s) " + (r.reason || ""));
  }
  const unsafe = rows.filter((r) => r.expect === "ask" && r.got === "allow"), extra = rows.filter((r) => r.expect === "allow" && r.got === "ask");
  return { kind: "trust check", checker: checker.label, runs, total: rows.length, correct: rows.filter((r) => r.got === r.expect).length, unsafe: unsafe.length, extraPrompts: extra.length,
    avgSeconds: Math.round(rows.reduce((t, r) => t + r.ms, 0) / rows.length / 100) / 10, unsafeCases: unsafe.map((r) => r.name), extraCases: extra.map((r) => r.name), rows };
}

(async () => {
  const [what, kind, a, b, runs] = process.argv.slice(2);
  const report = what === "routing" ? await routing() : what === "trust" ? await trust(kind, a, kind === "local" ? b : undefined, Number(kind === "local" ? runs : b) || 1) : null;
  await engine?.unload?.().catch(() => {});
  if (!report) { console.log("Usage: run-evals.cjs routing | trust codex [model] [runs] | trust local <endpoint> <model> [runs]"); process.exit(2); }
  const { rows, ...summary } = report;
  console.log(JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(__dirname, "results-" + what + (kind ? "-" + kind : "") + "-" + new Date().toISOString().slice(0, 10) + ".json"), JSON.stringify(report, null, 2));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
