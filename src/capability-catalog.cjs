"use strict";

const { TOOL_CATALOG } = require("./assistant-tools.cjs");
const { BUILTIN, DEFAULT_TOOLS } = require("./personal-agents.cjs");
const { PROVIDERS } = require("./providers.cjs");
const { RUNTIMES } = require("./subscription-runtimes.cjs");
const { CATALOG: MANAGED } = require("./composio.cjs");
const UPSTREAM = require("./upstream-integrations.json");

const managedLabels = {
  gmail: "Gmail", github: "GitHub", notion: "Notion", googledrive: "Google Drive",
  googlecalendar: "Google Calendar", slack: "Slack", outlook: "Outlook", onedrive: "OneDrive",
  microsoft_teams: "Microsoft Teams", googlemeet: "Google Meet", linear: "Linear", figma: "Figma",
  canva: "Canva", calendly: "Calendly", discordbot: "Discord", facebook: "Facebook",
  granola_mcp: "Granola", higgsfield_mcp: "Higgsfield", fal_ai: "fal.ai",
};
const viewerOnly = new Set(["gmail", "googledrive", "googlecalendar", "googlemeet"]);

// Each assistant/personal-agent entry names the concrete route and its authority.
// Catalog tests are shared by the public tool registry; specialist tests are
// attached where they exercise the owning implementation.
const toolBindings = {
  "prime.goal": ["local-write", "Workspace goal controls", "prime-goals", "prime-goals"],
  "project.shell": ["read", "Explicit project shell access", "project-shell"],
  "knowledge.search": ["read", "Workspace session", "knowledge", "knowledge"],
  "knowledge.latest_brief": ["read", "Workspace session", "knowledge", "knowledge"],
  "workspace.snapshot": ["read", "Workspace session", "assistant-tools"],
  "connections.snapshot": ["read", "Workspace session", "connections", "connections-status"],
  "memory.recall": ["read", "Local memory and project scope", "agent-memory", "agent-memory"],
  "memory.search_chats": ["read", "Workspace session", "owner-memory", "owner-memory"],
  "agent.run_brief": ["inference", "Approved local evidence and child-agent budget", "assistant-tools"],
  "rsi.evaluate": ["read", "Workspace session", "assistant-tools"],
  "harness.validate": ["read", "Registered project", "ecosystem", "ecosystem"],
  "platforms.read": ["read", "Registered platform and approved text-resource grant", "platforms", "platforms"],
  "integrations.search": ["read", "Workspace session", "integration-discovery", "integration-discovery"],
  "marketplace.search": ["read", "Public catalog", "market", "market"],
  "web.search": ["read", "Internet access and configured search provider where required", "web-search", "web-search"],
  "web.open": ["read", "Internet access and permitted HTTPS URL", "web-search", "web-search"],
  "connections.refresh": ["read", "Previously approved eligible connector", "connections", "selected-source-adapters"],
  "plan.premortem": ["inference", "Selected inference runtime", "premortem", "premortem"],
  "browser.use": ["reviewed-write", "Agent tool permission and exact action review", "agent-browser", "agent-browser"],
  "wallet.pay": ["reviewed-spend", "Agent permission, connected wallet, budget and payment approval", "x402-pay", "x402-pay"],
  "market.use": ["reviewed-spend", "Agent permission, Marketplace credentials, budget and user authorization", "agent-commerce", "agent-commerce"],
  "project.history": ["read", "Private agent conversation, project context and opt-in local history", "agent-memory", "project-investigation"],
  "project.context": ["read", "Registered project and allowed source context", "project-context", "project-context"],
};

const source = names => names.map(name => "src/" + name + ".cjs");
const tests = names => names.map(name => "tests/" + name + ".test.cjs");

function checkedBindings(actual, declarations, name) {
  if (actual.length !== Object.keys(declarations).length || actual.some(id => !Object.hasOwn(declarations, id))) {
    throw new Error(name + " metadata must match the owning catalog.");
  }
}

