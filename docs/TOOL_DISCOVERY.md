# Tool discovery in Desktop

The local `tools_search` operation searches the descriptors available to a personal agent.
It ranks an exact tool ID first, followed by recognized marketplace lookup phrases, then
terms found together in a tool's name or label. Incidental mentions in a description
rank lower. For example, `receipt` ranks `market_receipt` ahead of `market_buy` even
though a purchase returns a receipt. The same lookup phrases can promote an eligible
direct descriptor. Descriptors disabled by policy or marked unavailable stay excluded.

```json
{
  "query": "proof of purchase",
  "alternatives": ["marketplace receipt", "payment receipt"],
  "limit": 5
}
```

The optional alternatives are equivalent phrases supplied by the caller. Keep the
same app and scope in each phrase. Each query is limited to 200 characters and
only the first two alternatives are considered. A primary name match outranks
even an exact alternative. Desktop keeps each eligible tool's best score, breaks
ties by the existing tool ID order, then paginates. Use the same query and
alternatives with the returned next offset. An empty query lists eligible tools
in the usual order. The built-in expansions cover a short list of English receipt
and provider lookups. They perform no model calls or external requests.

Search does not invoke a tool, classify it as trusted, or approve an action.
The separate `tools_call` operation still requires the exact tool ID and delegates
to its owner. A receipt lookup requires a receipt ID. It cannot report total spending.

## Reproduce the checks

```sh
node --test tests/tool-discovery.test.cjs
node scripts/evaluate-tool-discovery.cjs
node scripts/evaluate-tool-discovery.cjs /path/to/held-out.json
```

The evaluator uses the three real marketplace descriptors with a stubbed market.
It reports first-place matches, top-three coverage and correct empty results separately.
The built-in examples are regression checks. For a fairer comparison, fix a separate
set before tuning and run the same evaluator and input on both versions. Keep
the script unchanged when copying it into an older checkout. The command exits
with code 1 on any wrong first result or unexpected match. A sample input follows.

```json
[
  {"query": "get my transaction receipt", "expected": "market_receipt"},
  {"query": "supplier charges", "alternatives": ["provider prices"], "expected": "market_find"},
  {"query": "send a calendar invite", "expected": null}
]
```

## Project investigation

For a local agent with Project context enabled, call the existing `project_context` tool with a project and a question. Ordinary requests use the existing routed search. Evidence requests can supply these additional fields.

```json
{
  "project": "Demo",
  "query": "agent.md",
  "investigate": true,
  "follow": ["assigned_to", "evidenced_by"],
  "requirements": ["USD 8"],
  "max_hops": 2
}
```

The host compiles into an isolated temporary folder under Desktop data, discards it after the read and returns cited source hashes and relationship steps. Add up to two alternate wordings. Use at most three hops and four required phrases. The graph follows relative imports and local Markdown links. Link labels such as “assigned to” and “evidenced by” identify the relationship. Only allowed, linked targets can complete a requested chain. Missing phrases trigger a targeted search for ordinary queries. A missing link leaves a strict chain incomplete.

Verified quotes match literal text at the reported offsets. Read the surrounding source to interpret them. The report does not verify a model's free-form conclusion or grant authority. A fresh Desktop compilation does not produce the separate ECF verified-generation receipt.

Local commit history is off by default. Enable both Project context and Project history for a personal agent, then include `"history": true` in its own conversation. This reads only previously indexed titles and evidence IDs from the selected local repository, checks reachability from HEAD and keeps results separate from file evidence. History cannot establish a merge, release or deployment. Rooms, hosted turns and preview calls cannot request it.

The Desktop package still uses ECF Core 1.5.2. The standalone investigation module is carried in `src/ecf-investigation.cjs` until a release includes it. The new local ranking helper is under `src/official-memory/src/retrieval/`. Both use existing local APIs and add no model or network dependency.

Run the ordinary project, chat, catalog and discovery tests. For native end-to-end coverage build the locked Prime runner, set `AGORAGENTIC_PRIME_TEST_BINARY` to its absolute executable path and run `node --test tests/prime-agent.integration.test.cjs`. The scripted loopback model uses the real Rust process and tool callbacks without invoking commerce.
