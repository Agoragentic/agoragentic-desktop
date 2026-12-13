import {runControls} from "./run-details.js";
// Source scans: bounded URL/search checks that run while Desktop is open and awake.
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const button = (text, cls, handler) => {
  const node = el("button", cls, text);
  node.type = "button";
  node.onclick = handler;
  return node;
};
const when = (value) => value ? new Date(value).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit", timeZoneName:"short" }) : "not recorded";
export function watchDeadline(original, initialDays, input, now = Date.now()) {
  const days = Number(input.trim());
  if (!Number.isInteger(days) || days < 0 || days > 365) throw Error("Choose 0 to 365 days.");
  // The form rounds remaining time up. Saving only the checkbox must never
  // turn a few remaining minutes into another full day.
  if (original && days === Number(initialDays)) return original;
  return days ? new Date(now + days * 86400000).toISOString() : null;
}
const statusText = (value) => String(value || "idle").replace(/[-_]/g, " ");
const endLabel = scan => scan.endReason === "first-verified-change" ? "Ended after first verified change" :
  scan.endReason === "time-limit" ? "Ended at its time limit" : scan.endAfterChange && scan.expiresAt ?
    "Ends after the first verified change or at its time limit" : scan.endAfterChange ?
      "Ends after the first verified change" : scan.expiresAt ? "Ends at its time limit" : "Runs until you pause it";

function sourceLabel(source) {
  return source?.kind === "url" ? source.url : "Search: " + (source?.query || "(empty)");
}

