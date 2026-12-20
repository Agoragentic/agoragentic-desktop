"use strict";
const { createHash } = require("node:crypto");

// Keep the model's descriptor list small without hiding eligible tools. Small
// sets retain their historical direct descriptors; larger sets get deterministic
// search plus an exact delegated call whose owner module still performs all
// permission and approval checks.
const MAX_SEARCH_RESULTS = 25;
const MAX_SEARCH_RESULT_BYTES = 60 * 1024;
const clean = (value, max = 400) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const normalize = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function toolState(tool) {
  const off = tool?.policy === "off" || tool?.enabled === false;
  const unavailable = !off && (tool?.unavailable === true || tool?.available === false || tool?.status === "unavailable");
  return { off, unavailable };
}

function stableTools(tools) {
  const groups = new Map();
  for (const tool of Array.isArray(tools)?tools:[]) {
    if (!tool || !tool.wire || typeof tool.wire !== "string") continue;
    // Disambiguate every colliding name, including the first. Reversing order
    // cannot move a request to a different connector or operation.
    const key = tool.operationKey || tool.label || tool.description || tool.wire;
    if (!groups.has(tool.wire)) groups.set(tool.wire,new Map());
    groups.get(tool.wire).set(key,tool);
  }
  const result=[];
  for (const [wire,group] of groups) for (const [key,tool] of group) {
    const state=toolState(tool);
    if (state.off||state.unavailable) continue;
    const suffix=group.size>1?"_"+createHash("sha256").update(key).digest("hex").slice(0,12):"";
    result.push(suffix ? {...tool,wire:wire.slice(0,64-suffix.length)+suffix} : tool);
  }
  return result;
}

function toolCounts(tools, directSlots = 0) {
  const raw = Array.isArray(tools) ? tools.filter((tool) => tool && typeof tool === "object" && typeof tool.wire === "string") : [];
  const off = raw.filter((tool) => toolState(tool).off).length;
  const unavailable = raw.filter((tool) => toolState(tool).unavailable).length;
  const eligible = stableTools(raw).length;
  const direct = Math.min(eligible, Math.max(0, Number.isSafeInteger(directSlots) ? directSlots : 0));
  return { eligible, direct, discoverable: Math.max(0, eligible - direct), off, unavailable };
}

function requestMatch(tool, requestText) {
  const request = normalize(requestText);
  if (!request) return 0;
  const rawRequest = String(requestText).toLowerCase();
  const rawWire = String(tool.wire || "").toLowerCase();
  if (rawWire && new RegExp(`(^|[^a-z0-9])${rawWire.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^a-z0-9])`).test(rawRequest)) return 1000;
  const wire = normalize(tool.wire);
  const appAction = wire.split(" ").filter((part) => part.length > 1);
  const label = normalize(tool.label || "").split(" ").filter((part) => part.length > 1);
  const words = new Set(request.split(" "));
  // Require both sides of an app/action name; a broad purpose-only mention is
  // deliberately not enough to move a tool into a direct slot.
  if (appAction.length >= 2 && words.has(appAction[0]) && words.has(appAction[appAction.length - 1])) return 900 + appAction.length;
  if (label.length >= 2 && words.has(label[0]) && words.has(label[label.length - 1])) return 800 + label.length;
  return 0;
}

