"use strict";
// Usage, after n8n's Nod: one ledger of what Desktop did for you, by day. Every request you made, every model call
// (where it ran, tokens and an estimated cost), every app action an agent ran or asked about, and every trust check.
// A monthly spending limit stops hosted API-key calls once their estimated cost reaches it. Export it as CSV, or ask
// "what did you do today?" in chat.
//
// Costs are estimates: tokens times a rate per million tokens. OpenRouter reports its own cost, which is used as is.
// Subscriptions (Codex, Claude Code) are covered by your plan and local models are free, so both count as $0.
const { AsyncLocalStorage } = require("node:async_hooks");

const MAX_EVENTS = 6000, KEEP_DAYS = 90;
// Estimated USD per million tokens, used until you set your own.
const DEFAULT_RATES = { openai: { in: 2.5, out: 10 }, anthropic: { in: 3, out: 15 }, gemini: { in: 1.25, out: 10 }, openrouter: { in: 2.5, out: 10 } };
const DEFAULT_LIMIT = 200;
const DEFAULT_TASK_LIMIT = { enabled: false, limit: 0, backgroundAllowance: 0 };
const SOURCES = { chat: "Chat", projects: "Rooms", personalAgents: "Agents", primeGoals: "Goals", routines: "Schedules", background: "Background", trust: "Trust check", lanes: "Quick replies", voiceLive: "Voice" };
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const day = (iso) => String(iso).slice(0, 10);
const csvCell = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? "\"" + s.replace(/"/g, "\"\"") + "\"" : s; };

class SpendingLimitError extends Error {}

