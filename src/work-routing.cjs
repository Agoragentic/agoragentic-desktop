"use strict";

const HEX64 = /^[a-f0-9]{64}$/i;
const UUID_TIME = /^\d{4}-\d\d-\d\dT/;
const WORK_KINDS = new Set(["agent", "room", "goal", "subagent", "background", "schedule"]);
const CATALOG = require("./catalog.json");

function copyModel(model) {
  if (!model || typeof model !== "object") return null;
  if (model.provider === "library" && typeof model.model === "string" && model.model.length > 0 && model.model.length <= 256)
    return { provider: "library", model: model.model };
  if (model.provider === "starter") return { provider: "starter", model: typeof model.model === "string" && model.model.length <= 256 ? model.model : "" };
  if (model.provider !== "library" && typeof model.provider === "string" && model.provider.length <= 64 && typeof model.model === "string" && model.model.length > 0 && model.model.length <= 256)
    return { provider: model.provider, model: model.model };
  return null;
}

function validTestedAt(value) {
  return typeof value === "string" && value.length <= 64 && Number.isFinite(Date.parse(value));
}

function modelStrength(id, entry) {
  if (id === "starter") return 0.5;
  const catalog = CATALOG.find(item => item.id === id || item.id === entry?.catalogId);
  if (!catalog) return null;
  const explicit = [catalog.parametersB, catalog.paramsB, catalog.parameterB].find(value => Number.isFinite(Number(value)));
  if (explicit && Number(explicit) > 0) return Number(explicit);
  const labels = [catalog.id, catalog.label].filter(value => typeof value === "string");
  for (const label of labels) {
    const match = label.match(/(?:^|[-_ .])([0-9]+(?:\.[0-9]+)?)\s*b(?:$|[-_ .])/i);
    if (match) return Number(match[1]);
  }
  return null;
}

