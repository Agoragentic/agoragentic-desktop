// The model picker in the chat (Linger's "Runtime settings"): choose an observed
// reply route without leaving the conversation. Capability labels are advisory;
// they never grant tools, approvals, or other host authority.
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const STATUS = { ready: "Ready", checking: "Checking…", update_needed: "Update needed", sign_in_required: "Sign-in required", not_installed: "Not installed", error: "Unavailable" };
const EFFORT = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
function capabilityDetails(capability) {
  return [capability.readinessLabel && capability.readinessLabel + ".", capability.reason,
    capability.featureSummary && capability.featureSummary + "."].filter(Boolean).join(" ");
}

export function chatModelLabel(s) {
  if (!s?.provider || s.provider === "starter") return "Qwen 2.5 0.5B · Basic offline starter";
  if (s.provider === "subscription") return (s.model || "") + " · " + (s.runtime === "claude" ? "Claude Code" : "Codex") + (s.effort ? " · " + (EFFORT[s.effort] || s.effort) : "");
  if (s.provider === "server") {
    let name = "Local model server";
    try { if (new URL(s.endpoint).pathname.replace(/\/$/, "") === "/inference/v1") name = "Magnitude"; } catch {}
    return (s.model || "Choose a model") + " · " + name;
  }
  return s.model || s.provider;
}

