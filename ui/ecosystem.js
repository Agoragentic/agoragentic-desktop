import {integrationDiscovery} from "./integration-discovery.js";
import {mountProjectContext} from "./project-context.js";
// Plain names for a check's kind, its time and its outcome.
const modeLabel = (m) => ({ "harness-core-official": "Harness evidence", "micro-ecf-official": "Micro ECF preview", "micro-ecf-preview": "Micro ECF preview", "risk-report": "Risk scan", "supplemental-local-risk-inspection": "Risk scan" })[m] || String(m || "Check").replace(/[-_]+/g, " ");
const when = (iso) => { const d = new Date(iso); return isNaN(d) ? String(iso || "") : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); };
const statusLabel = (st) => ({ passed: "Passed", failed: "Failed", blocked: "Blocked" })[st] || String(st || "");
export function mountEcosystem(root, app, integrationId) {
  let state = { runs: [], evidence: [], activity: [] };
  let busy = false;
  const esc = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char],
    );
  const risk = document.createElement("section");
  risk.className = "panel stack";
  function drawRisk() {
    const h = document.createElement("h2");
    h.textContent = "Risk Fork";
    const label = document.createElement("label");
    label.className = "field";
    label.textContent = "Operation to assess";
    const select = document.createElement("select");
    for (const [key, title] of Object.entries({
      read_file: "Read a local file",
      write_file: "Write a local file",
      publish: "Publish content",
      spend: "Make a payment",
      send_message: "Send a message",
    }))
      select.append(new Option(title, key));
    label.append(select);
    const check = document.createElement("button");
    check.dataset.integration = "risk-fork";
    check.className = "btn";
    check.textContent = "Classify proposed operation";
    const out = document.createElement("p");
    out.className = "status";
    out.setAttribute("role", "status");
    const display = (d) => {
      out.textContent =
        d.level +
        " · " +
        d.action +
        " · " +
        d.normalized_input.tool_name +
        " · decision " +
        d.decision_hash.slice(0, 20);
    };
    if (state.decisions?.[0]) display(state.decisions[0]);
    else
      out.textContent =
        "Assess an operation locally before deciding whether to run it.";
    check.onclick = async () => {
      check.disabled = true;
      try {
        display(
          await app.ecosystem("classifyRisk", { operation: select.value }),
        );
      } catch (e) {
        out.textContent = e.message;
      } finally {
        check.disabled = false;
      }
    };
    risk.replaceChildren(h, label, check, out);
    root.append(risk);
  }
  async function agentOsAction(kind, runId) {
    if (kind === "request" && !confirm("Record a hosted deployment request for this project on your Agoragentic account? It charges nothing; hosting is billed only after you authorize it on agoragentic.com.")) return;
    busy = true; agentOsError = ""; render();
    try {
      if (kind === "list") agentOsDeployments = await app.agentOs("deployments");
      else await app.agentOs(kind, { runId });
    } catch (e) { agentOsError = e.message; }
    busy = false; await refresh();
  }
  async function refresh() {
    agentOsLog = await app.agentOs("log").catch(() => []);
    state = await app.ecosystem("snapshot");
    render();
    drawRisk();
    const selector = new Map([
      ["risk-fork", '[data-integration="risk-fork"]'],
      ["micro-ecf", '[data-run="runPreview"]'],
      ["harness-core", '[data-run="runHarness"]'],
      ["premortem-golden-loop", '[data-run="runReleaseAudit"]'],
    ]).get(integrationId);
    if (selector) {
      root.querySelector(selector)?.focus();
      integrationId = null;
    }
  }
  async function call(action, payload) {
    busy = true;
    render();
    try {
      const result = await app.ecosystem(action, payload);
      if (result?.path) app.notify(`Exported to ${result.path}`);
      return result;
    } catch (error) {
      app.notify(error.message);
      return null;
    } finally {
      busy = false;
      await refresh();
    }
  }
  // Agent OS: the latest preview or request for a check, and your hosted deployments.
  let agentOsLog = [], agentOsDeployments = null, agentOsError = "";
  function agentOsNote(runId) {
    const last = agentOsLog.find((x) => x.runId === runId);
    if (!last) return "";
    const what = last.kind === "request" ? "Deployment requested" : "Agent OS preview";
    return `<div class="agentos-note"><strong>${esc(what)}: ${esc(last.status)}${last.ready === true ? " · ready" : last.ready === false ? " · not ready yet" : ""}</strong>${last.message ? `<div class="muted">${esc(last.message)}</div>` : ""}${last.blockers?.length ? `<ul>${last.blockers.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}${last.nextSteps?.length ? `<div class="muted">Next: ${last.nextSteps.map(esc).join(" · ")}</div>` : ""}</div>`;
  }
  function agentOsSection() {
    const list = agentOsDeployments === null ? "" : agentOsDeployments.length ? `<ul class="agentos-list">${agentOsDeployments.map((d) => `<li><strong>${esc(d.name)}</strong> <span class="muted">${esc(d.status || "")}${d.created ? " · " + esc(when(d.created)) : ""}</span></li>`).join("")}</ul>` : '<p class="muted">No hosted deployments yet.</p>';
    return `<section class="panel stack"><div class="section-title">Agent OS (hosted)</div><p class="muted">Run a checked project on Agoragentic's hosted Agent OS, so it keeps working when this PC is off. Preview is a free check on your account; Request hosted deployment records a request for review and charges nothing. Hosting is billed only after you authorize it on agoragentic.com. Uses your marketplace key from Settings → Account.</p><div class="row"><button class="btn" data-agentos="list" ${busy ? "disabled" : ""}>Show my deployments</button></div>${agentOsError ? `<p class="status">${esc(agentOsError)}</p>` : ""}${list}</section>`;
  }
  // Release readiness results: a verdict, what could sink it, the Golden Loop stages, and suggested fixes (not applied).
  function releaseAudits() {
    const list = state.releaseAudits || [];
    if (!list.length) return "";
    const verdict = { ready: "Ready to release", needs_fixes: "Needs fixes", blocked: "Blocked", needs_context: "Needs more context" };
    const stageName = (id) => String(id).replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
    return `<section class="panel stack"><div class="section-title">Release readiness</div>${list.map((a) => `<article class="card release-audit"><strong>${esc(a.folder)}</strong>
      <div class="muted">${esc(when(a.observedAt))} · <strong class="release-verdict is-${esc(a.status)}">${esc(verdict[a.status] || a.status)}</strong>${a.score != null ? ` · premortem score ${esc(a.score)}/100` : ""}</div>
      ${a.risks.length ? `<div class="release-block"><div class="release-label">What could sink it</div><ul>${a.risks.map((r) => `<li><span class="release-sev is-${esc(r.severity)}">${esc(r.severity)}</span> ${esc(r.title)}${r.evidence.length ? `<div class="muted small">${r.evidence.map(esc).join(" · ")}${r.more ? ` · and ${r.more} more` : ""}</div>` : ""}</li>`).join("")}</ul></div>` : ""}
      <div class="release-stages">${a.stages.map((st) => `<span class="release-stage is-${esc(st.status)}" title="${esc(st.status)}">${esc(stageName(st.id))}</span>`).join("")}</div>
      ${a.fixes.length ? `<div class="release-block"><div class="release-label">Suggested fixes (not applied)</div><ul>${a.fixes.map((x) => `<li>${esc(x.title)}${x.target ? ` <code>${esc(x.target)}</code>` : ""}</li>`).join("")}</ul></div>` : ""}
      <button class="btn" data-export-audit="${esc(a.id)}" ${busy ? "disabled" : ""}>Save as Markdown</button></article>`).join("")}</section>`;
  }
  function render() {
    root.innerHTML = `<div class="page-head"><div><div class="eyebrow">AGORAGENTIC ECOSYSTEM</div><h1>Check a project folder</h1><p class="muted">Pick a folder and Agoragentic's own checkers (Micro ECF and Harness Core) look over its agent setup on this computer. Nothing is uploaded and nothing is spent.</p></div><button class="btn" data-action="refresh" ${busy ? "disabled" : ""}>Refresh</button></div><section class="panel stack"><div class="section-title">Checks</div><div class="row"><button class="btn primary" data-run="runPreview" ${busy ? "disabled" : ""}>Preview with Micro ECF</button><button class="btn" data-run="runHarness" ${busy ? "disabled" : ""}>Collect Harness evidence</button><button class="btn" data-run="runRiskReport" ${busy ? "disabled" : ""}>Look for risks</button><button class="btn" data-run="runReleaseAudit" ${busy ? "disabled" : ""}>Check release readiness</button></div><p class="muted">Each check reads the text, JSON and YAML files in the folder you pick, makes sure nothing in them can spend money, and keeps fingerprints of the files rather than copies. Look for risks is an extra scan on this computer. Check release readiness runs the premortem golden loop: what could sink the release, and the fixes it suggests. It only reads the folder and never changes it.</p></section>${releaseAudits()}<section class="panel stack"><div class="section-title">Results</div><div class="list">${
      state.runs.length
        ? state.runs
            .slice()
            .reverse()
            .map(
              (run) =>
                `<article class="card"><strong>${esc(run.packet.agent_manifest.name)}</strong><div class="muted">${esc(modeLabel(run.mode))} · ${esc(when(run.observedAt))} · <strong>${esc(statusLabel(run.assessment?.status || run.proof.status))}</strong></div><div class="muted">${esc(run.project.files.length)} ${run.project.files.length === 1 ? "file" : "files"} checked · ${run.validation.valid ? "setup is valid" : "setup was blocked"}${run.assessment?.scanComplete === false ? " · incomplete scan (blocked)" : ""}${(run.assessment?.supplementalClear ?? run.proof.checks.supplemental_trap_scan_clear) ? " · no risks found" : " · risks found"}</div><div class="muted small">${esc([run.implementation?.microEcf, run.implementation?.harnessCore].filter(Boolean).join(" · "))}</div><div class="row"><button class="btn" data-export="${esc(run.id)}" ${busy ? "disabled" : ""}>Save as Markdown</button>${run.packet?.agent_os_preview_request ? `<button class="btn" data-agentos="preview" data-run-id="${esc(run.id)}" ${busy ? "disabled" : ""}>Preview on Agent OS</button><button class="btn" data-agentos="request" data-run-id="${esc(run.id)}" ${busy ? "disabled" : ""}>Request hosted deployment</button>` : ""}</div>${agentOsNote(run.id)}</article>`,
            )
            .join("")
        : '<p class="muted">No results yet. Run a check above.</p>'
    }</div></section>${agentOsSection()}`;
    root.append(integrationDiscovery(app));
    void mountProjectContext(root, app).catch(() => {});
  }
  root.addEventListener("click", (event) => {
    if (busy) return;
    const run = event.target.closest("[data-run]")?.dataset.run;
    const exportId = event.target.closest("[data-export]")?.dataset.export;
    if (run) return call(run);
    if (exportId) return call("exportEvidence", { runId: exportId });
    const os = event.target.closest("[data-agentos]");
    if (os) return agentOsAction(os.dataset.agentos, os.dataset.runId);
    const auditId = event.target.closest("[data-export-audit]")?.dataset.exportAudit;
    if (auditId) return call("exportReleaseAudit", { auditId });
    if (event.target.closest("[data-action=refresh]")) return refresh();
  });
  refresh().catch((e) => app.notify(e.message));
  return { refresh };
}