export async function mountScanSchedules(host, app) {
  if (typeof app.scans !== "function") return;
  const card = el("div", "settings-card scan-schedules-card");
  const status = el("p", "status");
  status.setAttribute("role", "status");
  host.append(card);
  let data = { scans: [], heartbeats: [], runtime: {} };
  let refreshing = false;
  const act = async (work) => {
    try { data = await work(); draw(); }
    catch (error) { status.textContent = error?.message || String(error); }
  };
  function draw() {
    card.replaceChildren(el("h3", "", "Source scans"), el("p", "muted", "Checks only the URLs and search queries you choose. Runs require Desktop to stay open and awake; the operating system may delay work during sleep."), status);
    const runtime = data.runtime || {};
    card.append(el("p", "muted", "Runtime · " + statusText(runtime.status) + " · last tick " + when(runtime.lastTickAt)));
    if (!data.scans?.length) card.append(el("p", "muted", "Nothing is scanning yet."));
    for (const scan of data.scans || []) {
      const row = el("div", "owner-memory-note" + (scan.enabled ? "" : " is-tentative"));
      const sourceNames = (scan.sources || []).map(sourceLabel).join(" · ");
      row.append(el("strong", "", scan.prompt || "Untitled scan"));
      row.append(el("p", "muted", (scan.ended ? "Ended" : scan.enabled ? "Every " + scan.intervalMinutes + " minutes" : "Paused") +
        (scan.nextAt && scan.enabled ? " · next " + when(scan.nextAt) : "") +
        " · " + (sourceNames || "No sources")));
      row.append(el("p", "muted", endLabel(scan) + (scan.expiresAt && !scan.endReason ? " · " + when(scan.expiresAt) : "")));
      if (scan.lastRun) row.append(el("p", "muted", "Last run " + statusText(scan.lastRun.status) + " · " + when(scan.lastRun.completedAt || scan.lastRun.startedAt) +
        (scan.lastRun.error ? " · " + scan.lastRun.error : "")));
      if (scan.lastSuccessAt || scan.model) row.append(el("p", "muted", "Last success " + when(scan.lastSuccessAt) + " · destination chat · model " + (scan.model || "web source")));
      if (scan.coverage) row.append(el("p", "muted", "Coverage " + scan.coverage.checked + "/" + scan.coverage.total + " sources checked" + (scan.coverage.failed ? " · " + scan.coverage.failed + " failed" : "")));
      if ((scan.history || []).length) {
        const details = el("details", "scan-history"); details.append(el("summary", "", "Run history (" + scan.history.length + ")"));
        for (const run of scan.history.slice(0, 5)) details.append(el("p", "muted", statusText(run.status) + " · " + when(run.completedAt || run.startedAt) + (run.coverage ? " · " + run.coverage.checked + "/" + run.coverage.total + " sources" : "") + (run.error ? " · " + run.error : "")));
        row.append(details);
      }
      const actions = el("div", "owner-memory-actions");
      runControls({actions,status,job:scan,scan:true,api:app.scans,refresh:()=>act(()=>app.scans("list"))});
      actions.append(
        ...(scan.endReason ? [] : [button(scan.enabled ? "Pause" : "Resume", "btn ghost", () => act(() => app.scans("setEnabled", { id: scan.id, enabled: !scan.enabled })))]),
        button("Remove", "btn ghost", () => act(() => app.scans("remove", { id: scan.id }))));
      if (!scan.endReason) {
        const limits = el("div", "scan-watch-limits");
        const change = el("label", "field", "End after first verified change");
        const changeBox = el("input"); changeBox.type = "checkbox"; changeBox.checked = scan.endAfterChange === true; change.append(changeBox);
        const originalExpiresAt = scan.expiresAt || null;
        const initialDays = originalExpiresAt ? String(Math.max(1, Math.ceil((Date.parse(originalExpiresAt) - Date.now()) / 86400000))) : "";
        const days = el("input"); days.type = "number"; days.min = "0"; days.max = "365"; days.step = "1"; days.value = initialDays; days.placeholder = "0 = no limit"; days.setAttribute("aria-label", "End after days");
        const save = button("Save watch limits", "btn ghost small", async () => {
          save.disabled = true;
          try {
            const expiresAt = watchDeadline(originalExpiresAt, initialDays, days.value);
            await app.scans("setLimits", { id: scan.id, expectedRevision: scan.revision, endAfterChange: changeBox.checked, expiresAt });
            await act(() => app.scans("list"));
          } catch (error) { status.textContent = error?.message || String(error); save.disabled = false; }
        });
        limits.append(change, el("label", "field", "End after days"), days, save); row.append(limits);
      }
      row.append(actions);
      row.dataset.scanId = scan.id;
      card.append(row);
    }
    if (data.heartbeats?.length) {
      card.append(el("h3", "", "Agent heartbeats"));
      card.append(el("p", "muted", "These heartbeats track the local scan scheduler. Model work appears in the chat's tool activity."));
      for (const heartbeat of data.heartbeats) {
        card.append(el("p", "muted", (heartbeat.name || heartbeat.agentId || "Agent") + " · " + statusText(heartbeat.status) +
          " · last tick " + when(heartbeat.lastTickAt) + " · last success " + when(heartbeat.lastSuccessAt) +
          " · next " + when(heartbeat.nextAt) + " · " + (heartbeat.scanCount || 0) + " scans"));
      }
    }
  }
  await act(() => app.scans("list"));
  const poll = setInterval(async () => {
    if (!card.isConnected) return clearInterval(poll);
    if (refreshing) return;
    refreshing = true;
    try {
      const next = await app.scans("list");
      if (!card.isConnected || JSON.stringify(next) === JSON.stringify(data)) return;
      const focused = document.activeElement;
      const scanId = focused?.closest?.("[data-scan-id]")?.dataset.scanId;
      const label = focused?.tagName === "BUTTON" ? focused.textContent : null;
      data = next; draw();
      if (scanId && label) [...card.querySelectorAll("[data-scan-id]")].find(row => row.dataset.scanId === scanId)?.querySelectorAll("button").forEach(node => { if (node.textContent === label) node.focus({ preventScroll: true }); });
    } catch { /* Keep the last observed state; stale heartbeats remain visible. */ }
    finally { refreshing = false; }
  }, 2000);
}
