// Agents: the user's personal agents. Each has its own instructions, memory, tools, custom connectors and
// conversation. Prime, the primary agent, always exists and checks in once a day.
import { avatarElement, newSeed, nextSeed, avatarSpecies } from "./avatar-gen.js";
import { openModelPicker, chatModelLabel } from "./model-picker.js";
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const button = (text, run, cls = "btn") => {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = run;
  return b;
};
const hourLabel = (h) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" });
function hourSelect(value, label) {
  const s = el("select");
  s.setAttribute("aria-label", label);
  for (let h = 0; h < 24; h++) { const o = el("option", "", hourLabel(h)); o.value = String(h); s.append(o); }
  s.value = String(value ?? 9);
  return s;
}
function ago(iso) {
  if (!iso) return "never";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return m + " min ago";
  if (m < 1440) return Math.round(m / 60) + " h ago";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
const plural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);

export function agentSummaryParts(agent) {
  const bits = [agent.memory?.length ? plural(agent.memory.length, "memory", "memories") : "No memories yet", plural(agent.tools?.length || 0, "tool")];
  if (agent.connectors?.length) bits.push(plural(agent.connectors.length, "connector"));
  if (agent.task?.enabled) bits.push("daily at " + hourLabel(agent.task.hour));
  return bits;
}
export const agentSummary = (agent) => agentSummaryParts(agent).join(" · ");

