// Settings → Usage, after n8n's Nod: what Desktop did for you by day (requests, model calls with tokens and an
// estimated cost, app actions), a monthly spending limit for API-key models, your own cost rates, and a CSV export.
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
const money = (v) => "$" + (v || 0).toFixed(v && v < 0.1 ? 4 : 2);
const LABELS = { openai: "OpenAI", anthropic: "Anthropic", gemini: "Google Gemini", openrouter: "OpenRouter" };
const where = (p) => LABELS[p] || (p?.startsWith("subscription:") ? (p.endsWith("claude") ? "Claude Code" : "Codex") + " (plan)" : p === "local" ? "This computer" : p === "server" ? "Your server" : p === "desktop-inference" ? "Desktop inference" : p || "");

export async function mountUsage(host, app) {
  if (typeof app.usage !== "function") { host.append(el("p", "muted", "Usage is unavailable here.")); return; }
  const card = el("div", "settings-card usage-card");
  host.append(card);
  let u;
  async function load() { try { u = await app.usage("snapshot"); render(); } catch (e) { card.replaceChildren(el("p", "status", e.message)); } }

  async function render() {
    card.replaceChildren();
    // This month against the limit.
    const head = el("div", "usage-head");
    const spent = el("div", "usage-spend");
    spent.append(el("strong", "", money(u.monthSpend)), el("span", "muted", " estimated on API-key models in " + u.month + (u.limit > 0 ? ", of a " + money(u.limit) + " limit" : ", no limit")));
    const meter = el("div", "usage-meter"); meter.setAttribute("role", "meter"); meter.setAttribute("aria-label", "Monthly spending");
    const pct = u.limit > 0 ? Math.min(100, (u.monthSpend / u.limit) * 100) : 0;
    meter.setAttribute("aria-valuenow", String(Math.round(pct))); meter.setAttribute("aria-valuemin", "0"); meter.setAttribute("aria-valuemax", "100");
    const bar = el("span"); bar.style.width = pct + "%"; if (pct >= 80) bar.className = "is-high"; meter.append(bar);
    head.append(spent, meter);
    card.append(el("h3", "", "This month"), head);

    const limitRow = el("div", "usage-limit");
    const limit = Object.assign(el("input"), { type: "number", min: "0", step: "1", value: String(u.limit) });
    limit.setAttribute("aria-label", "Monthly spending limit in dollars");
    const status = el("p", "status"); status.setAttribute("role", "status");
    const save = el("button", "btn", "Save limit"); save.type = "button";
    save.onclick = async () => { try { u = await app.usage("setLimit", { limit: Number(limit.value) }); render(); } catch (e) { status.textContent = e.message; } };
    limitRow.append(el("span", "muted", "Monthly limit ($, 0 for none)"), limit, save);
    card.append(limitRow, el("p", "muted", "When API-key models reach the limit, they stop until next month or until you raise it. Subscriptions are covered by your plan and local models are free, so they count as $0."), status);

    // Optional per-task hosted cap; intentionally separate from the monthly ledger and marketplace wallet.
    const taskBox = el("div", "usage-task-limit");
    const taskEnabled = Object.assign(el("input"), { type: "checkbox" }); taskEnabled.checked = Boolean(u.taskLimit?.enabled); taskEnabled.setAttribute("aria-label", "Enable per-task hosted API cap");
    const taskCap = Object.assign(el("input"), { type: "number", min: "0.01", step: "0.01", value: String(u.taskLimit?.limit || 0) }); taskCap.setAttribute("aria-label", "Per-task hosted API cap in dollars");
    const backgroundAllowance = Object.assign(el("input"), { type: "number", min: "0", step: "0.01", value: String(u.taskLimit?.backgroundAllowance || 0) }); backgroundAllowance.setAttribute("aria-label", "Background task allowance in dollars");
    const taskSave = el("button", "btn", "Save task cap"); taskSave.type = "button";
    taskSave.onclick = async () => { try { u = await app.usage("setTaskLimit", { enabled: taskEnabled.checked, limit: Number(taskCap.value), backgroundAllowance: Number(backgroundAllowance.value) }); status.textContent = "Optional task cap saved."; render(); } catch (e) { status.textContent = e.message; } };
    const taskRow = el("div", "usage-limit"); taskRow.append(el("label", "muted", "Enable optional per-task cap"), taskEnabled, el("span", "muted", "Cap $"), taskCap, el("span", "muted", "background allowance $"), backgroundAllowance, taskSave);
    taskBox.append(el("h3", "", "Per-task hosted API cap"), taskRow, el("p", "muted", "Applies to API-key calls in a chat turn, a goal or a scheduled run. Background and routine runs get the extra allowance. Estimates can differ from billing. Each new run starts a fresh budget, including after restart. Monthly limits and wallet budgets stay separate."));
    card.append(taskBox);

    // Today.
    const t = u.today;
    if (typeof app.commerce === "function") card.append(await marketBudgetCard(app, status));
    card.append(el("h3", "", "Today"), el("p", "", plural(t.requests, "request") + " from you · " + plural(t.modelCalls, "model call") + " · " + t.tokens.toLocaleString() + " tokens · " + money(t.cost) + " · " + plural(t.actions, "app action")));

    // By day.
    if (u.days.length) {
      const table = el("table", "usage-days");
      const hr = el("tr"); for (const h of ["Day", "Requests", "Model calls", "Tokens", "Cost", "Actions"]) hr.append(el("th", "", h));
      const thead = el("thead"); thead.append(hr); table.append(thead);
      const tb = el("tbody");
      for (const d of u.days.slice(0, 14)) {
        const r = el("tr");
        for (const v of [d.date, d.requests, d.modelCalls, d.tokens.toLocaleString(), money(d.cost), d.actions]) r.append(el("td", "", String(v)));
        tb.append(r);
      }
      table.append(tb);
      card.append(el("h3", "", "By day"), table);
    }

    // Step by step.
    const steps = el("ol", "usage-steps");
    for (const e of u.recent.slice(0, 25)) {
      const time = new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const src = u.sources[e.source] || e.source;
      const text = e.type === "purchase" ? "Bought " + e.task + " from " + e.provider + " — " + money(e.cost) + (e.receipt_id ? " · receipt " + e.receipt_id : "") + (e.result && e.result !== "bought" ? " (" + e.result + ")" : "")
        : e.type === "request" ? "You asked: " + e.text
        : e.type === "model" ? where(e.provider) + " · " + e.model + " — " + ((e.inTokens || 0) + (e.outTokens || 0)).toLocaleString() + " tokens" + (e.cost ? ", " + money(e.cost) : "") + (e.taskId ? " · task estimate " + money(e.taskEstimate) + ", spent " + money(e.taskSpend) + " of " + money(e.taskLimit) : "") + (e.taskAllowance ? " · base " + money(e.taskBase) + " + background " + money(e.taskAllowance) : "") + (e.taskUsageEstimated ? " · using estimate" : "") + (e.taskEstimateShortfall ? " · actual exceeded estimate" : "") + (e.taskOverrun ? " · over task cap" : "") + (e.ok === false ? " (failed)" : "")
        : e.type === "task-limit" ? "Task " + (e.taskLabel || e.taskId || "request") + " blocked: " + e.reason + " · partial spend " + money(e.taskSpend) + " of " + money(e.taskLimit) + (e.taskEstimate != null ? " · estimated call " + money(e.taskEstimate) : "")
        : (e.agentName ? e.agentName + ": " : "") + e.app + " · " + e.tool + " — " + e.result + (e.detail ? " (" + e.detail + ")" : "");
      const li = el("li"); li.append(el("span", "muted", time + " · " + src + " · "), el("span", "", text)); steps.append(li);
    }
    if (u.recent.length) card.append(el("h3", "", "Step by step"), steps);

    // Rates.
    const rates = el("details", "usage-rates");
    rates.append(el("summary", "", "Cost rates (estimates, per million tokens)"));
    for (const [id, r] of Object.entries(u.rates)) {
      const row = el("div", "usage-rate");
      const inp = Object.assign(el("input"), { type: "number", min: "0", step: "0.01", value: String(r.in) }); inp.setAttribute("aria-label", LABELS[id] + " input rate");
      const out = Object.assign(el("input"), { type: "number", min: "0", step: "0.01", value: String(r.out) }); out.setAttribute("aria-label", LABELS[id] + " output rate");
      const b = el("button", "btn ghost", "Save"); b.type = "button";
      b.onclick = async () => { try { u = await app.usage("setRate", { provider: id, in: Number(inp.value), out: Number(out.value) }); render(); } catch (e) { status.textContent = e.message; } };
      row.append(el("span", "", LABELS[id] || id), el("span", "muted", "in $"), inp, el("span", "muted", "out $"), out, b);
      rates.append(row);
    }
    rates.append(el("p", "muted", "All displayed task and monthly amounts are estimates unless your provider reports a cost. Input admission uses UTF-8 bytes plus bounded overhead; actual provider billing may differ. Check your provider's price page and set the rates for the models you use. OpenRouter reports its own cost, which is used instead."));
    card.append(rates);

    const actions = el("div", "usage-actions");
    const csv = el("button", "btn", "Export CSV"); csv.type = "button";
    csv.onclick = async () => {
      try {
        const text = await app.usage("csv");
        const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type: "text/csv" })), download: "agoragentic-usage-" + new Date().toISOString().slice(0, 10) + ".csv" });
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      } catch (e) { status.textContent = e.message; }
    };
    const refresh = el("button", "btn ghost", "Refresh"); refresh.type = "button"; refresh.onclick = load;
    actions.append(csv, refresh, el("span", "muted", "Tip: ask “what did you do today?” in any chat."));
    card.append(actions);
  }
  await load();
}