function difficultRequest(text, kind, hasTools, hasSources) {
  if (WORK_KINDS.has(kind) || hasTools || hasSources) return true;
  const value = String(text || "").slice(0, 6000);
  return value.length > 700 || /```|\b(?:write|build|implement|refactor|debug|fix|review|optimi[sz]e)\b[^.?!]{0,50}\b(?:code|function|script|app|bug|test|class|query|component|endpoint|program|repo)\b/i.test(value) ||
    /\b(?:plan|strategy|analy[sz]e|analysis|compare|research|investigate|evaluate|design|architecture|outline|proposal|report|essay|step[- ]by[- ]step|in depth|detailed|thorough|prove|derive|calculate|solve|equation|integral|probability)\b/i.test(value);
}

function createWorkRouting({ getState, updateState, now = () => Date.now() } = {}) {
  if (typeof getState !== "function" || typeof updateState !== "function") throw Error("Work routing needs state accessors.");
  const read = () => {
    const state = getState() || {};
    return state.workRouting && typeof state.workRouting === "object" ? state.workRouting : {};
  };
  const entryFor = id => (getState() || {}).modelLibrary?.models?.[id] || null;
  const verified = () => {
    const cfg = read(), record = cfg.verified, id = cfg.model?.provider === "library" ? cfg.model.model : null;
    const entry = id ? entryFor(id) : null;
    if (!record || !entry || record.id !== id || !HEX64.test(String(record.sha256 || "")) || String(entry.sha256 || "").toLowerCase() !== String(record.sha256).toLowerCase() || !UUID_TIME.test(String(record.testedAt || "")) || !validTestedAt(record.testedAt)) return null;
    const strength = modelStrength(id, entry);
    return strength !== null && strength > 0.5 ? { id, entry, strength, record: { id, sha256: String(record.sha256).toLowerCase(), testedAt: String(record.testedAt) } } : null;
  };
  const snapshot = () => {
    const cfg = read(), model = copyModel(cfg.model), ready = verified();
    const target = ready ? { provider: "library", model: ready.id, label: String(ready.entry.label || ready.id).slice(0, 256) } : null;
    return { enabled: cfg.enabled === true, model, target, targetLabel: target?.label || null, reason: ready ? "verified stronger local model ready" : cfg.enabled === true ? "no verified stronger local model is ready" : "work routing disabled", verified: cfg.verified && typeof cfg.verified === "object" ? { id: String(cfg.verified.id || "").slice(0, 256), sha256: String(cfg.verified.sha256 || "").slice(0, 64), testedAt: String(cfg.verified.testedAt || "").slice(0, 40) } : null, ready: Boolean(ready), strengthB: ready?.strength || null };
  };
  function configure({ enabled, verified: record } = {}) {
    if (enabled !== undefined && typeof enabled !== "boolean") throw Error("Work routing enabled must be boolean.");
    if (record !== undefined) {
      if (!record || typeof record !== "object" || typeof record.id !== "string" || record.id.length > 256 || !HEX64.test(String(record.sha256 || "")) || !UUID_TIME.test(String(record.testedAt || "")) || !validTestedAt(record.testedAt)) throw Error("Work routing requires a verified model record.");
      const entry = entryFor(record.id), strength = modelStrength(record.id, entry);
      if (!entry || String(entry.sha256 || "").toLowerCase() !== String(record.sha256).toLowerCase() || strength === null || strength <= 0.5) throw Error("The model is not a verified stronger local model.");
    }
    updateState(state => {
      state.workRouting ||= {};
      if (enabled !== undefined) state.workRouting.enabled = enabled;
      if (record !== undefined) {
        state.workRouting.model = { provider: "library", model: record.id };
        state.workRouting.verified = { id: record.id, sha256: String(record.sha256).toLowerCase(), testedAt: record.testedAt };
      }
    });
    return snapshot();
  }
  function select({ text = "", kind = "chat", current = null, explicitModel = false, hasTools = false, hasSources = false } = {}) {
    const rawCurrent = current && typeof current === "object" ? current : null;
    let from = copyModel(rawCurrent);
    if (rawCurrent?.provider === "library" && !from) from = copyModel({ provider: "library", model: (getState() || {}).modelLibrary?.selected });
    if (explicitModel) return { model: null, reason: "explicit model selected", from, to: from, automatic: false };
    if (!rawCurrent || !["starter", "library"].includes(rawCurrent.provider))
      return { model: null, reason: "current model strength is unknown for automatic local routing", from, to: from, automatic: false };
    if (!difficultRequest(text, kind, hasTools === true, hasSources === true)) return { model: null, reason: "simple request stays on the current model", from, to: from, automatic: false };
    const ready = read().enabled === true ? verified() : null;
    if (!ready) return { model: null, reason: "no verified stronger local model is ready", from, to: from, automatic: false };
    const to = { provider: "library", model: ready.id };
    if (from && from.provider === to.provider && from.model === to.model)
      return { model: null, reason: "already uses work model", from, to, automatic: false };
    const currentEntry = from?.provider === "library" ? entryFor(from.model) : null;
    const currentStrength = from?.provider === "starter" ? 0.5 : currentEntry ? modelStrength(from.model, currentEntry) : null;
    if (currentStrength !== null && currentStrength !== undefined && currentStrength >= ready.strength)
      return { model: null, reason: "current model is at least as strong", from, to, automatic: false };
    if (from && currentStrength === null)
      return { model: null, reason: "current model strength is unknown", from, to, automatic: false };
    return { model: to, reason: "difficult work uses the verified stronger local model", from, to, toLabel: String(ready.entry.label || ready.id).slice(0, 256), fromLabel: from?.provider === "library" ? String(entryFor(from.model)?.label || from.model).slice(0, 256) : from?.provider === "starter" ? "Built-in Qwen 2.5 0.5B" : undefined, automatic: true };
  }
  return Object.freeze({ select, configure, snapshot, rpc: Object.freeze({ configure, snapshot }) });
}

module.exports = { createWorkRouting, difficultRequest, modelStrength };