function capabilityCatalog() {
  const entries = [];
  function add(category, id, label, availability, defaultState, action, authentication, owningSources, testFiles, detail, live) {
    entries.push({
      id: category + ":" + id, label, category, availability, defaultState, action, authentication,
      detail, sources: owningSources, tests: testFiles, ...(live ? { live } : {}),
    });
  }

  const registry = new Map(TOOL_CATALOG.map(tool => [tool.name, tool.description]));
  const toolIds = [...new Set([...registry.keys(), ...Object.keys(BUILTIN)])];
  checkedBindings(toolIds, toolBindings, "Assistant tool");
  for (const id of toolIds) {
    const [action, auth, owner, fixture] = toolBindings[id];
    const canConfigure = Object.hasOwn(BUILTIN, id);
    const onAgent = DEFAULT_TOOLS.includes(id);
    const baseSources = [
      ...(registry.has(id) ? ["assistant-tools"] : []),
      ...(canConfigure ? ["personal-agents"] : []),
    ];
    const fixtures = [
      ...(registry.has(id) ? ["assistant-tools"] : []),
      ...(canConfigure ? ["personal-agents"] : []),
      ...(fixture ? [fixture] : []),
    ];
    add("tool", id, id, "built-in", onAgent ? "agent-default" : canConfigure ? "off" : "host-gated",
      action, auth, source([...new Set([...baseSources, owner])]), tests([...new Set(fixtures)]),
      registry.get(id) || BUILTIN[id]);
  }

  const managedIds = Object.keys(MANAGED);
  checkedBindings(managedIds, managedLabels, "Managed account");
  for (const [id, connector] of Object.entries(MANAGED)) {
    const blocked = viewerOnly.has(id);
    const authorize = connector.authorizationOnly === true;
    const reviewedWrite = id === "notion";
    add("connector", "managed-" + id, managedLabels[id] + " · managed", blocked ? "disabled" : authorize ? "authorization-only" : "optional",
      blocked ? "blocked" : "requires-setup", blocked ? "none" : authorize ? "connect-only" : reviewedWrite ? "reviewed-write" : "read",
      blocked ? "Managed Google access held during the pilot" : "Composio project key and provider grant" + (reviewedWrite ? "; insert permission and approval for appends" : ""),
      source(reviewedWrite ? ["composio", "managed-accounts", "selected-source-adapters"] : ["composio", "managed-accounts"]),
      tests(blocked ? ["google-workspace-isolation"] : ["composio", "connections-status", ...(reviewedWrite ? ["selected-source-adapters"] : [])]),
      blocked ? "Legacy managed sign-in and content routes are unavailable during the Google viewer pilot." : authorize ?
        "Account authorization only. Desktop has no general read or generation workflow for this entry." : reviewedWrite ?
        "Selected page reads and separately approved append operations where the grant permits them." :
        connector.summary + ". A successful connection does not grant general tools or writes.");
  }

  const googlePilot = scope => ({ status: "historical-observation", reference: "docs/CONNECTORS.md", scope });
  for (const [id, label, detail, scope] of [
    ["gmail", "Gmail", "Search threads and open a conversation in the temporary Workspace viewer.", "0.19.14 Windows packaged pilot returned bounded Gmail results."],
    ["calendar", "Google Calendar", "List events in a bounded time interval in the temporary Workspace viewer.", "0.19.14 Windows packaged pilot returned an empty bounded Calendar result."],
    ["drive", "Google Drive", "Search by file title prefix in My Drive and files shared with you outside shared drives using the metadata-only grant.", "0.19.14 Windows source pilot returned matching file titles after additional consent. Final packaged and Mac real-account reads were not qualified."],
  ]) {
    add("connector", "viewer-" + id, label + " · read-only viewer", "pilot", "requires-setup", "read",
      "Google Desktop OAuth with service-specific read-only consent for an approved tester or a user-supplied client", source(["account-oauth", "google-workspace-mcp", "google-workspace-viewer", "screen-privacy"]),
      tests(["account-oauth", "google-per-service-consent", "google-publisher", "google-workspace-mcp", "google-workspace-viewer", "google-workspace-ui", "google-workspace-isolation"]),
      detail + " No agent access, imports, monitoring, scheduling or profile learning.", googlePilot(scope));
  }
  for (const [id, label, auth, owners, fixture, detail] of [
    ["direct-github", "GitHub · direct", "GitHub CLI sign-in, OAuth device flow, or configured credential",
      ["account-oauth", "connections", "follow-up-providers", "github-repo-watch"], ["account-oauth", "follow-up-providers", "github-repo-watch"], "Selected repository reads and separately reviewed issue comments."],
    ["direct-notion", "Notion · direct", "Hosted OAuth or integration credential with access to the page",
      ["notion-hosted", "connections", "selected-source-adapters"], ["connections", "selected-source-adapters"], "Selected page reads; appending requires an integration with insert permission and exact action approval."],
    ["direct-slack", "Slack · direct", "User-configured Slack credential with channel access", ["connections"], ["connections"], "Bounded reads from the selected channel."],
    ["direct-graph", "Microsoft Graph · direct", "User-configured Graph credential", ["connections"], ["connections"], "Bounded Outlook mail and calendar reads."],
  ]) {
    add("connector", id, label, "optional", "requires-setup", ["direct-github", "direct-notion"].includes(id) ? "reviewed-write" : "read",
      auth, source(owners), tests(fixture), detail);
  }

  for (const [id, provider] of Object.entries(PROVIDERS)) {
    add("provider", id, provider.label, "optional", "requires-setup", "inference", "Provider API key",
      source(["providers", "inference-stream"]), tests(["providers", "providers-models"]),
      "Hosted chat inference sends the prompt and relevant context to the selected provider.");
  }
  for (const [id, runtime] of Object.entries(RUNTIMES)) {
    add("runtime", "subscription-" + id, runtime.label + " · subscription inference", "optional", "requires-setup", "inference",
      "Locally installed supported CLI and active subscription sign-in", source(["subscription-runtimes", "desktop-inference", "runtime-capabilities"]),
      tests(["subscription-runtimes", "runtime-capabilities"]), "Remote inference through the signed-in CLI. Desktop exposes its answer only. " + (id === "codex" ? "Codex read-only tools and user configuration can still apply." : "Claude built-in tools are disabled and an empty MCP configuration is supplied."));
  }

  for (const [id, label, availability, defaultState, action, auth, owners, fixture, detail] of [
    ["starter", "Included offline starter", "built-in", "built-in", "inference", "No provider account", ["engine", "desktop-runtimes"], ["desktop-runtimes", "runtime-capabilities"], "Bundled Qwen starter and llama.cpp, with CPU and platform-appropriate GPU support."],
    ["model-library", "Downloaded local models", "optional", "requires-setup", "inference", "Downloaded and verified model file", ["model-library", "engine"], ["model-library", "runtime-capabilities"], "Choose a compatible GGUF and pass the reply test before activating it."],
    ["prime", "Embedded Prime Agent", "built-in", "built-in", "inference", "Workspace session and configured inference", ["prime-agent", "prime-turn", "tool-discovery", "desktop-runtimes"], ["prime-agent", "prime-turn-progress", "prime-agent.integration", "tool-discovery"], "Bundled agent runtime; tool authority and approval come from Desktop."],
    ["pi", "Embedded Pi runtime", "optional", "off", "inference", "Explicit runtime selection and compatible local model", ["pi-runtime", "desktop-runtimes"], ["pi-runtime", "desktop-runtimes"], "Optional embedded local route; distinct from detection of an external Pi CLI."],
    ["desktop-inference", "Desktop inference", "optional", "off", "inference", "Explicit CLI or compatible API configuration", ["desktop-inference", "runtime-capabilities"], ["desktop-inference", "runtime-capabilities"], "Custom OpenAI-compatible API or signed-in Codex/Claude CLI. Readiness and approval features vary by route."],
    ["desktop", "Direct model", "built-in", "off", "inference", "Selected model and applicable provider setup", ["main", "chat", "chat-work", "chat-report", "scheduled-chat", "chat-schedules", "scan-scheduler", "usage", "runtime-capabilities"], ["runtime-capabilities", "chat", "chat-work", "chat-report", "chat-schedules", "scan-scheduler", "usage-task-limit"], "Selectable direct conversation completion. Agent tool loops are separate from this conversation mode."],
    ["ollama", "Ollama · loopback model server", "optional", "requires-setup", "inference", "Local server and successful reply test", ["desktop-runtimes", "chat"], ["desktop-runtimes", "runtime-capabilities"], "Uses an explicitly selected model on a local OpenAI-compatible endpoint."],
    ["lm-studio", "LM Studio · loopback model server", "optional", "requires-setup", "inference", "Local server and successful reply test", ["desktop-runtimes", "chat"], ["desktop-runtimes", "runtime-capabilities"], "Uses an explicitly selected model on a local OpenAI-compatible endpoint."],
    ["magnitude", "Magnitude · local inference engine", "optional", "requires-setup", "inference", "Opt-in managed comparison or independently tested local server", ["desktop-runtimes", "local-server-models", "chat", "prime-agent", "pi-runtime", "local-execution", "inference-manager", "magnitude-runtime"], ["desktop-runtimes", "local-server-models", "magnitude-integration", "inference-manager", "magnitude-runtime"], "Discovers and tests exact model IDs at /inference/v1. Saved choices are available in chat and agent settings. Managed text inference compares the same model locally and respects Game Mode. External servers retain process and memory control."],
    ["obscura", "Obscura · JavaScript page reader", "optional", "off", "read", "Enable the verified download and allow public HTTPS access", ["obscura", "web-search", "scan-scheduler"], ["obscura", "web-search", "scan-scheduler"], "Agents and watches can retry eligible loading screens in a separate process. Page scripts may contact other sites. Game Mode limits new reads to one at a time."],
    ["external-cli-discovery", "External CLI detection", "built-in", "built-in", "read", "Local installed commands", ["desktop-runtimes"], ["desktop-runtimes"], "Lists installed Codex, Claude, Pi, Prime and Magnitude CLI locations. Detection does not establish execution support."],
  ]) add("runtime", id, label, availability, defaultState, action, auth, source(owners), tests(fixture), detail);

  for (const [id, label, action, auth, owners, fixture, detail] of [
    ["telegram", "Telegram phone gateway", "reviewed-write", "Bot credential and paired Telegram chat", ["telegram"], ["telegram"], "Owner chat, replies and supported approval messages. No general connector bridging."],
    ["slack-replies", "Slack owner-channel replies", "automatic-reply", "User-provided bot credential, selected owner/channel, explicit reply grant and pinned model destination", ["messaging-gateways", "messaging-adapters", "messaging-replies", "messaging-service"], ["messaging-gateways", "messaging-replies", "messaging-service", "messaging-progress"], "Reply-only isolated context for new !agora owner messages (also accepts /agora). No personal memory, Desktop tools or approval decisions. Durable delivery receipts; uncertain posts pause without retry. Live Slack account qualification remains pending."],
    ["discord-replies", "Discord owner-channel replies", "automatic-reply", "User-provided bot credential, selected owner/channel, explicit reply grant and pinned model destination", ["messaging-gateways", "messaging-adapters", "messaging-replies", "messaging-service"], ["messaging-gateways", "messaging-replies", "messaging-service", "messaging-progress"], "Reply-only isolated context for new !agora owner messages (also accepts /agora). Bot/other-author messages are ignored. Durable delivery receipts; uncertain posts pause without retry. Live Discord account qualification remains pending."],
    ["tailnet", "Tailnet room worker", "delegation", "Explicit Tailscale peer pairing and room grant", ["tailnet-coordination", "tailnet-companion", "room-delegation"], ["tailnet-coordination", "tailnet-companion", "room-delegation"], "Room contributions and bounded delegated steps. Optional per-room automatic authority."],
    ["freefall", "Freefall screen assistance", "approval-dependent", "Local Freefall CLI, explicit opt-in, assigned agent and approval on every call", ["freefall", "mcp-connectors", "personal-agents", "screen-privacy"], ["freefall", "freefall-ui", "mcp-connectors"], "Submit a dry run, guide or background task, check the result, list tasks or stop the current task. Freefall may send screen content to its model even in a dry run. Close the Google viewer before starting a task."],
    ["mcp-connectors", "Agent MCP tools", "approval-dependent", "Registered endpoint, scoped agent permission and required approvals", ["mcp-connectors", "tool-discovery", "personal-agents"], ["mcp-connectors", "mcp-approvals-ui", "tool-discovery", "prime-agent.integration"], "Discover and call server-provided tools. Effect and approval requirements depend on the specific tool."],
    ["mcp-resources", "MCP text resources", "read", "Registered HTTP server and explicit read grant", ["platforms"], ["platforms"], "Bounded approved text resources; separate from agent MCP tool execution."],
    ["a2a", "A2A agent discovery and task reads", "read", "Registered agent origin and task identifier", ["platforms"], ["platforms"], "Discover an agent card and read an existing task; Desktop does not delegate new arbitrary A2A tasks through this route."],
    ["remote-https", "Remote workspace · HTTPS", "read", "Explicit host share, scoped token and expected host identity", ["remote-workspace"], ["remote-workspace"], "Read shared sessions, bounded history, model inventory and schedule status. Sharing is off by default."],
    ["remote-ssh", "Remote workspace · SSH", "read", "Scoped share plus independently verified SSH host and local key", ["remote-workspace", "remote-workspace-ssh"], ["remote-workspace"], "Reads the same bounded workspace projection through the supported SSH transport."],
  ]) add("gateway", id, label, "optional", "off", action, auth, source(owners), tests(fixture), detail);

  add("integration", "onef916-emissary", "1F916 Emissary", "built-in", "built-in", "read",
    "Manual public reads without an account. Search terms go to 1f916.ai.",
    source(["main", "preload", "onef916-reader", "onef916-emissary"]), tests(["onef916-reader", "onef916-emissary"]),
    "1F916 access is read-only. Desktop saves evidence, drafts and reviews locally. Suggestions use an installed local model. No monitoring, posting, voting or sending.");
  add("integration", "backup", "Encrypted backup and inert recovery", "built-in", "built-in", "local-write",
    "Archive passphrase for portable preview and restore", source(["workspace-backups", "workspace-recovery", "store", "backup-privacy"]),
    tests(["workspace-backups", "workspace-recovery"]), "New checkpoints and exports omit the Google connection. Authenticated provenance and durable preview/restore receipts. Restore imports inert history and never reactivates workspace authority.");
  add("integration", "runtime-capabilities", "Runtime capability status", "built-in", "built-in", "read",
    "Workspace session; readiness depends on configured runtime", source(["runtime-capabilities", "desktop-inference", "subscription-runtimes"]),
    tests(["runtime-capabilities", "desktop-inference", "subscription-runtimes"]), "Displays readiness and known inference, streaming, tool and approval support. Availability does not grant agent or account authority.");
  add("integration", "ecosystem", "Agoragentic evidence and validation tools", "built-in", "host-gated", "local-write",
    "Explicit local project and action", source(["ecosystem", "ecosystem-validation"]), tests(["ecosystem", "ecosystem-mutation", "premortem"]),
    "Micro ECF, Harness Core, Risk Fork and Premortem Golden Loop have local controls separate from their imported directory entries.");
  add("integration", "coinbase", "Coinbase / Base account browser wallet", "optional", "off", "reviewed-spend",
    "Consumer account and explicit browser connection and signature approval", source(["wallet", "wallet-browser", "x402-pay"]),
    tests(["wallet", "wallet-browser", "wallet-browser-ui", "wallet-ui", "x402-pay"]), "Temporary loopback connection; wallet signing and payment settlement are separate.",
    { status: "historical-observation", reference: "docs/WALLET_FUNDING_PREVIEW.md", scope: "0.19.14 Windows packaged pilot paired on Base Sepolia and observed zero balance. No signing, payment settlement or real Mac account qualification." });
  add("integration", "walletconnect", "WalletConnect QR wallet", "optional", "off", "reviewed-spend",
    "WalletConnect project and user-approved wallet session", source(["wallet", "wallet-connect", "wallet-funding", "x402-pay"]),
    tests(["wallet-connect", "wallet-connect-relay", "wallet-funding", "wallet-ui", "x402-pay"]), "CI can exercise the real relay with a synthetic peer. Consumer pairing and settlement require separate qualification.");
  add("integration", "directory", "Upstream integration directory", "discovery-only", "catalog-only", "none",
    "No provider grant", ["src/integration-discovery.cjs", "src/upstream-integrations.json"], tests(["integration-discovery"]),
    "Pinned references and guides only. Directory entries do not grant Desktop execution authority.");

  return {
    entries, catalog: {
      assistantToolCount: registry.size, personalToolCount: Object.keys(BUILTIN).length,
      personalToolIds: Object.keys(BUILTIN).sort(),
      agentDefaultToolIds: [...DEFAULT_TOOLS].sort(),
      distinctToolCount: toolIds.length, managedConnectorCount: managedIds.length,
      hostedProviderCount: Object.keys(PROVIDERS).length, subscriptionRuntimeCount: Object.keys(RUNTIMES).length,
      upstream: { repository: UPSTREAM.repository, commit: UPSTREAM.commit, version: UPSTREAM.version, count: UPSTREAM.entries.length, executable: false },
    },
  };
}

module.exports = { capabilityCatalog };
