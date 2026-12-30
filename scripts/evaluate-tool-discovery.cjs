"use strict";
const fs = require("node:fs");
const { createAgentCommerce } = require("../src/agent-commerce.cjs");
const { createToolDiscovery } = require("../src/tool-discovery.cjs");

// The default set is a reproducible regression fixture. Pass a separate
// JSON file to evaluate unseen phrases without changing the ranker.
const cases = [
  ["market_receipt", "market_receipt"],
  ["receipt", "market_receipt"],
  ["marketplace receipt", "market_receipt"],
  ["proof of purchase", "market_receipt"],
  ["Please get the payment receipt", "market_receipt"],
  ["Look up my purchase record", "market_receipt"],
  ["View settlement details", "market_receipt"],
  ["Show me the receipt for my purchase", "market_receipt"],
  ["market_buy", "market_buy"],
  ["buy", "market_buy"],
  ["marketplace buy", "market_buy"],
  ["market_find", "market_find"],
  ["Find a marketplace provider", "market_find"],
  ["Compare provider prices", "market_find"],
  ["purchase voucher", "market_receipt", ["proof of purchase", "marketplace receipt"]],
  ["vendor rates", "market_find", ["provider pricing", "market_find"]],
  ["archive a newsletter", null],
  ["Stripe proof of purchase", null],
].map(([query, expected, alternatives]) => ({ query, expected, alternatives }));

async function evaluate(rows = cases) {
  const tools = createAgentCommerce({ market: () => { throw Error("Unexpected marketplace call"); } }).tools({});
  const search = createToolDiscovery(tools, 2).tools.find(t => t.wire === "tools_search");
  if (!Array.isArray(rows) || !rows.length) throw Error("Provide a nonempty array of cases.");
  const results = [];
  for (const { query, expected, alternatives } of rows) {
    if (typeof query !== "string" || !query.trim() ||
        !(expected === null || tools.some(t => t.wire === expected)) ||
        (alternatives !== undefined && (!Array.isArray(alternatives) || alternatives.length > 2 ||
          alternatives.some(q => typeof q !== "string" || !q.trim())))) {
      throw Error("Invalid query, expected marketplace wire name, or alternatives.");
    }
    const page = await search.execute({ query, alternatives, limit: 3 });
    const ranked = page.tools.map(t => t.tool);
    const top = ranked[0] ?? null;
    results.push({ query, expected, ranked, pass: top === expected });
  }
  const positives = results.filter(r => r.expected !== null);
  const negatives = results.filter(r => r.expected === null);
  return {
    queries: positives.length,
    top1: positives.filter(r => r.pass).length,
    top3: positives.filter(r => r.ranked.includes(r.expected)).length,
    noMatchCases: negatives.length,
    correctNoMatch: negatives.filter(r => r.pass).length,
    results,
  };
}

if (require.main === module) {
  const rows = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], "utf8")) : cases;
  evaluate(rows).then(report => {
    console.log(JSON.stringify(report, null, 2));
    if (report.results.some(r => !r.pass)) process.exitCode = 1;
  });
}
module.exports = { evaluate };