function createUsage({ getState, updateState, now = () => Date.now() }) {
  const scope = new AsyncLocalStorage();
  const read = () => getState().usage || {};
  const settings = () => { const u = read(); return { limit: u.limit ?? DEFAULT_LIMIT, rates: { ...DEFAULT_RATES, ...(u.rates || {}) }, taskLimit: { ...DEFAULT_TASK_LIMIT, ...(u.taskLimit || {}) } }; };
  const current = () => scope.getStore() || null;
  const source = () => current()?.source || "background";

  function record(entry) {
    const at = new Date(now()).toISOString();
    const cutoff = new Date(now() - KEEP_DAYS * 86400000).toISOString();
    const row = { at, source: entry.source || source(), ...entry };
    updateState((s) => {
      s.usage ??= {};
      const list = (s.usage.events || []).filter((e) => e.at >= cutoff);
      list.push(row);
      s.usage.events = list.slice(-MAX_EVENTS);
    });
    return row;
  }
  function costOf(provider, inTokens, outTokens, reported) {
    if (Number.isFinite(reported) && reported >= 0) return reported;
    const r = settings().rates[provider];
    if (!r) return 0;
    const tokens=n=>Number.isSafeInteger(n) && n>0 ? n : 0;
    return (tokens(inTokens)*r.in+tokens(outTokens)*r.out)/1e6;
  }
  const estimate = ({ provider, inTokens = 0, outTokens = 0, cost = null }) => Object.hasOwn(DEFAULT_RATES, provider) ? costOf(provider, inTokens, outTokens, cost) : 0;
  // provider: "openai" … for API keys, "subscription:codex", "local", "starter", "server" or "desktop-inference".
  function model({ provider, model: name, inTokens = 0, outTokens = 0, cost = null, ms = null, ok = true, error = null }, admission) {
    const hosted = Object.hasOwn(DEFAULT_RATES, provider);
    const knownCost=Number.isFinite(cost)&&cost>=0;
    const missingUsage=!knownCost && !(Number.isSafeInteger(inTokens)&&inTokens>0 && Number.isSafeInteger(outTokens)&&outTokens>=0);
    let actual = hosted ? Math.round(costOf(provider, inTokens, outTokens, cost) * 1e6) / 1e6 : 0;
    const ctx = current();
    let taskFields = {};
    if (ctx?.task && hosted) {
      // Calls can finish out of order. Settle only the estimate for this call.
      const reservation=admission ? ctx.reservations.find(row=>row===admission.reservation) : ctx.reservations[0];
      if (reservation) {
        const index=ctx.reservations.indexOf(reservation);
        ctx.reservations.splice(index,1);
        if(missingUsage)actual=Math.max(actual,reservation.amount);
        reservation.released=true;
        ctx.reserved=Math.max(0,ctx.reserved-reservation.amount);
      }
      ctx.spent += actual;
      taskFields = { taskId: ctx.task.id, taskLabel: ctx.task.label, taskSpend: Math.round(ctx.spent * 1e6) / 1e6,
        taskEstimate: reservation?.amount ?? null, taskBase:ctx.task.limit, taskAllowance:ctx.cap-ctx.task.limit,
        ...(missingUsage && reservation?{taskUsageEstimated:true}:{}),
        taskLimit: ctx.cap, ...(actual > (reservation?.amount || 0) ? { taskEstimateShortfall: true } : {}),
        ...(ctx.spent > ctx.cap ? { taskOverrun: true } : {}) };
    }
    return record({ type: "model", provider, model: clean(name, 120), inTokens: inTokens | 0, outTokens: outTokens | 0,
      cost: actual, ...taskFields, ...(ms != null ? { ms } : {}), ok, ...(error ? { error: clean(error, 200) } : {}) });
  }
  const action = ({ app, tool, agentName = "", result, detail = "" }) => record({ type: "action", app: clean(app, 80), tool: clean(tool, 120), agentName: clean(agentName, 80), result: clean(result, 60), ...(detail ? { detail: clean(detail, 240) } : {}) });
  const request = ({ text, conversationId = null }) => record({ type: "request", text: clean(text, 160), conversationId });

  const month = () => new Date(now()).toISOString().slice(0, 7);
  function monthSpend() { const m = month(); return (read().events || []).reduce((t, e) => t + (e.type === "model" && e.at.startsWith(m) ? e.cost || 0 : 0), 0); }
  // Called before each hosted API-key call.
  function guard(provider, estimate = null) {
    if (!Object.hasOwn(DEFAULT_RATES, provider)) return;
    const { limit } = settings();
    if (limit > 0 && monthSpend() >= limit) throw new SpendingLimitError("You've reached your monthly spending limit of $" + limit.toFixed(2) + " for API-key models. Raise it in Settings → Usage, or switch to a local model or a subscription.");
    const ctx = current();
    if (!ctx?.task) return;
    const taskFields = { taskId: ctx.task.id, taskLabel: ctx.task.label, taskBase:ctx.task.limit, taskAllowance:ctx.cap-ctx.task.limit, taskSpend: Math.round(ctx.spent * 1e6) / 1e6, taskLimit: ctx.cap,
      ...(ctx.spent > ctx.cap ? { taskOverrun: true } : {}),
      ...(Number.isFinite(estimate) ? { taskEstimate: estimate } : {}) };
    if (!Number.isFinite(estimate) || estimate < 0) {
      record({ type: "task-limit", taskStatus: "blocked", reason: "no reliable cost estimate", ...taskFields });
      throw new SpendingLimitError("This task has a hosted cost cap, but this call has no reliable cost estimate. Use a local or subscription model, or provide an estimate before continuing.");
    }
    if (ctx.spent + ctx.reserved + estimate > ctx.cap + 1e-9) {
      record({ type: "task-limit", taskStatus: "blocked", reason: "task cap would be exceeded", ...taskFields });
      throw new SpendingLimitError("This task's hosted cost cap of $" + ctx.cap.toFixed(2) + " would be exceeded. The completed work is preserved; raise the task cap or continue with a local or subscription model.");
    }
    ctx.reserved += estimate;
    const reservation = { amount: estimate, released: false };
    ctx.reservations.push(reservation);
    return { reservation, release() {
      if (reservation.released) return;
      reservation.released = true;
      const index = ctx.reservations.indexOf(reservation);
      if (index >= 0) { ctx.reservations.splice(index, 1); ctx.reserved = Math.max(0, ctx.reserved - reservation.amount); }
    } };
  }

  function normalizeTask(task) {
    const t = task && typeof task === "object" ? task : {};
    const limit = Number(t.limit), allowance = Number(t.backgroundAllowance ?? 0);
    if (!Number.isFinite(limit) || limit <= 0 || limit > 100000) throw Error("A budgeted task needs a hosted API cap from $0.01 to $100,000.");
    if (!Number.isFinite(allowance) || allowance < 0 || allowance > 100000) throw Error("Background allowance must be from $0 to $100,000.");
    const sourceName = clean(t.source || source(), 40) || "background";
    return { id: clean(t.id || "task", 120), label: clean(t.label || "Budgeted task", 160), source: sourceName, limit: Math.round(limit * 1e6) / 1e6, backgroundAllowance: Math.round(allowance * 1e6) / 1e6 };
  }
  async function runTask(task, fn) {
    // Entry points own the task scope. Nested provider/runner wrappers must not
    // reset the cap for every model turn in the same goal or room run.
    if (current()?.task) return fn();
    const configured = settings().taskLimit;
    const t = normalizeTask(task && typeof task === "object" ? task : (configured.enabled ? { id: "configured-task", label: "Budgeted task", limit: configured.limit, backgroundAllowance: configured.backgroundAllowance, source: source() } : null));
    const cap = t.limit + (["background", "routines"].includes(t.source) ? t.backgroundAllowance : 0);
    const ctx = { source: t.source, task: t, cap, spent: 0, reserved: 0, reservations: [] };
    return scope.run(ctx, fn);
  }

  function summary(date = day(new Date(now()).toISOString())) {
    const rows = (read().events || []).filter((e) => day(e.at) === date);
    const models = rows.filter((e) => e.type === "model"), actions = rows.filter((e) => e.type === "action"), requests = rows.filter((e) => e.type === "request");
    const by = {};
    for (const m of models) { const k = m.provider + " · " + m.model; by[k] ??= { calls: 0, inTokens: 0, outTokens: 0, cost: 0 }; by[k].calls++; by[k].inTokens += m.inTokens; by[k].outTokens += m.outTokens; by[k].cost += m.cost; }
    const purchases = rows.filter((e) => e.type === "purchase");
    return { date, requests: requests.length, modelCalls: models.length, actions: actions.length, cost: models.reduce((t, e) => t + e.cost, 0),
      purchases: purchases.length, purchaseCost: purchases.reduce((t, e) => t + (Number(e.cost) || 0), 0), purchaseList: purchases.map((p) => ({ task: p.task, provider: p.provider, cost: p.cost, receipt: p.receipt_id || null, result: p.result })),
      tokens: models.reduce((t, e) => t + e.inTokens + e.outTokens, 0), byModel: by, requestList: requests.map((r) => r.text), actionList: actions.map((a) => ({ app: a.app, tool: a.tool, result: a.result, agentName: a.agentName })) };
  }
  // A plain-language answer for "what did you do today?".
  function describe(date) {
    const s = summary(date);
    if (!s.requests && !s.modelCalls && !s.actions && !s.purchases) return "Nothing yet " + (date ? "on " + date : "today") + ".";
    const lines = [(date ? "On " + date : "Today") + ": " + s.requests + " request" + (s.requests === 1 ? "" : "s") + " from you, " + s.modelCalls + " model call" + (s.modelCalls === 1 ? "" : "s") + " (" + s.tokens.toLocaleString("en-US") + " tokens, about $" + s.cost.toFixed(2) + "), " + s.actions + " app action" + (s.actions === 1 ? "" : "s") + "."];
    if (s.requestList.length) lines.push("", "You asked:", ...s.requestList.slice(-8).map((t) => "- " + t));
    if (s.purchases) lines.push("", "Marketplace purchases (about $" + s.purchaseCost.toFixed(2) + "):", ...s.purchaseList.slice(-8).map((p) => "- " + p.task + " from " + p.provider + ", $" + Number(p.cost || 0).toFixed(3) + (p.receipt ? " · receipt " + p.receipt : "") + (p.result && p.result !== "bought" ? " (" + p.result + ")" : "")));
    if (s.actionList.length) lines.push("", "Actions:", ...s.actionList.slice(-10).map((a) => "- " + (a.agentName ? a.agentName + ": " : "") + a.app + " · " + a.tool + " (" + a.result + ")"));
    const top = Object.entries(s.byModel).sort((a, b) => b[1].calls - a[1].calls).slice(0, 4);
    if (top.length) lines.push("", "Models:", ...top.map(([k, v]) => "- " + k + ": " + v.calls + " call" + (v.calls === 1 ? "" : "s") + (v.cost ? ", about $" + v.cost.toFixed(2) : "")));
    lines.push("", "Full details are in Settings → Usage.");
    return lines.join("\n");
  }
  function days(n = 30) {
    const out = {};
    for (const e of read().events || []) {
      const d = day(e.at); out[d] ??= { date: d, requests: 0, modelCalls: 0, actions: 0, tokens: 0, cost: 0 };
      const o = out[d];
      if (e.type === "request") o.requests++;
      if (e.type === "model") { o.modelCalls++; o.tokens += e.inTokens + e.outTokens; o.cost += e.cost; }
      if (e.type === "action") o.actions++;
    }
    return Object.values(out).sort((a, b) => b.date.localeCompare(a.date)).slice(0, n);
  }
  function csv() {
    const head = ["time", "type", "source", "provider", "model", "input_tokens", "output_tokens", "cost_usd", "app", "tool", "agent", "result", "text"];
    const lines = [head.join(",")];
    for (const e of read().events || []) lines.push([e.at, e.type, SOURCES[e.source] || e.source, e.provider, e.model, e.inTokens, e.outTokens, e.cost != null ? e.cost.toFixed(6) : "", e.app, e.tool, e.agentName, e.result ?? (e.ok === false ? "failed" : ""), e.text ?? (e.task ? e.task + (e.receipt_id ? " · receipt " + e.receipt_id : "") : "")].map(csvCell).join(","));
    return lines.join("\n") + "\n";
  }

  async function rpc(act, p = {}) {
    if (act === "snapshot") { const st = settings(); return { limit: st.limit, rates: st.rates, taskLimit: st.taskLimit, monthSpend: monthSpend(), month: month(), today: summary(), days: days(30), recent: (read().events || []).slice(-60).reverse(), sources: SOURCES }; }
    if (act === "day") return summary(String(p.date || "").slice(0, 10) || undefined);
    if (act === "csv") return csv();
    if (act === "setLimit") { const v = Number(p.limit); if (!(v >= 0 && v <= 100000)) throw Error("Enter a limit from $0 to $100,000. $0 means no limit."); updateState((s) => { s.usage ??= {}; s.usage.limit = Math.round(v * 100) / 100; }); return rpc("snapshot"); }
    if (act === "setTaskLimit") {
      const enabled = p.enabled === true;
      const limit = Number(p.limit), backgroundAllowance = Number(p.backgroundAllowance ?? 0);
      if (enabled && !(limit >= 0.01 && limit <= 100000)) throw Error("Enter a task cap from $0.01 to $100,000, or turn the optional cap off.");
      if (!(backgroundAllowance >= 0 && backgroundAllowance <= 100000)) throw Error("Enter a background allowance from $0 to $100,000.");
      updateState((s) => { s.usage ??= {}; s.usage.taskLimit = { enabled, limit: enabled ? Math.round(limit * 100) / 100 : 0, backgroundAllowance: Math.round(backgroundAllowance * 100) / 100 }; });
      return rpc("snapshot");
    }
    if (act === "setRate") {
      const id = String(p.provider || ""); if (!Object.hasOwn(DEFAULT_RATES, id)) throw Error("Unknown provider.");
      const r = { in: Number(p.in), out: Number(p.out) }; if (!(r.in >= 0 && r.out >= 0 && r.in < 10000 && r.out < 10000)) throw Error("Enter rates in dollars per million tokens.");
      updateState((s) => { s.usage ??= {}; s.usage.rates = { ...(s.usage.rates || {}), [id]: r }; }); return rpc("snapshot");
    }
    throw Error("Unknown usage action.");
  }
  return { rpc, record, model, action, request, guard, estimate, summary, describe, csv, monthSpend,
    run: (src, fn) => scope.run(current()?.task ? current() : { source: src }, fn), runTask, source };
}

// "What did you do today?" and close variants. Returns the date to describe ("" for today), or null.
function askedWhatYouDid(text, today = new Date()) {
  const t = String(text || "").trim().toLowerCase();
  if (!/^(?:so,? )?(?:what (?:did|have) you (?:do|done|been doing|work(?:ed)? on)|what happened|show (?:me )?(?:my )?usage)\b/.test(t)) return null;
  if (/\byesterday\b/.test(t)) return new Date(today.getTime() - 86400000).toISOString().slice(0, 10);
  if (/\btoday\b|\bso far\b|usage/.test(t) || t.length < 40) return "";
  return null;
}

module.exports = { createUsage, askedWhatYouDid, SpendingLimitError, DEFAULT_RATES, DEFAULT_LIMIT, DEFAULT_TASK_LIMIT };