export async function mountAgents(root, app) {
  root.classList.add("agents-page");
  const status = el("p", "agents-status");
  status.setAttribute("role", "status");
  let snap;
  const run = async (work, done) => {
    status.textContent = "";
    try { const out = await work(); if (done) status.textContent = done; return out; }
    catch (e) { status.textContent = e.message; app.notify?.(e.message); }
  };

  async function render(editId) {
    snap = await app.personalAgents("snapshot");
    root.replaceChildren();
    const head = el("header", "agents-head");
    const titles = el("div");
    titles.append(el("h1", "", "Agents"), el("p", "muted", "Each agent has its own instructions, memory, tools and connectors, and its own conversation. Prime keeps track of the others and checks in with you every day."));
    head.append(titles, button("New agent", () => render("new"), "btn primary"));
    root.append(head, status);

    const prime = snap.agents.find((a) => a.primary);
    const checkin = el("section", "agents-checkin");
    const on = el("input"); on.type = "checkbox"; on.checked = snap.checkIn?.enabled !== false; on.id = "agents-checkin-on";
    const onLabel = el("label", "agents-inline"); onLabel.htmlFor = on.id; onLabel.append(on, document.createTextNode(" Daily check-in from Prime at"));
    const hour = hourSelect(snap.checkIn?.hour ?? 9, "Check-in time");
    const save = () => run(() => app.personalAgents("setCheckIn", { enabled: on.checked, hour: Number(hour.value) }), "Check-in saved.");
    on.onchange = save; hour.onchange = save;
    const row = el("div", "agents-checkin-row");
    row.append(onLabel, hour, button("Check in now", async () => {
      const out = await run(() => app.personalAgents("checkIn"));
      if (out?.conversationId) app.openChat(out.conversationId);
    }));
    checkin.append(el("h2", "", "Prime's check-in"), el("p", "muted", "Prime tells you what needs your approval, what each agent did and what finished. Last check-in: " + ago(snap.lastCheckIn) + ". Quiet hours from Settings → Desktop apply."), row);
    root.append(checkin);

    if (editId) root.append(editor(editId === "new" ? null : snap.agents.find((a) => a.id === editId)));

    const grid = el("div", "agents-grid");
    for (const a of [prime, ...snap.agents.filter((x) => !x.primary)]) {
      const card = el("article", "agent-card" + (a.primary ? " is-primary" : ""));
      card.dataset.agentId = a.id;
      const top = el("div", "agent-card-top");
      const avatar = el("span", "agent-emoji");
      avatar.setAttribute("aria-hidden", "true");
      if (a.avatarSeed) avatar.append(avatarElement(a.avatarSeed, a.name)); else avatar.textContent = a.emoji || a.name[0];
      const name = el("div", "agent-card-name");
      name.append(el("strong", "", a.name), el("span", "muted", a.role || (a.primary ? "Your primary agent" : "Personal agent")));
      top.append(avatar, name);
      if (a.primary) top.append(el("span", "agent-badge", "Primary"));
      card.append(top);
      const about = a.primary ? "Keeps track of your other agents, checks in with you every day and can hand work to them." : a.instructions;
    if (about) card.append(el("p", "agent-card-text", about));
      const meta = el("p", "agent-card-meta");
      [...agentSummaryParts(a), a.lastActive ? "active " + ago(a.lastActive) : "not used yet"].forEach((bit, i) => { if (i) meta.append(" · "); meta.append(el("span", "", bit)); });
      card.append(meta);
      // The agent's own model, changed here or from the chip in its chat (as Linger's Runtime settings).
      const modelLine = el("p", "agent-card-model");
      modelLine.append(el("span", "muted", "Model "), el("strong", "", a.model ? chatModelLabel(a.model) : "Default"));
      const change = button("Change", () => openModelPicker(app, { agent: { id: a.id, name: a.name, model: a.model || null }, onSaved: async () => { await app.refreshAgents?.(); render(); }, openSettings: () => app.go?.("models") }), "btn ghost small");
      modelLine.append(change);
      card.append(modelLine);
      const actions = el("div", "agent-card-actions");
      actions.append(button("Chat", async () => { const id = await run(() => app.personalAgents("open", { id: a.id })); if (id) app.openChat(id); }, "btn"),
        button("Edit", () => render(a.id)));
      if (a.task?.text) actions.append(button("Run task now", async () => { const out = await run(() => app.personalAgents("runTask", { id: a.id }), "Task started."); if (out?.conversationId) app.openChat(out.conversationId); }));
      if (!a.primary) actions.append(button("Remove", async () => {
        if (!confirm("Remove " + a.name + "? Its conversation stays in your history.")) return;
        await run(() => app.personalAgents("remove", { id: a.id }), a.name + " removed.");
        await render();
      }, "btn ghost"));
      card.append(actions);
      grid.append(card);
    }
    root.append(grid);
    // Agents made for rooms: they answer in their rooms; Make full agent gives one its own chat, tools and memory.
    if (snap.roomAgents?.length) {
      const sec = el("section", "agents-room-section");
      sec.append(el("h2", "", "Room agents"), el("p", "muted", "These agents answer in their rooms. Make one a full agent to give it its own chat, tools and memory; it keeps its rooms."));
      const roomGrid = el("div", "agents-grid");
      for (const r of snap.roomAgents) {
        const card = el("article", "agent-card is-room"); card.dataset.agentId = r.id;
        const top = el("div", "agent-card-top");
        const avatar = el("span", "agent-emoji"); avatar.setAttribute("aria-hidden", "true");
        if (r.avatarSeed) avatar.append(avatarElement(r.avatarSeed, r.name)); else avatar.textContent = r.name[0];
        const name = el("div", "agent-card-name"); name.append(el("strong", "", r.name), el("span", "muted", r.rooms.length ? "In " + r.rooms.join(", ") : "Not in a room yet"));
        top.append(avatar, name); card.append(top);
        if (r.goal) card.append(el("p", "agent-card-text", r.goal));
        const actions = el("div", "agent-card-actions");
        actions.append(button("Make full agent", async () => { if (await run(() => app.personalAgents("adopt", { id: r.id }), r.name + " is now a full agent.")) { await app.refreshAgents?.(); await render(r.id); } }, "btn"));
        card.append(actions); roomGrid.append(card);
      }
      sec.append(roomGrid); root.append(sec);
    }
  }

  const editor = (agent) => agentEditor(app, snap, agent, { run, done: (id) => render(id) });

  await render();
}

