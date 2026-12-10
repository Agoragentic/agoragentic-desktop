"use strict";
const { normalizeEndpoint, normalizeRuntimeEndpoint } = require("./chat.cjs");

function serverLabel(endpoint) {
  const url = new URL(endpoint);
  if (url.pathname === "/inference/v1") return "Magnitude";
  if (url.port === "11434") return "Ollama";
  if (url.port === "1234") return "LM Studio";
  return "Local model server";
}

// Saved choices are configuration, not a claim that a server is still running.
// Building the picker performs no network requests or model loading.
function serverModelChoices(state) {
  const rows = [...(Array.isArray(state.localServerModels) ? state.localServerModels : [])];
  if (state.settings?.provider === "server") rows.push(state.settings);
  const unique = new Map();
  for (const row of rows) {
    try {
      const endpoint = normalizeEndpoint(row.endpoint);
      const model = typeof row.model === "string" ? row.model.trim() : "";
      if (!model || model.length > 512) continue;
      unique.set(JSON.stringify([endpoint, model]), { endpoint, model, label: serverLabel(endpoint) });
    } catch { /* Ignore obsolete configuration; setup can test it again. */ }
  }
  return [...unique.values()].slice(-64);
}

function rememberServerModel(state, choice) {
  if (choice.provider !== "server") return;
  state.localServerModels = serverModelChoices({ ...state, settings: choice })
    .map(({ endpoint, model }) => ({ endpoint, model }));
}

function resolveServerModelChoice(state, input, runtime) {
  const endpoint = normalizeRuntimeEndpoint(input.endpoint, runtime);
  const match = serverModelChoices(state).find(row => row.endpoint === endpoint && row.model === input.model);
  if (!match) throw Error("Connect and test this model in Settings → Runtimes first.");
  return { provider: "server", endpoint, model: match.model };
}

module.exports = { serverModelChoices, rememberServerModel, resolveServerModelChoice, serverLabel };
