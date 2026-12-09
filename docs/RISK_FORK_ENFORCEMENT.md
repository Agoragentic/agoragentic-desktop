# Local Risk Fork enforcement in Desktop

Desktop enforces Risk Fork locally, before supported agent effects. It is not the
Risk Fork fork runtime and it grants no network, spending, payment, deployment or
publication authority.

## What is enforced

Every gated boundary calls `src/risk-fork-enforcement.cjs` with the exact route,
tool name, arguments and execution identity. The gate classifies the action with
the vendored deterministic Risk Fork classifier (`src/risk-fork/risk-classifier.mjs`),
verifies the classifier's signed decision, binds it to the action, and refuses
the effect on any mismatch.

| Route | Wired at | Effect |
| --- | --- | --- |
| `agent.tool` | `src/prime-turn.cjs` tool executor | Prime/Pi agent tool calls for the built-in catalog. Custom agent tools (browser, connector, market, wallet) execute through their owning module gates below, so they are not double-classified with an unclassified wire name. |
| `assistant.tool` | `src/assistant-tools.cjs` `execute` | Assistant tool calls, including `project.shell`, web, goals, harness validation |
| `mcp.tool_call` | `src/mcp-connectors.cjs` `execute` and the builtin approval path | MCP connector tool dispatch, before a client session opens |
| `mcp.tool_call` (builtin market) | `src/agent-commerce.cjs` `runApproved` | Approved marketplace purchase, before any spend; bound to the approval, agent and conversation |
| `mcp.tool_call` (market direct) | `src/agent-commerce.cjs` `purchase` | Agent-initiated purchase that did not come through `runApproved`; classified with the same bound authorisation before the market read |
| `mcp.tool_call` (builtin x402) | `src/x402-pay.cjs` `runApproved` | Approved paid request/charge step, before any wallet or network effect |
| `browser.action` | `src/agent-browser.cjs` `authorizeBrowser` (guarded allow path and `runApproved`) | Agent browser click, fill, submit and sign-in steps |
| `browser.read` | `src/agent-browser.cjs` `open` | Agent-initiated direct `browser_open` navigation, classified before the page load; link clicks, GET-form submissions and `target=_blank` navigation are not covered by this route; owner UI opens carry no agent identity and are not gated |

Unknown routes and unknown tools are denied. A route that is not listed above is
not enforced by this gate; adding a new agent effect requires adding a route and
a call site in the same change.

## Decision rules

- `LOW` and `ELEVATED` actions are allowed and recorded.
- `HIGH` actions require a bound authorization that the host verifies against the
  stored operation: a one-shot owner approval card (`ownerApprovedAt`), the
  connector's owner-configured Allow policy, or an owner-word trust-check
  decision. A merely queued (waiting) card never authorizes. The verifier checks
  the agent, conversation, tool and the exact canonical argument hash; the same
  authorization cannot be reused for different arguments. An unverifiable
  authorization is denied.
- `IRREVERSIBLE` or blocked actions are denied.
- A decision older than five minutes, a decision for different arguments/tool/
  identity, a replayed decision hash, a malformed argument payload or a missing
  execution identity is denied. Failures are closed, never converted to allow.
- The classifier's MCP server-attestation signal is applied to `mcp.tool_call`.
  For local routes (no MCP server exists) only that signal is excluded; every
  capability, owner-policy, prompt-injection and SkillSpector signal still applies.

## Policy and receipts

`state.riskFork.policy` holds `mode` (`enforce` or `observe`) and a monotonically
increasing `revision`. Thresholds are fixed: irreversible actions are denied and
HIGH actions require a bound authorization. `setPolicy` accepts only `mode`, so a
renderer cannot weaken the thresholds. Default is `enforce`. `observe` records
what would otherwise be denied for LOW/ELEVATED and HIGH-with-authorization
actions; hard denials (irreversible, malformed, stale, replay, missing identity,
unverifiable authorization) still deny because they are fail-closed, and the UI
shows observe as not enforcing.

Receipts are stored in `state.riskFork.receipts` (bounded to 200) and contain the
route, tool, outcome, decision hash, argument hash, identity references, policy
revision, execution identity (app version, platform, profile hash) and mode. They
never contain arguments, credentials or prompts. They survive restart.

## Surfaces

- IPC: `window.workspace.riskFork("status" | "setPolicy", payload)`.
- Settings → Risk Fork shows enforcing/observe mode, policy revision, covered
  routes, receipt count and the latest redacted receipts, and can switch modes.

## Coverage gaps (not claimed)

This gate covers the effect boundaries listed above. It does not yet gate: the
wallet `wallet_paid_fetch` direct custom-tool path (existing budget and signing
controls only), browser navigation outside `browser_open`
(link clicks, GET-form submissions, `target=_blank`, owner UI opens, back/forward), messaging adapter sends,
Telegram sends, remote/tailnet delegated steps, updater/OpenSet subprocess
execution, recovery paths, and renderer `desk:*` actions that are not routed
through the gated modules. Unknown custom tool wire names are not
deny-by-default at the Prime layer; they are expected to execute through their
owning module.

`IRREVERSIBLE` is currently unreachable from the five routes: the route
capability table never sets an irreversible capability, and MCP
`destructiveHint`/tool metadata is not passed to the classifier. A destructive
connector tool is therefore HIGH, not IRREVERSIBLE. Adding per-tool capability
inference is separate work.

## Qualification

Provider-free tests: `tests/risk-fork-enforcement.test.cjs` (real classifier,
allow/deny/unknown, malformed, stale, replay, approval binding, observe mode,
receipts, restart, concurrency, and four critical-guard mutation kills) and
`tests/risk-fork-enforcement-wiring.test.cjs` (deny prevents the real tool/MCP
effect; allow dispatches once). Installed and packaged acceptance is separate and
requires an approved exact binary/profile.
