"use strict";
const intervals = { daily: 86400000, weekly: 604800000 };
function createRoutines({ getState, updateState, clock = Date.now }) {
  const initial = () => ({ cadence: "manual", next: null, reports: [] });
  function makeReport(state, now) {
    const w = state.workspace || {};
    const open = (w.tasks || []).filter((t) => t.status !== "done"),
      handoffs = (w.handoffs || []).filter((h) => h.status !== "done");
    const projects = new Map((w.projects || []).map((p) => [p.id, p.name]));
    return {
      at: new Date(now).toISOString(),
      openTasks: open.length,
      blocked: open.filter((t) => t.status === "blocked").length,
      handoffCount: handoffs.length,
      items: [
        ...open
          .slice(0, 12)
          .map((t) => ({
            kind: "Task",
            id: t.id,
            title: t.title,
            status: t.status,
            project: projects.get(t.projectId),
          })),
        ...handoffs
          .slice(0, 8)
          .map((h) => ({
            kind: "Handoff",
            id: h.id,
            title: h.title,
            status: h.status,
            project: projects.get(h.projectId),
          })),
      ],
    };
  }
  function append(s, now) {
    const r = (s.routines ??= initial());
    const report = makeReport(s, now);
    r.reports.unshift(report);
    r.reports = r.reports.slice(0, 24);
    if (intervals[r.cadence]) r.next = now + intervals[r.cadence];
    return report;
  }
  function tick() {
    const now = clock(),
      r = getState().routines;
    if (r && intervals[r.cadence] && Number.isFinite(r.next) && now >= r.next)
      updateState((s) => append(s, now));
  }
  function rpc(action, p = {}) {
    if (action === "snapshot") {
      tick();
      return getState().routines || initial();
    }
    if (action === "run") return updateState((s) => append(s, clock()));
    if (action === "schedule") {
      if (p.cadence !== "manual" && !Object.hasOwn(intervals, p.cadence))
        throw Error("Choose a supported brief schedule.");
      return updateState((s) => {
        const r = (s.routines ??= initial());
        r.cadence = p.cadence;
        r.next = intervals[p.cadence] ? clock() + intervals[p.cadence] : null;
        return r;
      });
    }
    throw Error("Unknown routine action.");
  }
  return { rpc, tick };
}
module.exports = { createRoutines };
