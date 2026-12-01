// A room's team as a graph, after Linger's collaboration panel: the latest team plan's pattern, the lead in the middle,
// members around it, and arrows for who hands work to whom (a chain for draft and refine, candidates for the lead to
// judge in best of several, parts and a check otherwise). Select an agent to see its assignment and its links.
import { avatarElement } from "./avatar-gen.js";

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const SVG = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };

// Who sends to whom, by pattern.
export function teamEdges(team) {
  const lead = team.leadId, ids = (team.assignments || []).map((a) => a.agentId).filter((id) => id !== lead);
  const edges = [];
  if (team.pattern === "loop-until-done") {
    for (let i = 1; i < ids.length; i++) edges.push({ from: ids[i - 1], to: ids[i], kind: "handoff" });
    if (ids.length) edges.push({ from: ids.at(-1), to: lead, kind: "report" });
  } else {
    for (const id of ids) {
      if (team.checkerId && team.checkerId !== lead && id !== team.checkerId) edges.push({ from: id, to: team.checkerId, kind: "handoff" });
      edges.push({ from: id, to: lead, kind: "report" });
    }
  }
  return edges;
}

export function openTeamGraph(team) {
  const panel = el("dialog", "agent-panel team-graph-panel");
  panel.setAttribute("aria-label", "Room team");
  panel.addEventListener("close", () => panel.remove(), { once: true });
  panel.addEventListener("click", (e) => { if (e.target === panel) panel.close(); });
  const head = el("header", "team-graph-head");
  const close = el("button", "btn ghost icon", "✕"); close.type = "button"; close.setAttribute("aria-label", "Close"); close.onclick = () => panel.close();
  const words = el("div"); words.append(el("h2", "", "Room team"), el("p", "muted", team.patternLabel + " · led by " + team.leadName));
  head.append(words, close);
  panel.append(head);

  const people = [{ agentId: team.leadId, name: team.leadName, avatarSeed: team.assignments?.find((a) => a.agentId === team.leadId)?.avatarSeed ?? team.leadSeed ?? null, role: team.checkerId === team.leadId ? "Lead and checker" : "Lead", task: "Plans who does what" + (team.pattern === "tournament" ? ", judges the candidates" : "") + " and writes the final result." }];
  for (const a of team.assignments || []) if (a.agentId !== team.leadId) people.push({ ...a, role: team.checkerId === a.agentId ? "Checker" : team.pattern === "tournament" ? "Contender" : team.pattern === "loop-until-done" ? "Reviser" : "Specialist" });
  if (team.checkerId && !people.some((p) => p.agentId === team.checkerId)) people.push({ agentId: team.checkerId, name: team.checkerName, role: "Checker", task: "Checks the parts before the lead combines them." });

  // Layout: lead in the centre, members on a circle around it.
  const W = 400, H = 300, cx = W / 2, cy = H / 2, R = Math.min(115, 70 + people.length * 10);
  const pos = new Map([[team.leadId, [cx, cy]]]);
  // Two members sit left and right of the lead (so no arrow crosses a name); three or more go round from the top.
  people.slice(1).forEach((p, i, arr) => { const t = (arr.length === 2 ? Math.PI : -Math.PI / 2) + (i * 2 * Math.PI) / Math.max(1, arr.length); pos.set(p.agentId, [cx + R * Math.cos(t), cy + R * Math.sin(t)]); });
  const graph = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "team-graph", role: "img", "aria-label": "Who hands work to whom" });
  const defs = svg("defs");
  for (const kind of ["handoff", "report"]) { const m = svg("marker", { id: "tg-" + kind, viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" }); m.append(svg("path", { d: "M0,0 L10,5 L0,10 z", class: "tg-arrow-" + kind })); defs.append(m); }
  graph.append(defs);
  const edges = teamEdges(team);
  for (const e of edges) {
    const [x1, y1] = pos.get(e.from) || [], [x2, y2] = pos.get(e.to) || [];
    if (x1 == null || x2 == null) continue;
    const dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy) || 1, pad = 30;
    graph.append(svg("line", { x1: x1 + (dx / d) * pad, y1: y1 + (dy / d) * pad, x2: x2 - (dx / d) * pad, y2: y2 - (dy / d) * pad, class: "tg-edge tg-" + e.kind, "marker-end": `url(#tg-${e.kind})`, "data-from": e.from, "data-to": e.to }));
  }
  const nodes = el("div", "team-graph-nodes");
  const detail = el("div", "team-graph-detail");
  function show(p) {
    nodes.querySelectorAll(".tg-node").forEach((n) => n.setAttribute("aria-pressed", String(n.dataset.id === p.agentId)));
    graph.querySelectorAll(".tg-edge").forEach((l) => l.classList.toggle("is-lit", l.dataset.from === p.agentId || l.dataset.to === p.agentId));
    const name = (id) => people.find((x) => x.agentId === id)?.name || "—";
    const from = [...new Set(edges.filter((e) => e.to === p.agentId).map((e) => name(e.from)))], to = [...new Set(edges.filter((e) => e.from === p.agentId).map((e) => name(e.to)))];
    detail.replaceChildren(el("strong", "", p.name + " · " + p.role), el("p", "", p.task || ""),
      el("p", "muted", "Receives from: " + (from.join(", ") || "none") + " · Sends to: " + (to.join(", ") || "none")));
  }
  for (const p of people) {
    const [x, y] = pos.get(p.agentId);
    const b = el("button", "tg-node" + (p.agentId === team.leadId ? " is-lead" : "")); b.type = "button"; b.dataset.id = p.agentId;
    b.style.left = (x / W) * 100 + "%"; b.style.top = (y / H) * 100 + "%";
    const face = el("span", "tg-face"); if (p.avatarSeed) face.append(avatarElement(p.avatarSeed, p.name)); else face.textContent = (p.name || "?")[0];
    b.append(face, el("span", "tg-name", p.name), el("span", "tg-role", p.role));
    b.setAttribute("aria-label", p.name + ", " + p.role);
    b.onclick = () => show(p);
    nodes.append(b);
  }
  const stage = el("div", "team-graph-stage"); stage.append(graph, nodes);
  const legend = el("p", "team-graph-legend muted");
  legend.append(el("span", "tg-key tg-key-handoff"), document.createTextNode(" hands work to   "), el("span", "tg-key tg-key-report"), document.createTextNode(" reports to"));
  panel.append(stage, legend, detail);
  if (team.deliverable?.length) panel.append(el("p", "team-plan-note", "The final result includes: " + team.deliverable.join(" · ")));
  document.body.append(panel);
  show(people[0]);
  panel.showModal();
}