function prioritizeDirectTools(tools, requestText = "", directSlots = 0) {
  // The caller supplies stable order for large pools; preserve the historical
  // input order for small pools unless an explicit request promotes a match.
  const ordered = stableTools(tools);
  const count = Math.min(ordered.length, Math.max(0, Number.isSafeInteger(directSlots) ? directSlots : 0));
  if (!count || !normalize(requestText)) return ordered.slice(0, count);
  const ranked = ordered.map((tool, index) => ({ tool, index, score: requestMatch(tool, requestText) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.wire.localeCompare(b.tool.wire));
  if (!ranked.length) return ordered.slice(0, count);
  const selected = [ranked[0].tool];
  for (const tool of ordered) if (selected.length < count && tool !== ranked[0].tool) selected.push(tool);
  return selected;
}

function createToolDiscovery(tools, slots = 0, options = {}) {
  const candidates = stableTools(tools);
  const directSlots = Math.max(0, Number.isSafeInteger(slots) ? slots : 0);
  if (candidates.length <= directSlots) return { tools: prioritizeDirectTools(candidates, options.requestText, candidates.length), discovered: false, eligible: candidates.length, direct: candidates.length, discoverable: 0 };
  if (directSlots < 2) return { tools: [], discovered: true, eligible: candidates.length, direct: 0, discoverable: candidates.length };
  const ordered = [...candidates].sort((a, b) => a.wire.localeCompare(b.wire));
  const byWire = new Map(ordered.map((tool) => [tool.wire, tool]));
  const compactParameters = (parameters) => {
    const required = Array.isArray(parameters?.required)
      ? parameters.required.filter((name) => typeof name === "string" && name.length <= 160)
      : [];
    return {
      type: "object",
      ...(required.length ? { required } : {}),
      additionalProperties: true,
      description: "Full parameter schema was compacted to fit the desktop result limit; use the connector's normal validation after selecting this tool.",
    };
  };
  const describe = (tool) => ({
    tool: tool.wire,
    label: clean(tool.label || tool.wire, 120),
    description: clean(tool.description || tool.wire, 400),
    parameters: tool.parameters && typeof tool.parameters === "object" ? tool.parameters : { type: "object", properties: {} },
  });
  const pageFor = (matches, offset, requestedLimit) => {
    const limit = Math.min(MAX_SEARCH_RESULTS, Math.max(1, requestedLimit));
    const page = [];
    for (const tool of matches.slice(offset, offset + limit)) {
      const normal = describe(tool);
      const candidate = [...page, normal];
      const envelope = () => ({ tools: candidate, total: matches.length, offset, nextOffset: offset + candidate.length < matches.length ? offset + candidate.length : null });
      if (Buffer.byteLength(JSON.stringify(envelope()), "utf8") <= MAX_SEARCH_RESULT_BYTES) {
        page.push(normal);
        continue;
      }
      if (page.length) break;
      const compact = { ...normal, parameters: compactParameters(tool.parameters) };
      const compactEnvelope = { tools: [compact], total: matches.length, offset, nextOffset: offset + 1 < matches.length ? offset + 1 : null };
      page.push(Buffer.byteLength(JSON.stringify(compactEnvelope), "utf8") <= MAX_SEARCH_RESULT_BYTES ? compact : {
        tool: normal.tool,
        label: normal.label,
        description: "Schema compacted to fit the desktop result limit; normal connector validation still applies.",
        parameters: { type: "object", additionalProperties: true },
      });
      break;
    }
    return { tools: page, total: matches.length, offset, nextOffset: offset + page.length < matches.length ? offset + page.length : null };
  };
  const search = {
    wire: "tools_search",
    directFor: (text,slots)=>prioritizeDirectTools(ordered,text,slots),
    label: "Tools · search",
    description: "Find an eligible browser, project, connector or other agent tool by name or purpose. Search before calling an unfamiliar tool.",
    parameters: { type: "object", properties: {
      query: { type: "string", description: "Tool name, app, or purpose; empty lists tools in stable order." },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: MAX_SEARCH_RESULTS },
    }, additionalProperties: false },
    discovery: true,
    trustedReadOnly: true,
    execute: async (args = {}) => {
      const query = clean(args.query, 200).toLowerCase();
      const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
      const limit = Number.isSafeInteger(args.limit) ? Math.min(MAX_SEARCH_RESULTS, Math.max(1, args.limit)) : MAX_SEARCH_RESULTS;
      const normalizedQuery = normalize(query);
      const tokens = normalizedQuery.split(" ").filter(Boolean);
      const matches = ordered.filter((tool) => {
        const values=[tool.wire, tool.label, tool.description].join(" ").toLowerCase();
        return !query || values.includes(query) || (tokens.length>0 && tokens.every(word=>normalize(values).includes(word)));
      });
      if (!matches.length) return {
        tools: [], total: 0, offset, nextOffset: null,
        message: "No available tool matched. Check the app name or search with fewer words. No action ran.",
      };
      if (normalizedQuery) {
        // Exact identifiers and labels should outrank incidental prose matches.
        // Stable ties preserve the existing wire order and pagination.
        const rank = (tool) => tool.wire.toLowerCase() === query ? 3
          : normalize(tool.wire) === normalizedQuery ? 2
          : normalize(tool.label) === normalizedQuery ? 1 : 0;
        matches.sort((a, b) => rank(b) - rank(a));
      }
      return pageFor(matches, offset, limit);
    },
  };
  const call = {
    wire: "tools_call",
    label: "Tools · call discovered tool",
    description: "Call one exact tool returned by Tools · search. The selected tool's normal connector, browser or project approval checks still apply.",
    parameters: { type: "object", properties: {
      tool: { type: "string", description: "Exact tool wire name returned by tools_search." },
      arguments: { type: "object", description: "Arguments matching the selected tool's schema." },
    }, required: ["tool"], additionalProperties: false },
    discovery: true,
    resolveName: (args) => byWire.get(args?.tool)?.label || args?.tool || "tools_call",
    identity: (args) => {
      const target = byWire.get(args?.tool);
      return typeof target?.identity === "function" ? target.identity(args?.arguments && typeof args.arguments === "object" ? args.arguments : {}) : null;
    },
    isReadOnly: (args) => {
      const target = byWire.get(args?.tool);
      return Boolean(target?.trustedReadOnly === true || target?.isReadOnly === true);
    },
    execute: async (args = {}, signal) => {
      const target = byWire.get(args.tool);
      if (!target) throw Object.assign(new Error("That discovered tool is unavailable; search again."), { category: "unavailable" });
      if (args.arguments !== undefined && (!args.arguments || typeof args.arguments !== "object" || Array.isArray(args.arguments))) {
        throw Object.assign(new Error("Discovered tool arguments must be an object."), { category: "validation" });
      }
      const input = args.arguments === undefined ? {} : args.arguments;
      if (typeof target.execute !== "function") throw Object.assign(new Error("That discovered tool is not executable; refresh the connector."), { category: "unavailable" });
      return target.execute(input, signal);
    },
  };
  // Keep a few direct descriptors for common actions, but search covers every
  // eligible candidate and is independent of connector/provider order.
  const direct = prioritizeDirectTools(ordered, options.requestText, Math.max(0, directSlots - 2));
  return { tools: [...direct, search, call], discovered: true, eligible: candidates.length, direct: direct.length, discoverable: Math.max(0, candidates.length - direct.length) };
}

module.exports = { createToolDiscovery, prioritizeDirectTools, toolCounts, MAX_SEARCH_RESULTS, MAX_SEARCH_RESULT_BYTES };