// What agents may spend on the Agoragentic marketplace: a cap per purchase and a monthly limit, checked before any
// purchase (the trust check and approval cards come on top).
async function marketBudgetCard(app, status) {
  const box = el("div", "market-budget");
  let b;
  try { b = await app.commerce("budget"); } catch { return box; }
  const per = Object.assign(el("input"), { type: "number", min: "0", step: "0.05", value: String(b.perPurchase) }); per.setAttribute("aria-label", "Marketplace cap per purchase in dollars");
  const mon = Object.assign(el("input"), { type: "number", min: "0", step: "1", value: String(b.monthly) }); mon.setAttribute("aria-label", "Marketplace monthly limit in dollars");
  const save = el("button", "btn", "Save"); save.type = "button";
  save.onclick = async () => { try { b = await app.commerce("setBudget", { perPurchase: Number(per.value), monthly: Number(mon.value) }); status.textContent = "Marketplace budget saved."; } catch (e) { status.textContent = e.message; } };
  const row = el("div", "usage-limit");
  row.append(el("span", "muted", "Per purchase $"), per, el("span", "muted", "Monthly $"), mon, save);
  box.append(el("h3", "", "Agent purchases on the marketplace"), el("p", "", money(b.spentThisMonth) + " spent this month of " + money(b.monthly)), row,
    el("p", "muted", "Agents with \"Find and buy on the Agoragentic marketplace\" turned on can buy within these limits. A paid purchase also needs your request or your approval in the chat."));
  return box;
}
