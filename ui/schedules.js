import {runControls, runModelLabel} from "./run-details.js";
// Settings → Schedules (Nod): what runs on its own, from chat. Run now, pause, remove, the projected monthly cost, and
// ideas drawn from requests you've made on several days.
import { mountScanSchedules } from "./scan-schedules.js";
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const btn = (text, cls, run) => { const b = el("button", cls, text); b.type = "button"; b.onclick = run; return b; };

export async function mountSchedules(host, app) {
  if (typeof app.schedules !== "function") { host.append(el("p", "muted", "Schedules are unavailable here.")); return; }
  const card = el("div", "settings-card schedules-card");
  const status = el("p", "status"); status.setAttribute("role", "status");
  host.append(card);
  let data;
  const act = async (fn) => { try { data = await fn(); draw(); } catch (e) { status.textContent = e.message; } };
  function draw() {
    card.replaceChildren(el("p", "muted", "Say “… every weekday at 8” in any chat, or press Schedule it under a check, and it runs on its own in that chat. A scheduled run isn't counted as your request, so anything set to ask first still asks you."), status);
    if (!data.schedules.length) card.append(el("p", "muted", "Nothing is scheduled."));
    for (const s of data.schedules) {
      const row = el("div", "owner-memory-note" + (s.enabled ? "" : " is-tentative"));
      row.append(el("strong", "", s.prompt), el("p", "muted", s.label + (s.enabled && s.nextAt ? " · next " + new Date(s.nextAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit", timeZoneName:"short" }) : s.enabled ? "" : " · paused") +
        " · " + (s.cost.perMonth ? "about $" + s.cost.perMonth.toFixed(2) + " a month" : s.cost.runsPerMonth + " runs a month · price not estimated") +
        (s.pauseReason ? " · " + s.pauseReason : "") +
        (s.lastRun ? " · last run " + s.lastRun.result + (s.lastRun.error ? ": " + s.lastRun.error : "") : "")));
      if (s.lastSuccessAt || s.model || s.destination) {
        row.append(el("p", "muted", "Last success " + (s.lastSuccessAt ? new Date(s.lastSuccessAt).toLocaleString() : "not recorded") + " · destination chat"));
        const latest = s.lastRun ? runModelLabel(s.lastRun) : s.model;
        if (latest) row.append(el("p", "muted", "Last attempted model · " + latest));
      }
      if ((s.history || []).length) {
        const details = el("details", "schedule-history"); details.append(el("summary", "", "Run history (" + s.history.length + ")"));
        for (const run of s.history.slice(0, 5)) {
          const model = runModelLabel(run);
          const at = run.finishedAt || run.at;
          const time = at && Number.isFinite(+new Date(at)) ? new Date(at).toLocaleString() : "Time not recorded";
          details.append(el("p", "muted", [run.result || "unknown", time,
            run.coverage && run.coverage.completed + "/" + run.coverage.total + " tool results", model, run.error]
            .filter(Boolean).join(" · ")));
        }
        row.append(details);
      }
      const actions = el("div", "owner-memory-actions");
      runControls({actions,status,job:s,scan:false,api:app.schedules,refresh:()=>act(()=>app.schedules("list"))});
      actions.append(
        btn("Open chat", "btn ghost", () => app.openChat?.(s.conversationId)),
        btn(s.enabled ? "Pause" : "Resume", "btn ghost", () => act(() => app.schedules("setEnabled", { id: s.id, enabled: !s.enabled }))),
        btn("Remove", "btn ghost", () => act(() => app.schedules("remove", { id: s.id }))));
      row.append(actions);
      card.append(row);
    }
    if (data.ideas.length) {
      card.append(el("h3", "", "Ideas from your requests"));
      for (const i of data.ideas) {
        const row = el("div", "owner-memory-note is-tentative");
        row.append(el("p", "", "You asked “" + i.prompt + "” on " + i.days + " different days. Do it " + i.suggestion + "?"),
          btn("Schedule it", "btn primary", () => act(async () => { await app.schedules("create", { conversationId: i.conversationId, prompt: i.prompt, kind: "weekdays", hour: 8, minute: 0 }); return app.schedules("list"); })));
        card.append(row);
      }
    }
  }
  await act(() => app.schedules("list"));
  await mountScanSchedules(host, app);
}