// With `agent`, it edits that agent's own model (or Default, the chat model everyone else uses), as Linger's
// Runtime settings do per agent.
export async function openModelPicker(app, { onSaved, openSettings, openSetup, agent = null, saveChoice = null, defaultLabel = null, defaultNote = null } = {}) {
  const modal = el("dialog", "workspace-dialog model-picker-dialog");
  modal.setAttribute("aria-label", "Model for replies");
  const head = el("div", "model-picker-head");
  head.append(el("h2", "", agent ? "Model for " + agent.name : "Model for replies"));
  const close = el("button", "btn ghost icon", "✕"); close.type = "button"; close.setAttribute("aria-label", "Close"); close.onclick = () => modal.close();
  head.append(close);
  const body = el("div", "model-picker-body", "Opening model choices…");
  const status = el("p", "status"); status.setAttribute("role", "status");
  const actions = el("div", "model-picker-actions");
  modal.append(head, body, status, actions);
  modal.addEventListener("close", () => modal.remove(), { once: true });
  document.body.append(modal); modal.showModal();

  let data, draft, generation = 0;
  async function load(refresh) {
    const current = ++generation;
    try {
      data = await app.settings("chatModels", { snapshot: true });
      if (current !== generation || !modal.isConnected) return;
      render();
      if (refresh || data.subscriptionsChecking) {
        status.textContent = "Checking Codex and Claude in the background. Local models are ready to choose.";
        const checked = await app.settings("chatModels", { refresh: !!refresh });
        if (current !== generation || !modal.isConnected) return;
        data = checked; render(); status.textContent = "";
      }
    } catch (e) { if (current === generation && modal.isConnected) status.textContent = e.message; }
  }
  function row(label, control) { const r = el("label", "model-picker-row"); r.append(el("span", "muted", label), control); return r; }

  function render() {
    const def = data.current;
    // For an agent: its own model, or Default.
    const c = draft || (agent ? (agent.model ? { ...agent.model } : { provider: "default" }) : def);
    const serverGroups = new Map();
    for (const m of data.servers || []) {
      if (!serverGroups.has(m.endpoint)) serverGroups.set(m.endpoint, { id: "server:" + m.endpoint, label: m.label + " · local server", status: "configured", server: true, endpoint: m.endpoint, models: [] });
      serverGroups.get(m.endpoint).models.push({ id: m.model, label: m.model });
    }
    // Runtimes: this computer, each subscription, each hosted provider.
    const observedCaps = new Map((data.capabilities?.runtimes || []).map((x) => [x.id, x]));
    const runtimes = (agent ? [{ id: "default", label: "Default · " + (defaultLabel || chatModelLabel(def)), status: "ready", models: [] , isDefault: true }] : []).concat([{ id: "local", label: "On this computer", status: "ready", capabilities: observedCaps.get("local"), models: data.local.map((m) => ({ id: m.id, label: m.label, kind: m.kind })) }]
      .concat([...serverGroups.values()])
      .concat(data.subscriptions.map((r) => ({ id: r.id, label: r.label, status: r.status, message: r.message, version: r.version, capabilities: observedCaps.get(r.id), sub: true, models: r.models })))
      .concat(data.hosted.map((h) => ({ id: "provider:" + h.id, label: h.label + " (API key)", status: h.hasKey ? "ready" : "key", message: h.hasKey ? "" : "Add a " + h.label + " key in Settings → Models.", capabilities: observedCaps.get("provider:" + h.id), provider: h.id, models: [] }))));
    let runtime = c.provider === "default" ? "default" : c.provider === "subscription" ? c.runtime : c.provider === "server" ? "server:" + c.endpoint?.replace(/\/$/, "") : ["starter", "library"].includes(c.provider) ? "local" : "provider:" + c.provider;
    if (!runtimes.find((r) => r.id === runtime)) runtime = "local";

    const rtSelect = el("select"); rtSelect.setAttribute("aria-label", "Runtime");
    for (const r of runtimes) {
      const state = r.capabilities?.readinessLabel || (r.status === "key" ? "No key" : STATUS[r.status] || r.status);
      const o = new Option(r.label + (r.id === "local" || r.isDefault ? "" : " · " + state), r.id);
      rtSelect.append(o);
    }
    rtSelect.value = runtime;
    const modelSelect = el("select"); modelSelect.setAttribute("aria-label", "Model");
    const modelInput = Object.assign(el("input"), { placeholder: "Model name, e.g. gpt-6.2", maxLength: 200 }); modelInput.setAttribute("aria-label", "Model");
    const effortSelect = el("select"); effortSelect.setAttribute("aria-label", "Reasoning");
    const note = el("p", "muted model-picker-note");
    const modelRow = row("Model", modelSelect), effortRow = row("Reasoning", effortSelect);
    function fill() {
      const r = runtimes.find((x) => x.id === rtSelect.value);
      if (r.isDefault) { note.textContent = defaultNote || agent.name + " uses the default chat model. Change the default from any chat that isn't an agent's."; modelRow.hidden = true; effortRow.hidden = true; save.disabled = false; return; }
      modelRow.hidden = false;
      const routeNote = r.status === "ready" ? (r.sub ? "Uses your " + (r.id === "claude" ? "Claude" : "ChatGPT") + " plan through " + r.label + " " + (r.version || "") + ". Your messages go to " + (r.id === "claude" ? "Anthropic" : "OpenAI") + "." : r.provider ? "Uses your API key. Your messages go to this provider." : "This model runs on this computer.") : r.capabilities?.reason ? "" : r.message || "";
      const cliNote = r.sub ? r.id === "codex" ? "Codex runs in read-only mode. Its CLI tools and configuration can still apply." : "Claude Code runs with built-in tools disabled and an empty MCP configuration." : "";
      note.textContent = r.server ? "Saved connection. The server is checked when work starts and may need time to load the model. It manages its own memory. Desktop still handles agent tools and approvals. Choose local models in the server to keep inference on this computer." : [routeNote, cliNote, r.capabilities && capabilityDetails(r.capabilities)].filter(Boolean).join(" ");
      modelRow.replaceChildren(el("span", "muted", "Model"));
      if (r.provider) { modelInput.value = c.provider === r.provider ? c.model : ""; modelRow.append(modelInput); }
      else {
        modelSelect.replaceChildren();
        for (const m of r.models) modelSelect.append(new Option(m.label, m.id));
        const keep = r.models.find((m) => m.id === c.model) ? c.model : (r.models.find((m) => m.isDefault) || r.models[0])?.id;
        if (keep) modelSelect.value = keep;
        modelSelect.disabled = !r.models.length;
        modelRow.append(modelSelect);
      }
      fillEffort();
      save.disabled = (!r.server && r.status !== "ready") || (!r.provider && !r.models.length);
    }
    function fillEffort() {
      const r = runtimes.find((x) => x.id === rtSelect.value);
      const m = r.sub ? r.models.find((x) => x.id === modelSelect.value) : null;
      effortSelect.replaceChildren();
      for (const e of m?.efforts || []) effortSelect.append(new Option(EFFORT[e] || e, e));
      effortRow.hidden = !(m?.efforts || []).length;
      const want = c.provider === "subscription" && c.model === m?.id ? c.effort : m?.defaultEffort;
      if (want && (m?.efforts || []).includes(want)) effortSelect.value = want;
    }
    function rememberChoice() {
      const r = runtimes.find(x => x.id === rtSelect.value);
      draft = r.isDefault ? { provider: "default" } : r.id === "local"
        ? { provider: modelSelect.value === "starter" ? "starter" : "library", model: modelSelect.value }
        : r.server ? { provider: "server", endpoint: r.endpoint, model: modelSelect.value }
        : r.provider ? { provider: r.provider, model: modelInput.value }
        : { provider: "subscription", runtime: r.id, model: modelSelect.value, effort: effortSelect.value };
    }
    rtSelect.onchange = () => { fill(); rememberChoice(); };
    modelSelect.onchange = () => { fillEffort(); rememberChoice(); };
    modelInput.oninput = rememberChoice; effortSelect.onchange = rememberChoice;
    body.replaceChildren(row("Runtime", rtSelect), modelRow, effortRow, note);
    const routing = data.workRouting;
    if (routing?.ready) body.append(el("p", "muted model-picker-note", "Automatic local routing is " + (routing.enabled ? "on" : "off") + ". Work model: " + (routing.target?.label || routing.model?.model) + ". " + (agent ? "Choose Default to allow harder work to use it; a specific model pins this agent to that choice." : "Harder requests can use it when you select a smaller local model. Change routing in Settings → Models.")));
    else body.append(el("p", "muted model-picker-note", "Qwen 0.5B is the low-memory fallback. Quick setup checks whether Liquid Fusion VL 2B fits this computer, downloads it to your chosen drive and tests a reply before switching."));
    const selectedAgent = data.capabilities?.selectedAgentRuntime && data.capabilities.agentRuntimes?.[data.capabilities.selectedAgentRuntime];
    if (selectedAgent) body.append(el("p", "muted model-picker-note", "Local conversation mode: " + selectedAgent.label + ". " + capabilityDetails(selectedAgent)));

    const refresh = el("button", "btn ghost", "Check again"); refresh.type = "button"; refresh.onclick = () => load(true);
    const more = el("button", "btn ghost", "Find a model for this computer"); more.type = "button"; more.onclick = () => { modal.close(); (openSetup || openSettings)?.(); };
    const cancel = el("button", "btn", "Cancel"); cancel.type = "button"; cancel.onclick = () => modal.close();
    const save = el("button", "btn primary", "Save"); save.type = "button";
    save.onclick = async () => {
      const r = runtimes.find((x) => x.id === rtSelect.value);
      const choice = r.isDefault ? { kind: "default" } : r.id === "local" ? { kind: modelSelect.value === "starter" ? "starter" : "library", id: modelSelect.value }
        : r.server ? { kind: "server", endpoint: r.endpoint, model: modelSelect.value }
        : r.provider ? { kind: "provider", provider: r.provider, model: modelInput.value.trim() }
        : { kind: "subscription", runtime: r.id, model: modelSelect.value, effort: effortSelect.value || null };
      save.disabled = true; status.textContent = "Saving…";
      try { const s = saveChoice ? await saveChoice(choice) : agent ? await app.personalAgents("setModel", { id: agent.id, choice }) : await app.settings("chatModel", choice); modal.close(); onSaved?.(s); }
      catch (e) { status.textContent = e.message; save.disabled = false; }
    };
    actions.replaceChildren(refresh, more, el("span", "spacer"), cancel, save);
    fill();
  }
  await load(false);
}
