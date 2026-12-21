const make = (tag, text = "", cls = "") => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
const button = (text, handler, cls = "btn") => { const e = make("button", text, cls); e.type = "button"; e.addEventListener("click", handler); return e; };
const esc = value => String(value ?? "");

export async function mountAgentFamilies(root, app) {
  const page = make("div", "", "agent-families-page");
  const hero = make("section", "", "agent-families-hero");
  hero.append(make("h1", "Agent families"), make("p", "Inspect governed descendants and pause, resume, approve, release, revoke or retire a family branch.", "muted"));
  const status = make("p", "", "status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  const list = make("div", "", "agent-families-list"), detail = make("section", "", "panel stack");
  page.append(hero, status, list, detail); root.replaceChildren(page);
  let selected = null, selectedData = null, busy = false, refreshSerial = 0, refreshing = false;
  function setStatus(text, error = false) { status.textContent = text; status.className = error ? "status chat-error" : "status"; }
  function renderDetail(data) {
    const openStates = [...detail.querySelectorAll?.("details") || []].map(node => node.open);
    const focusedControl = detail.ownerDocument?.activeElement?.dataset?.familyControl || "";
    detail.replaceChildren();
    if (!data) { detail.append(make("h2", "Select a family"), make("p", "The owner token is used only by the Desktop main process for loopback requests.", "muted")); return; }
    const pending = (data.agents || []).filter(agent => agent.pending).length;
    const suspended = (data.agents || []).filter(agent => agent.suspended).length;
    detail.append(make("h2", `Family ${esc(data.rootId)}`), make("p", `Owner ${esc(data.ownerId)} · expires ${esc(data.expires || "unknown")}`, "muted"));
    detail.append(make("p", `Budget · daily limit ${data.dailyCostLimitMicros ?? "unknown"} micros · estimated ${data.estimatedCostMicros ?? "unknown"} micros`, "muted"));
    if (pending || suspended) detail.append(make("p", `Alerts · ${pending} pending approval${pending === 1 ? "" : "s"} · ${suspended} suspended agent${suspended === 1 ? "" : "s"}`, "agent-family-alert"));
    for (const alert of data.alerts || []) detail.append(make("p", `Alert · ${esc(alert.reason || alert.message || "review required")} · target ${esc(alert.target || "unknown")} · tool ${esc(alert.tool || "unknown")} · evidence ${esc(alert.evidence || "unknown")}`, "agent-family-alert"));
    const agents = make("div", "", "agent-family-agents");
    for (const agent of data.agents || []) {
      const card = make("article", "", "card stack agent-family-agent");
      card.style.marginInlineStart = `${Math.min(Number(agent.depth) || 0, 8) * 1.25}rem`;
      card.append(make("strong", `${esc(agent.state)} · depth ${agent.depth ?? "?"}`), make("p", `${esc(agent.id)}${agent.parent ? ` · parent ${agent.parent}` : " · root"}`, "muted"), make("p", esc(agent.goal || "No goal")));
      card.append(make("p", `Verification ${esc(agent.verification)} · used ${agent.used ?? 0} · remaining ${agent.remaining ?? 0}`, "muted"));
      if (agent.alert) card.append(make("p", [agent.alert.category, agent.alert.reason, agent.alert.response].join(" · "), "agent-family-alert"));
      if (agent.deploymentId) card.append(make("p", [agent.deploymentId, agent.deploymentState, agent.nextRunAt].filter(Boolean).join(" · "), "muted"));
      if (agent.result?.report) card.append(make("p", agent.result.report));
      if (agent.suspended) card.append(make("p", `Suspended: ${esc(agent.suspended)}`, "chat-error"));
      if (agent.pending) {
        const pending = typeof agent.pending === "object" ? agent.pending : {};
        card.append(make("p", `Pending approval · ${esc(pending.reason || pending.action || "owner review required")} · target ${esc(pending.target || agent.id)} · evidence ${esc(pending.evidence || "unknown")}`, "agent-family-alert"));
      }
      if (agent.tools?.length || agent.scopes?.length) card.append(make("p", `Tools ${agent.tools?.join(", ") || "none"} · scopes ${agent.scopes?.join(", ") || "none"}`, "muted"));
      if (agent.permissions && typeof agent.permissions === "object") card.append(make("details", "", "workspace-fold"));
      const permissions = card.lastElementChild;
      if (permissions?.tagName === "DETAILS") {
        permissions.append(make("summary", "Effective permissions"), make("pre", JSON.stringify(agent.permissions, null, 2), "agent-family-permissions"));
      }
      const actions = make("div", "", "row");
      const state = String(agent.state || "").toLowerCase();
      const allowed = command => {
        if (["revoked", "retired"].includes(state)) return false;
        if (command === "retire" || command === "revoke") return true;
        if (state === "completed") return false;
        if (command === "pause") return !agent.ownerPause;
        if (command === "resume") return Boolean(agent.ownerPause);
        if (command === "approve") return Boolean(agent.pending);
        return command === "release" && Boolean(agent.suspended);
      };
      for (const command of ["pause", "resume", "approve", "release", "revoke", "retire"]) {
        const b = button(command[0].toUpperCase() + command.slice(1), () => control(data.rootId, agent.id, command), command === "revoke" || command === "retire" ? "btn danger" : "btn");
        b.dataset.familyControl = `${agent.id}:${command}`; b.disabled = busy || !allowed(command); b.title = b.disabled && !busy ? `Unavailable while agent is ${state || "unknown"}.` : ""; actions.append(b);
      }
      card.append(actions); agents.append(card);
    }
    if (!agents.childElementCount) agents.append(make("p", "No agents were returned.", "muted"));
    detail.append(agents);
    const receipts = make("details", "", "workspace-fold"); receipts.append(make("summary", "Receipts"));
    for (const receipt of data.receipts || []) receipts.append(make("p", `#${receipt.seq ?? "?"} · ${esc(receipt.action)} · ${esc(receipt.reconciliation_result)} · ${esc(receipt.at)} · actor ${esc(receipt.actor)} · target ${esc(receipt.target)} · tool ${esc(receipt.tool)} · evidence ${esc(receipt.digest || receipt.evidence)}`, "muted"));
    detail.append(receipts);
    [...detail.querySelectorAll?.("details") || []].forEach((node, index) => { if (openStates[index]) node.open = true; });
    if (focusedControl) queueMicrotask(() => detail.querySelector?.(`[data-family-control="${CSS.escape(focusedControl)}"]`)?.focus?.());
  }
  async function select(rootId, quiet = false) {
    if (selected !== rootId) {
      selectedData = null;
      detail.replaceChildren();
    }
    selected = rootId;
    if (!quiet) setStatus("Loading family…");
    const serial = ++refreshSerial;
    try {
      const data = await app.agentFamilies("snapshot", { rootId });
      if (serial !== refreshSerial) return false;
      if (data.rootId !== rootId) throw Error("The selected family changed. Inspect it again.");
      selectedData = data;
      renderDetail(data);
      if (!quiet) setStatus("");
      return true;
    } catch (e) {
      if (serial === refreshSerial) {
        selectedData = null;
        renderDetail(null);
        setStatus(e.message, true);
      }
      return false;
    }
  }
  async function control(rootId, target, action) {
    if (busy || selected !== rootId) return;
    if (["revoke", "retire"].includes(action) && !window.confirm(`${action} this agent and its descendants?`)) return;
    busy = true;
    refreshSerial++;
    for (const button of detail.querySelectorAll("button")) button.disabled = true;
    setStatus(`${action} requested…`);
    let message, failed = false;
    try {
      const result = await app.agentFamilies("control", { rootId, target, action });
      message = result?.reason || result?.message || `${action} completed.`;
    } catch (e) {
      message = e.message;
      failed = true;
    } finally { busy = false; }
    if (selected !== rootId) {
      // Inspect remains available while a control is pending. Restore the latest family's buttons.
      if (selectedData?.rootId === selected) renderDetail(selectedData);
      return;
    }
    if (await select(rootId, true)) setStatus(message, failed);
  }
  async function refresh() {
    if (refreshing || busy) return; refreshing = true;
    try {
      const data = await app.agentFamilies("list"); list.replaceChildren();
      for (const family of data.families || []) {
        const card = make("article", "", "card agent-family-row"); card.append(make("strong", esc(family.goal || family.rootId)), make("span", `${esc(family.state)} · ${esc(family.rootId)}`, "muted"));
        card.append(button("Inspect", () => select(family.rootId))); list.append(card);
      }
      if (!list.childElementCount) list.append(make("p", "No governed families are available.", "muted"));
      if (!selected) renderDetail(null);
      else await select(selected, true);
    } catch (e) { setStatus(e.message, true); list.replaceChildren(); renderDetail(null); } finally { refreshing = false; }
  }
  await refresh();
  const timer = setInterval(() => { if (!page.isConnected) clearInterval(timer); else refresh().catch(() => {}); }, 5000);
  return () => clearInterval(timer);
}
