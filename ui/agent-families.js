const make = (tag, text = "", cls = "") => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
const button = (text, handler, cls = "btn") => { const e = make("button", text, cls); e.type = "button"; e.addEventListener("click", handler); return e; };
const esc = value => String(value ?? "");

// Navigation replaces the entire page root. Keep unresolved IDs in this
// renderer session and merge the main process recovery record. Never save
// bearer tokens, replies or family goals.
const unresolved = new Map();
const MAX_WARNINGS = 128; // shared limit for saved and memory-only warnings
let trackingLimited = false;

function track(item) {
  if ((!unresolved.has(item.key) && unresolved.size >= MAX_WARNINGS) || item.knownIds.length > 512) {
    trackingLimited = true;
    return;
  }
  unresolved.set(item.key, item);
}

export async function mountAgentFamilies(root, app) {
  const page = make("div", "", "agent-families-page");
  const hero = make("section", "", "agent-families-hero");
  hero.append(make("h1", "Agent families"), make("p", "Inspect governed descendants and pause, resume, approve, release, revoke or retire a family branch.", "muted"));
  const status = make("p", "", "status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  const list = make("div", "", "agent-families-list"), detail = make("section", "", "panel stack"), service = make("section", "", "panel stack");
  const deploy = button("Deploy family", () => openDeployment(), "btn primary");
  hero.append(deploy);
  page.append(hero, status, service, list, detail); root.replaceChildren(page);
  let selected = null, selectedData = null, busy = false, editing = false, refreshSerial = 0, refreshing = false;
  let supervisor = null, supervisorInfo = null, canDeploy = false, changing = false;
  let stale = false;
  let storageWarning = "";
  let unconfirmedDeployment = "", pendingDeployment = null;
  async function reviewDeployment() {
    if (busy || changing || !pendingDeployment?.attempt) return;
    busy = true;
    refreshSerial++;
    renderService();
    try {
      const result = await app.agentFamilies("reviewDeployment", {
        attempt: pendingDeployment.attempt, requestRef: pendingDeployment.requestRef,
      });
      if (result?.archived === true) {
        pendingDeployment = null;
        unconfirmedDeployment = "";
        setStatus("Owner review recorded. No deployment was sent.");
      } else setStatus("Review cancelled. Deployment remains blocked.");
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      busy = false;
      renderService();
    }
  }
  async function acknowledgeDeployment() {
    if (busy || changing || stale || !pendingDeployment?.attempt || !selectedData ||
        selectedData.requestRef !== pendingDeployment.requestRef || selectedData.rootId !== selected) return;
    busy = true;
    refreshSerial++;
    renderService();
    try {
      const result = await app.agentFamilies("reconcileDeployment", {
        attempt: pendingDeployment.attempt, requestRef: pendingDeployment.requestRef,
        rootId: selectedData.rootId, ownerId: selectedData.ownerId,
      });
      if (!result?.cleared) throw Error("Check the original supervisor and deployment receipt.");
      pendingDeployment = null;
      unconfirmedDeployment = "";
      setStatus("Deployment receipt matched. No new deployment was sent.");
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      busy = false;
      renderService();
    }
  }
  deploy.disabled = true;
  const identityKey = value => JSON.stringify([value?.authority || "sqlite", value?.transport || null, value?.workerPool || null, value?.writerEpoch || null, value?.ownerId || null]);
  const pendingKey = (data, target) => `${identityKey(data)}|${data.rootId}|${target}`;
  const pendingFor = rootId => trackingLimited || [...unresolved.values()].some(item => item.rootId === rootId);
  function markStale() {
    stale = true;
    for (const item of unresolved.values()) item.readyToConfirm = false;
  }
  function branchFor(data, target) {
    const agents = Array.isArray(data?.agents) ? data.agents : [];
    const byId = new Map(agents.filter(agent => typeof agent?.id === "string").map(agent => [agent.id, agent]));
    if (!byId.has(target)) return [];
    return agents.filter(agent => {
      let current = agent?.id, seen = new Set();
      while (current && !seen.has(current)) {
        if (current === target) return true;
        seen.add(current);
        current = byId.get(current)?.parent || null;
      }
      return false;
    });
  }
  function exactRevocation(data, pending) {
    if (!Array.isArray(data?.agents) || !pending || data?.rootId !== pending.rootId || identityKey(data) !== pending.identity) return false;
    const branch = branchFor(data, pending.target);
    const ids = (data.agents || []).map(agent => agent?.id).filter(Boolean);
    if (ids.length !== data.agents.length || new Set(ids).size !== ids.length || !pending.knownIds.length || !pending.knownIds?.every(id => branch.some(agent => agent.id === id))) return false;
    return branch.length > 0 && branch.every(agent => {
      return agent.state === "revoked" && agent.deploymentState === "stopped" &&
        agent.workerId === null && agent.remaining === 0;
    });
  }
  function unresolvedError(error) {
    return error?.code === "FAMILY_ACTION_UNRESOLVED" || error?.effectStatus === "unknown" || /revoke outcome is unresolved/i.test(String(error?.message || ""));
  }
  async function restoreUnresolved() {
    for (const pending of unresolved.values()) pending.readyToConfirm = false;
    try {
      const saved = await app.agentFamilies("familyRevokeState");
      for (const item of Array.isArray(saved?.rows) ? saved.rows : []) {
        if (!item || item.key !== `${item.identity}|${item.rootId}|${item.target}` || !Array.isArray(item.knownIds)) continue;
        const prior = unresolved.get(item.key);
        if (prior?.sending) continue;
        const knownIds = [...new Set([...(prior?.knownIds || []), ...item.knownIds])];
        track({ ...item, knownIds, readyToConfirm: false, sending: false });
      }
      if (saved?.trackingLimited) trackingLimited = true;
      if (saved?.warning) storageWarning = saved.warning;
    } catch (error) {
      storageWarning = "Could not restore interrupted family revoke state. Verify the owner receipts.";
      setStatus(storageWarning, true);
    }
  }
  function freshRevokeInspection(data, pending) {
    if (!data || stale || !pending?.readyToConfirm || identityKey(data) !== pending.identity) return false;
    if ((data.revision ?? null) !== (pending.inspectedRevision ?? null)) return false;
    const ids = (data.agents || []).map(agent => agent?.id).filter(Boolean).sort();
    return JSON.stringify(ids) === JSON.stringify([...(pending.inspectedIds || [])].sort());
  }
  async function reconcileUnresolved(pending) {
    if (!pending || pending.sending || busy || editing || changing || unresolved.get(pending.key) !== pending) return;
    busy = true;
    refreshSerial++;
    setStatus("Inspecting the owner service without retrying…");
    renderService();
    try {
      const data = await app.agentFamilies("snapshot", { rootId: pending.rootId });
      if (data?.rootId !== pending.rootId || identityKey(data) !== pending.identity || !Array.isArray(data.agents)) {
        throw Error("Owner or family identity changed. Verify the original service.");
      }
      stale = false;
      selected = pending.rootId;
      selectedData = data;
      if (data.trackingLimited) trackingLimited = true;
      storageWarning = data.familyRevokeWarning || "";
      if (exactRevocation(data, pending)) {
        if (unresolved.get(pending.key) === pending) unresolved.delete(pending.key);
        setStatus("Revocation confirmed for the exact branch under the pinned owner identity.");
      } else {
        const ids = data.agents.map(agent => agent?.id).filter(Boolean);
        const branch = branchFor(data, pending.target);
        const ready = ids.length === data.agents.length && new Set(ids).size === ids.length &&
          pending.knownIds.length > 0 && pending.knownIds.every(id => branch.some(agent => agent.id === id));
        pending.readyToConfirm = ready;
        pending.inspectedIdentity = identityKey(data);
        pending.inspectedRevision = data.revision ?? null;
        pending.inspectedIds = ids;
        setStatus("Revocation remains unresolved. Do not retry. Inspect the owner receipts and stop affected workers manually if needed.", true);
      }
      renderDetail(data);
    } catch (error) {
      markStale();
      setStatus("Revocation remains unresolved. Read-only reconciliation failed. " + error.message, true);
      if (selectedData) renderDetail(selectedData);
    } finally {
      busy = false;
      renderService();
      if (selectedData) renderDetail(selectedData);
    }
  }
  async function changeService(start) {
    if (changing || busy) return;
    changing = true;
    refreshSerial++;
    setStatus(start ? "Starting family supervisor…" : "Stopping family supervisor…");
    renderService();
    try {
      supervisor = await app.agentFamilies(start ? "supervisorStart" : "supervisorStop");
      canDeploy = false;
      supervisorInfo = selected = selectedData = null;
      editing = false;
      detail.replaceChildren();
      list.replaceChildren();
      setStatus("");
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      changing = false;
      renderService();
    }
    await refresh();
  }
  function setStatus(text, error = false) { status.textContent = text; status.className = error ? "status chat-error" : "status"; }
  function renderService() {
    service.replaceChildren();
    if (trackingLimited) service.append(make("p", "Revoke tracking is full. Some targets may be missing. Verify all owner receipts and restart Desktop before normal controls.", "chat-error"));
    else if (storageWarning) service.append(make("p", storageWarning, "chat-error"));
    else if (unresolved.size === MAX_WARNINGS) service.append(make("p", "All revoke records are in use. Record additional stops separately.", "chat-error"));
    for (const pending of unresolved.values()) {
      if (pending.sending) continue;
      const warning = make("div", "", "agent-family-alert");
      warning.append(make("strong", "Revoke outcome unresolved"), make("p", `Root ${esc(pending.rootId)} · target ${esc(pending.target)} · no automatic retry was made.`));
      warning.append(make("p", "Inspect the owner service and receipts. Stop affected workers manually if revocation cannot be confirmed. Only an exact revoked branch under the pinned identity clears this warning.", "muted"));
      warning.append(button("Read-only reconcile", () => reconcileUnresolved(pending), "btn"));
      service.append(warning);
    }
    if (unconfirmedDeployment) {
      const warning = make("div", "", "agent-family-alert");
      warning.append(make("strong", "Deployment unconfirmed"),
        make("p", "Request " + unconfirmedDeployment),
        make("p", pendingDeployment?.error || "Do not resubmit. Inspect the original supervisor and compare the request reference, owner and deployment receipt. This warning survives restart."));
      if (pendingDeployment?.workerPool) warning.append(make("p", "Original pool " + pendingDeployment.workerPool + " · writer " + (pendingDeployment.writerEpoch || "unfenced")));
      const dismiss = button("I checked the owner receipts", acknowledgeDeployment);
      dismiss.disabled = busy || changing || stale || !supervisor?.active || pendingDeployment?.busy ||
        !pendingDeployment?.attempt || pendingDeployment.mode !== supervisor.mode ||
        selectedData?.requestRef !== pendingDeployment.requestRef || selectedData?.rootId !== selected;
      warning.append(dismiss);
      if (pendingDeployment?.attempt) {
        const review = button("Review a missing receipt…", reviewDeployment);
        review.disabled = busy || changing || pendingDeployment.busy || !supervisor?.active || pendingDeployment.mode !== supervisor.mode;
        warning.append(review);
      }
      service.append(warning);
    }
    if (!supervisor) return;
    const state = supervisor.state || (supervisor.active ? "running" : "stopped");
    service.append(make("h2", "Family supervisor"), make("p", `${supervisor.mode || "unknown"} · ${state}`, "muted"));
    if (supervisorInfo) {
      const age = supervisorInfo.observedAt && Number.isFinite(Date.parse(supervisorInfo.observedAt)) ? Math.max(0, Math.floor((Date.now() - Date.parse(supervisorInfo.observedAt)) / 1000)) : null;
      service.append(make("p", `${supervisorInfo.authority || "legacy"} · ${supervisorInfo.transport === "mtls" ? "worker mTLS" : supervisorInfo.transport || "unknown"} · pool ${supervisorInfo.workerPool || "unknown"}`, "muted"));
      if (supervisorInfo.authority === "postgresql") {
        const epoch = supervisorInfo.writerEpoch;
        service.append(make("p", epoch ? "Writer epoch · " + epoch : "No independent writer fence reported", "muted"));
      }
      service.append(make("p", `Workers ${supervisorInfo.activeWorkers ?? "?"}/${supervisorInfo.maxWorkers ?? "?"} · families ${supervisorInfo.families ?? "?"} · unavailable ${supervisorInfo.unavailable ?? "?"}`, "muted"));
      service.append(make("p", `Observed ${age === null ? "unknown" : age + "s ago"} · ${supervisorInfo.accepting ? "accepting" : "not accepting"}`, "muted"));
    }
    if (supervisor.lastError) service.append(make("p", supervisor.lastError, "chat-error"));
    const actions = make("div", "", "row");
    if (supervisor.runtimeConfigured && !supervisor.active)
      actions.append(button("Start local supervisor", () => changeService(true), "btn primary"));
    if (supervisor.active && supervisor.mode === "local")
      actions.append(button("Stop local supervisor", () => changeService(false), "btn danger"));
    for (const action of actions.children) action.disabled = changing || busy;
    service.append(actions);
    deploy.disabled = !supervisor.active || !canDeploy || changing || busy || editing || !!unconfirmedDeployment;
  }
  function mandateFromForm(form) {
    const sources = {};
    const rawSources = form.elements.sources.value;
    if (rawSources.length > 65536) throw Error("Sources are limited to 65536 characters.");
    const lines = rawSources.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    if (lines.length > 8 || lines.some(value => value.length > 8192)) throw Error("Use at most eight sources of 8192 characters each.");
    if (form.elements.objective.value === "sum" && lines.some(value => !/^(?:0|-?[1-9][0-9]{0,8})$/.test(value))) throw Error("Sum sources must be signed base-10 integers without separators.");
    lines.forEach((value, index) => { sources[`source${index + 1}`] = value; });
    if (!Object.keys(sources).length) throw Error("Enter at least one source.");
    const postgres = supervisorInfo?.authority === "postgresql";
    const model = form.elements.model.value === "extract" ? "extract" : form.elements.ollamaModel.value.trim();
    if (form.elements.objective.value === "sum" && model !== "extract") throw Error("Choose extract for an integer total.");
    if (!model) throw Error("Enter a local Ollama model identifier.");
    const tools = ["read", "finish"];
    if (form.elements.allowDelegation.checked) tools.push("spawn", "manage");
    if (postgres && (model !== "extract" || !form.elements.remoteWorkerDataConsent?.checked)) throw Error("PostgreSQL deployment requires extract and explicit remote-worker data consent.");
    const mandate = { approved: true, model, goal: form.elements.goal.value.trim(), tools, sources, dailyUnits: Number(form.elements.dailyUnits.value), maxDepth: 2, maxChildren: 4, ttlSeconds: 86400, reviewSpawns: form.elements.reviewSpawns.checked, requiredTerms: [], maxDailyCostMicros: 0, turnCostMicros: 0, ...(postgres ? { workerPlacement: "attached", workerDataConsent: true } : {}) };
    if (form.elements.objective.value === "sum") mandate.objective = "sum";
    if (!mandate.goal) throw Error("Enter a family goal.");
    return mandate;
  }
  function openDeployment() {
    if (busy || changing || editing || !canDeploy || unconfirmedDeployment) return;
    refreshSerial++;
    editing = true;
    renderService();
    let previous, requestId;
    const form = make("form", "", "panel stack agent-family-form");
    form.append(make("h2", "Deploy a governed family"), make("p", "The Desktop main process previews this exact mandate and asks for native confirmation before creating it.", "muted"));
    const field = (label, input) => { const wrap = make("label", "", "field"); wrap.append(make("span", label), input); return wrap; };
    const goal = make("input"); goal.name = "goal"; goal.required = true; goal.maxLength = 800; goal.placeholder = "What should this family accomplish?";
    const postgres = supervisorInfo?.authority === "postgresql";
    const model = make("select"); model.name = "model"; model.append(new Option("Verified extract", "extract")); if (!postgres) model.append(new Option("Local Ollama", "ollama"));
    const ollamaModel = make("input"); ollamaModel.name = "ollamaModel"; ollamaModel.value = "llama3.2"; ollamaModel.placeholder = "Ollama model identifier";
    const objective = make("select"); objective.name = "objective"; objective.append(new Option("Normal extraction", "extract"), new Option("Verified integer sum", "sum"));
    const dailyUnits = make("input"); dailyUnits.type = "number"; dailyUnits.name = "dailyUnits"; dailyUnits.min = "1"; dailyUnits.max = "200"; dailyUnits.value = "40";
    const sources = make("textarea"); sources.name = "sources"; sources.required = true; sources.maxLength = 65536; sources.rows = 4; sources.placeholder = "One source per line";
    const reviewSpawns = make("input"); reviewSpawns.type = "checkbox"; reviewSpawns.name = "reviewSpawns"; reviewSpawns.checked = true;
    const allowDelegation = make("input"); allowDelegation.type = "checkbox"; allowDelegation.name = "allowDelegation"; allowDelegation.checked = false;
    if (postgres) ollamaModel.disabled = true;
    form.append(field("Goal", goal), field("Model", model), field("Ollama model identifier", ollamaModel), field("Objective", objective), field("Daily units", dailyUnits), field("Sources", sources), field("Allow spawn/manage delegation", allowDelegation), field("Require approval for child spawns", reviewSpawns));
    if (postgres) {
      const consent = make("input"); consent.type = "checkbox"; consent.name = "remoteWorkerDataConsent";
      form.append(field("I consent to this family sharing its submitted source data, goals, turn history and child reports with the displayed remote worker pool", consent));
    }
    const actions = make("div", "", "row");
    const submit = button("Preview and deploy", () => form.requestSubmit(), "btn primary");
    const cancel = button("Cancel", () => {
      editing = false;
      renderService();
      renderDetail(selectedData);
    });
    actions.append(submit, cancel);
    form.append(actions);
    detail.replaceChildren(form);
    goal.focus();
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (busy || !editing || !canDeploy || unconfirmedDeployment || !form.isConnected) return;
      busy = true;
      renderService();
      try {
        const mandate = mandateFromForm(form);
        const body = JSON.stringify(mandate);
        if (body !== previous) {
          requestId = "desktop-" + Array.from(crypto.getRandomValues(new Uint8Array(16)),
            n => n.toString(16).padStart(2, "0")).join("");
          previous = body;
        }
        for (const el of form.elements) el.disabled = true;
        const result = await app.agentFamilies("deploy", { mandate: { ...mandate, requestId } });
        if (result?.cancelled) setStatus("Deployment canceled.");
        else {
          editing = false;
          selected = result.rootId;
          selectedData = null;
          detail.replaceChildren();
          let recorded = true;
          if (result.deploymentAttempt) {
            try {
              recorded = (await app.agentFamilies("deploymentReceived", { attempt: result.deploymentAttempt, rootId: result.rootId }))?.cleared === true;
            } catch { recorded = false; }
          }
          if (recorded) setStatus(`Deployment accepted · ${result.rootId}`);
          else setStatus("Deployment accepted. Inspect the owner receipt to clear the recovery record.", true);
        }
      } catch (error) {
        const lost = /^Unconfirmed family deployment\. Request (sha256:[a-f0-9]{64}|unavailable)$/.exec(error.message);
        if (lost) {
          unconfirmedDeployment = lost[1];
          editing = false;
          selected = selectedData = null;
          detail.replaceChildren();
          setStatus("The deployment may have succeeded. Inspect the listed families before continuing.", true);
        } else setStatus(error.message, true);
      } finally {
        busy = false;
        for (const el of form.elements) el.disabled = false;
        ollamaModel.disabled = postgres;
        renderService();
      }
      if (!editing) await refresh();
    });
  }
  function renderDetail(data) {
    const openStates = [...detail.querySelectorAll?.("details") || []].map(node => node.open);
    const focusedControl = detail.ownerDocument?.activeElement?.dataset?.familyControl || "";
    detail.replaceChildren();
    if (!data) { detail.append(make("h2", "Select a family"), make("p", "The owner token is used only by the Desktop main process for loopback requests.", "muted")); return; }
    if (stale) detail.append(make("p", "Last known state. Inspect again before making changes.", "agent-family-alert"));
    const pending = (data.agents || []).filter(agent => agent.pending).length;
    const suspended = (data.agents || []).filter(agent => agent.suspended).length;
    detail.append(make("h2", `Family ${esc(data.rootId)}`), make("p", `Owner ${esc(data.ownerId)} · expires ${esc(data.expires || "unknown")}`, "muted"));
    if (/^sha256:[a-f0-9]{64}$/.test(data.requestRef)) detail.append(make("p", "Request reference · " + data.requestRef, "muted"));
    if (data.authority) detail.append(make("p", `${esc(data.authority)} · ${data.transport === "mtls" ? "worker mTLS" : esc(data.transport)} · worker pool ${esc(data.workerPool)} · observed ${esc(data.observedAt)} · revision ${esc(data.revision)}`, "muted"));
    detail.append(make("p", `Budget · daily limit ${data.dailyCostLimitMicros ?? "unknown"} micros · estimated ${data.estimatedCostMicros ?? "unknown"} micros`, "muted"));
    if (pending || suspended) detail.append(make("p", `Alerts · ${pending} pending approval${pending === 1 ? "" : "s"} · ${suspended} suspended agent${suspended === 1 ? "" : "s"}`, "agent-family-alert"));
    for (const alert of data.alerts || []) detail.append(make("p", `Alert · ${esc(alert.reason || alert.message || "review required")} · target ${esc(alert.target || "unknown")} · tool ${esc(alert.tool || "unknown")} · evidence ${esc(alert.evidence || "unknown")}`, "agent-family-alert"));
    const agents = make("div", "", "agent-family-agents");
    for (const agent of data.agents || []) {
      const card = make("article", "", "card stack agent-family-agent");
      card.style.marginInlineStart = `${Math.min(Number(agent.depth) || 0, 8) * 1.25}rem`;
      card.append(make("strong", `${esc(agent.state)} · depth ${agent.depth ?? "?"}`), make("p", `${esc(agent.id)}${agent.parent ? ` · parent ${agent.parent}` : " · root"}`, "muted"), make("p", esc(agent.goal || "No goal")));
      card.append(make("p", `Verification ${esc(agent.verification)} · scope ${esc(agent.verificationScope || "unknown")} · used ${agent.used ?? 0} · remaining ${agent.remaining ?? 0}`, "muted"));
      if (agent.alert) card.append(make("p", [agent.alert.category, agent.alert.reason, agent.alert.response].join(" · "), "agent-family-alert"));
      if (agent.deploymentId) card.append(make("p", [agent.deploymentId, agent.deploymentState, agent.nextRunAt].filter(Boolean).join(" · "), "muted"));
      if (agent.workerId) card.append(make("p", `Worker ${esc(agent.workerId)} · heartbeat due ${esc(agent.heartbeatDeadline || "unknown")}`, "muted"));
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
      const pendingRevoke = unresolved.get(pendingKey(data, agent.id));
      const rootHasUnresolved = pendingFor(data.rootId);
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
        b.dataset.familyControl = `${agent.id}:${command}`;
        const blocked = command === "revoke" ? pendingRevoke && !freshRevokeInspection(data, pendingRevoke) : stale || rootHasUnresolved;
        b.disabled = busy || !!blocked || !allowed(command);
        b.title = blocked ? (command === "revoke" ? "Inspect this branch and confirm before retrying revoke." : "Inspect the family and reconcile any unresolved revocation.") : b.disabled && !busy ? `Unavailable while agent is ${state || "unknown"}.` : "";
        actions.append(b);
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
    if (editing || changing) return false;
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
      stale = false;
      selectedData = data;
      if (data.trackingLimited) trackingLimited = true;
      if (data.familyRevokeWarning) { storageWarning = data.familyRevokeWarning; renderService(); }
      renderDetail(data);
      if (unconfirmedDeployment) renderService();
      if (!quiet) setStatus("");
      return true;
    } catch (e) {
      if (serial === refreshSerial) {
        markStale();
        renderDetail(selectedData);
        setStatus(e.message, true);
      }
      return false;
    }
  }
  async function control(rootId, target, action) {
    if (busy || editing || changing || selected !== rootId || selectedData?.rootId !== rootId) return;
    const key = pendingKey(selectedData, target);
    const prior = unresolved.get(key);
    if (action !== "revoke" && (stale || pendingFor(rootId))) return;
    if (action === "revoke" && prior && !freshRevokeInspection(selectedData, prior)) return;
    if (["revoke", "retire"].includes(action)) {
      const targetAgent = (selectedData?.agents || []).find(agent => agent.id === target);
      const descendants = (selectedData?.agents || []).filter(agent => {
        let parent = agent.parent;
        const seen = new Set();
        while (parent && !seen.has(parent)) {
          seen.add(parent);
          if (parent === target) return true;
          parent = (selectedData?.agents || []).find(candidate => candidate.id === parent)?.parent;
        }
        return false;
      });
      const targetLabel = String(targetAgent?.goal || target).slice(0, 240);
      const impact = [targetAgent ? `${targetAgent.id} (${targetAgent.state || "unknown"})` : target, ...descendants.slice(0, 32).map(agent => `${agent.id} (${agent.state || "unknown"})`)];
      if (descendants.length > 32) impact.push(`…and ${descendants.length - 32} more descendants`);
      if (!window.confirm(`${action} target ${targetLabel}?\n\nThis cascades to ${descendants.length} descendant${descendants.length === 1 ? "" : "s"}.\n${impact.join("\n")}`)) return;
    }
    busy = true;
    renderService();
    refreshSerial++;
    for (const button of detail.querySelectorAll("button")) button.disabled = true;
    setStatus(`${action} requested…`);
    // Capture before the first await. Inspecting a different family while this
    // command is pending must not change which branch we verify.
    const intent = action === "revoke" ? {
      key, rootId, target, identity: identityKey(selectedData), sending: true,
      knownIds: [...new Set([...(prior?.knownIds || []), ...branchFor(selectedData, target).map(agent => agent.id)])],
    } : null;
    if (intent) track(intent);
    let message, failed = false, result;
    try {
      const expectedRevision = selectedData?.authority === "postgresql" && action !== "revoke" ? selectedData.revision : undefined;
      const writer = expectedRevision === undefined ? undefined : selectedData.writerEpoch;
      result = await app.agentFamilies("control", { rootId, target, action,
        ...(intent ? { familyIntent: intent } : {}),
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        ...(writer ? { expectedWriter: writer } : {}) });
      if (intent) {
        if (result?.trackingLimited) trackingLimited = true;
        storageWarning = result?.familyRevokeWarning || "";
        if (!exactRevocation(result, intent)) {
          failed = true;
          message = "Revocation remains unresolved. Inspect the owner receipts.";
        } else {
          if (unresolved.get(key) === intent) unresolved.delete(key);
          message = "Revocation confirmed for the exact branch under the pinned owner identity.";
        }
      } else message = result?.reason || result?.message || `${action} completed.`;
    } catch (e) {
      message = e.message === "stale_revision" ? "The family changed. Review the latest state before trying again." : e.message;
      failed = true;
      if (intent && /tracking is full/i.test(String(e.message || ""))) trackingLimited = true;
      if (intent && /memory-only/i.test(String(e.message || ""))) storageWarning = "The profile could not save all warnings. Memory-only warnings are lost on restart. Verify owner receipts before closing Desktop.";
      if (intent && unresolvedError(e)) message = "Revocation remains unresolved. Inspect the owner receipts.";
    } finally {
      if (intent) intent.sending = false;
      busy = false;
      renderService();
    }
    if (selected !== rootId) {
      if (selectedData?.rootId === selected) renderDetail(selectedData);
      return;
    }
    if (intent) {
      if (!failed) { selectedData = result; stale = false; }
      else markStale();
      renderDetail(selectedData);
      setStatus(message, failed);
      return;
    }
    if (await select(rootId, true)) setStatus(message, failed);
  }
  async function refresh() {
    if (refreshing || busy || changing) return;
    refreshing = true;
    const serial = refreshSerial;
    try {
      const info = await app.agentFamilies("supervisorStatus").catch(() => null);
      if (serial !== refreshSerial || changing || busy) return;
      if (info) {
        supervisor = info;
        if (Object.hasOwn(info, "pendingDeployment")) {
          pendingDeployment = info.pendingDeployment;
          unconfirmedDeployment = pendingDeployment?.requestRef || (pendingDeployment ? "unavailable" : "");
          if (unconfirmedDeployment && editing) {
            editing = false;
            detail.replaceChildren();
          }
          renderService();
        }
      }
      if (info && !info.active) {
        supervisorInfo = null;
        canDeploy = false;
        list.replaceChildren();
        if (!editing) detail.replaceChildren();
        renderService();
        return;
      }
      const data = await app.agentFamilies("list");
      if (serial !== refreshSerial || changing || busy) return;
      supervisorInfo = data.supervisor || null;
      canDeploy = !!info?.active && !!supervisorInfo?.accepting;
      renderService();
      list.replaceChildren();
      for (const family of data.families || []) {
        const card = make("article", "", "card agent-family-row"); card.append(make("strong", esc(family.goal || family.rootId)), make("span", `${esc(family.state)} · ${esc(family.rootId)}`, "muted"));
        card.append(button("Inspect", () => select(family.rootId))); list.append(card);
      }
      if (!list.childElementCount) list.append(make("p", "No governed families are available.", "muted"));
      if (!selected && !editing) renderDetail(null);
      else if (!editing && !pendingFor(selected)) await select(selected, true);
    } catch (e) {
      if (serial !== refreshSerial) return;
      markStale();
      setStatus(e.message, true);
      canDeploy = false;
      renderService();
      deploy.disabled = true;
      if (!editing) renderDetail(selectedData);
    } finally { refreshing = false; }
  }
  await restoreUnresolved();
  await refresh();
  const timer = setInterval(() => { if (!page.isConnected) clearInterval(timer); else refresh().catch(() => {}); }, 5000);
  return () => clearInterval(timer);
}