function agentEditor(app, snap, agent, { run, done }) {
  const form = el("form", "agent-editor");
  form.setAttribute("aria-label", agent ? "Edit " + agent.name : "New agent");
  form.append(el("h2", "", agent ? "Edit " + agent.name : "New agent"));
  const field = (label, input) => { const l = el("label", "agent-field"); l.append(el("span", "", label), input); form.append(l); return input; };
  const name = field("Name", Object.assign(el("input"), { value: agent?.name || "", maxLength: 40, required: true, placeholder: "Ops, Researcher, Inbox…" }));
  if (agent?.primary) name.disabled = true;
  // Look: a generated portrait; New look rolls another one.
  let seed = agent?.avatarSeed || newSeed();
  const look = el("div", "agent-look");
  const face = el("span", "agent-look-face");
  const kind = el("p", "muted", "");
  const drawFace = () => { face.replaceChildren(avatarElement(seed, "Preview of this agent's look")); kind.textContent = avatarSpecies(seed) + " · one of 100 animal agents. Select New look for another."; };
  drawFace();
  const again = button("New look", () => { seed = nextSeed(seed); drawFace(); });
  look.append(face, el("div", "", ""), again);
  look.children[1].append(el("strong", "", "Look"), kind);
  drawFace();
  form.append(look);
  const role = field("Role", Object.assign(el("input"), { value: agent?.role || "", maxLength: 80, placeholder: "Keeps releases on track" }));
  const instructions = field("Instructions", Object.assign(el("textarea"), { value: agent?.instructions || "", maxLength: 2000, rows: 4, placeholder: "How this agent should work, what it should focus on, what to avoid." }));

  const tools = el("fieldset", "agent-checks");
  tools.append(el("legend", "", "Built-in tools"));
  const chosenTools = new Set(agent ? agent.tools : ["knowledge.search", "knowledge.latest_brief", "workspace.snapshot", "web.search", "web.open"]);
  for (const [id, label] of Object.entries(snap.builtinTools)) {
    const c = el("input"); c.type = "checkbox"; c.value = id; c.checked = chosenTools.has(id);
    const l = el("label", "agents-inline"); l.append(c, document.createTextNode(" " + label)); tools.append(l);
  }
  form.append(tools);

  const conns = el("fieldset", "agent-checks");
  conns.append(el("legend", "", "Custom connectors this agent may use"));
  conns.append(el("p", "muted", "Local Prime shows a few tools directly and searches the rest. The saved defaults below can change with each request. Existing approvals still apply."));
  if (!snap.connectors.length) {
    const p = el("p", "muted", "No custom connectors yet. ");
    p.append(button("Add one in Connections", () => app.openConnections(), "btn link"));
    conns.append(p);
  }
  const chosenConns = new Set(agent?.connectors || []);
  const stats=agent?.id ? app.personalAgents("toolStatus",{id:agent.id}).catch(()=>null) : null;
  for (const c of snap.connectors) {
    const box = el("input"); box.type = "checkbox"; box.value = c.id; box.checked = chosenConns.has(c.id);
    const count=c.eligible ?? c.tools ?? 0;
    const line=el("label","agents-inline"), hint=el("span","muted");
    const draw=(status)=>{
      const info=[count+" eligible"];
      if(c.off) info.push(c.off+" off");
      if(c.unavailable) info.push(c.unavailable+" unavailable");
      if(box.checked && chosenConns.has(c.id) && status){
        const direct=status.direct.filter(id=>id===c.id).length;
        info.push(direct+" direct", Math.max(0,count-direct)+" via search");
      } else if (box.checked && !chosenConns.has(c.id)) info.push("after saving");
      hint.textContent=" ("+info.join(" · ")+")";
    };
    let loaded;
    draw(null); box.onchange=()=>draw(loaded);
    stats?.then(status=>{loaded=status; draw(loaded);});
    line.append(box,document.createTextNode(" "+c.name),hint);conns.append(line);
  }
  form.append(conns);

  const task = el("fieldset", "agent-task");
  task.append(el("legend", "", "Daily task (optional)"));
  const taskText = Object.assign(el("textarea"), { value: agent?.task?.text || "", rows: 2, maxLength: 600, placeholder: "Every morning, summarize new issues and draft a plan." });
  taskText.setAttribute("aria-label", "Daily task");
  const taskOn = el("input"); taskOn.type = "checkbox"; taskOn.checked = agent?.task ? agent.task.enabled !== false : true;
  const taskHour = hourSelect(agent?.task?.hour ?? 9, "Daily task time");
  const taskRow = el("div", "agents-checkin-row");
  const tl = el("label", "agents-inline"); tl.append(taskOn, document.createTextNode(" Run every day at"));
  taskRow.append(tl, taskHour);
  task.append(taskText, taskRow, el("p", "muted", "Tools set to Ask first still wait for your approval."));
  form.append(task);

  if (agent) {
    const mem = el("fieldset", "agent-memory");
    mem.append(el("legend", "", "Memory (" + (agent.memory?.length || 0) + ")"));
    mem.append(el("p", "muted", "Type “remember …” or “forget …” in the agent's conversation, or add notes here. Memory is only sent to local models."));
    const list = el("ul", "agent-memory-list");
    for (const m of agent.memory || []) {
      const li = el("li"); li.append(el("span", "", m.text), button("Forget", async () => { await run(() => app.personalAgents("forget", { id: agent.id, memoryId: m.id })); await done(agent.id); }, "btn ghost small"));
      list.append(li);
    }
    const add = Object.assign(el("input"), { placeholder: "Something this agent should remember", maxLength: 400 });
    add.setAttribute("aria-label", "New memory");
    const addRow = el("div", "agents-checkin-row");
    addRow.append(add, button("Add", async () => { if (!add.value.trim()) return; await run(() => app.personalAgents("remember", { id: agent.id, text: add.value })); await done(agent.id); }));
    mem.append(list, addRow);
    form.append(mem);
  }

  const actions = el("div", "agent-card-actions");
  const submit = el("button", "btn primary", agent ? "Save" : "Create agent"); submit.type = "submit";
  actions.append(submit, button("Cancel", () => done()));
  form.append(actions);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const picked = (fs) => [...fs.querySelectorAll("input[type=checkbox]:checked")].map((c) => c.value);
    const saved = await run(() => app.personalAgents("save", { id: agent?.id, name: name.value, avatarSeed: seed, role: role.value, instructions: instructions.value,
      tools: picked(tools), connectors: picked(conns), task: taskText.value.trim() ? { text: taskText.value, hour: Number(taskHour.value), enabled: taskOn.checked } : null }), agent ? "Saved." : "Agent created.");
    if (saved) await done(null, saved);
  };
  queueMicrotask(() => (agent?.primary ? role : name).focus());
  return form;
}

