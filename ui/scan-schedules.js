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
const when = (value) => value ? new Date(value).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "not recorded";
const statusText = (value) => String(value || "idle").replace(/[-_]/g, " ");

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
      row.append(el("p", "muted", (scan.enabled ? "Every " + scan.intervalMinutes + " minutes" : "Paused") +
        (scan.nextAt && scan.enabled ? " · next " + when(scan.nextAt) : "") +
        " · " + (sourceNames || "No sources")));
      if (scan.lastRun) row.append(el("p", "muted", "Last run " + statusText(scan.lastRun.status) + " · " + when(scan.lastRun.completedAt || scan.lastRun.startedAt) +
        (scan.lastRun.error ? " · " + scan.lastRun.error : "")));
      const actions = el("div", "owner-memory-actions");
      const run = button("Run now", "btn ghost", async () => {
        run.disabled = true;
        try { await act(async () => { await app.scans("runNow", { id: scan.id }); return app.scans("list"); }); }
        finally { run.disabled = false; }
      });
      actions.append(run,
        button(scan.enabled ? "Pause" : "Resume", "btn ghost", () => act(() => app.scans("setEnabled", { id: scan.id, enabled: !scan.enabled }))),
        button("Remove", "btn ghost", () => act(() => app.scans("remove", { id: scan.id }))));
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
