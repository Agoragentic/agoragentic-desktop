const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
export async function mountWorkRouting(host, app, openSetup) {
  const card = el("section", "settings-card work-routing");
  card.setAttribute("aria-label", "Stronger model for agent work");
  host.append(card);
  async function draw() {
    const state = await app.settings("workRouting");
    card.replaceChildren(el("h3", "", "Stronger model for agent work"),
      el("p", "muted", "Use your tested local Work model for harder requests, room goals, schedules and subagents. An agent with its own model keeps that choice. Your content stays on this computer."));
    const label = el("label", "desktop-toggle");
    const toggle = el("input"); toggle.type = "checkbox"; toggle.checked = !!state.enabled; toggle.disabled = !state.ready;
    toggle.setAttribute("role", "switch"); toggle.setAttribute("aria-label", "Automatically use the stronger local model");
    label.append(toggle, el("span", "", state.ready ? "Automatically use the stronger local model" : "Test a Work model in Quick setup first"));
    const status = el("p", "muted", state.target?.label || state.model?.model || state.reason || "No tested Work model yet.");
    toggle.onchange = async () => { try { await app.settings("workRouting", { enabled: toggle.checked }); await draw(); } catch (e) { status.textContent = e.message; toggle.checked = !toggle.checked; } };
    const setup = el("button", "btn", state.ready ? "Review model setup" : "Find a model for this computer"); setup.onclick = openSetup;
    card.append(label, status, setup);
  }
  try { await draw(); } catch (e) { card.textContent = e.message; }
}