// Agent settings from its own chat, as in Linger: a side panel with the agent's look, model, tools, connectors,
// daily task and memory. The Agents page shows the same editor for every agent.
export async function openAgentPanel(app, agentId, { onChanged } = {}) {
  const panel = el("dialog", "agent-panel");
  panel.setAttribute("aria-label", "Agent settings");
  const status = el("p", "agents-status"); status.setAttribute("role", "status");
  const run = async (work, done) => { status.textContent = ""; try { const out = await work(); if (done) status.textContent = done; return out; } catch (e) { status.textContent = e.message; } };
  panel.addEventListener("close", () => panel.remove(), { once: true });
  panel.addEventListener("click", (e) => { if (e.target === panel) panel.close(); });
  document.body.append(panel);
  async function fill() {
    const snap = await app.personalAgents("snapshot");
    const a = snap.agents.find((x) => x.id === agentId);
    if (!a) { panel.close(); return; }
    const head = el("header", "agent-panel-head");
    const face = el("span", "agent-panel-face"); face.setAttribute("aria-hidden", "true");
    if (a.avatarSeed) face.append(avatarElement(a.avatarSeed, a.name)); else face.textContent = a.emoji || a.name[0];
    const who = el("div", "agent-panel-who");
    who.append(el("h2", "", a.name), el("p", "muted", a.role || (a.primary ? "Your primary agent" : "Personal agent")));
    const close = button("✕", () => panel.close(), "btn ghost icon"); close.setAttribute("aria-label", "Close");
    head.append(face, who, close);
    const model = el("p", "agent-card-model");
    model.append(el("span", "muted", "Model "), el("strong", "", a.model ? chatModelLabel(a.model) : "Default"),
      button("Change", () => openModelPicker(app, { agent: { id: a.id, name: a.name, model: a.model || null }, onSaved: async () => { await app.refreshAgents?.(); await fill(); onChanged?.(); }, openSettings: () => app.go?.("settings") }), "btn ghost small"));
    const quick = el("div", "agent-card-actions");
    if (a.task?.text) quick.append(button("Run task now", async () => { await run(() => app.personalAgents("runTask", { id: a.id }), "Task started."); }));
    if (a.primary) quick.append(button("Check in now", async () => { await run(() => app.personalAgents("checkIn"), "Prime checked in."); onChanged?.(); }));
    if (!a.primary) quick.append(button("Remove agent", async () => { if (!confirm("Remove " + a.name + "? Its conversation stays in your history.")) return; await run(() => app.personalAgents("remove", { id: a.id })); panel.close(); onChanged?.(); }, "btn ghost"));
    const form = agentEditor(app, snap, a, { run, done: async (_id, saved) => { if (saved) { status.textContent = "Saved."; await app.refreshAgents?.(); onChanged?.(); } await fill(); } });
    form.querySelector("h2")?.remove();
    panel.replaceChildren(head, model, quick, status, form);
  }
  await fill();
  panel.showModal();
}
