// Settings → Models → Model lanes: a small Talk model for instant replies beside the Work model (the chat model).
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const button = (text, run, cls = "btn") => { const b = el("button", cls, text); b.type = "button"; b.onclick = run; return b; };
const gb = (mib) => (mib / 1024).toFixed(1) + " GB";

export async function mountModelLanes(host, app) {
  if (typeof app.modelLanes !== "function") return;
  const card = el("div", "settings-card model-lanes");
  host.append(card);
  const status = el("p", "status"); status.setAttribute("role", "status");
  async function render() {
    let s;
    try { s = await app.modelLanes("snapshot"); } catch (e) { card.replaceChildren(el("p", "status", e.message)); return; }
    card.replaceChildren();
    card.append(el("h3", "", "Model lanes"), el("p", "muted", "A small Talk model stays loaded and answers simple messages instantly. Anything that needs more goes to your Work model, the chat model above. Rooms, repositories and agent work always use the Work model."));
    const lanes = el("div", "lane-grid");
    const talk = el("div", "lane");
    const pick = el("select"); pick.setAttribute("aria-label", "Talk model");
    pick.append(new Option("Choose a Talk model", ""));
    for (const c of s.choices) pick.append(new Option(c.label + " · " + gb(c.sizeMiB), c.id));
    pick.value = s.talk || "";
    pick.onchange = async () => { try { await app.modelLanes("configure", { talk: pick.value || null }); await render(); } catch (e) { status.textContent = e.message; } };
    talk.append(el("strong", "", "Talk"), el("span", "muted", "Instant replies, small talk, simple questions. Also decides where each message goes."), pick);
    const work = el("div", "lane");
    work.append(el("strong", "", "Work"), el("span", "muted", "Planning, code, long answers and tools."), el("span", "lane-model", s.work.model ? s.work.model + (s.work.provider && s.work.provider !== "library" ? " · " + s.work.provider : "") : "Choose a chat model above"));
    lanes.append(talk, work);
    card.append(lanes);
    if (s.fit) card.append(el("p", "muted", s.fit.bothOnGpu
      ? "Both fit on your graphics card (" + gb(s.fit.talkMiB) + " + " + gb(s.fit.workMiB) + " of " + gb(s.fit.gpuFreeMiB) + " free)."
      : s.fit.gpuFreeMiB ? "The Talk model will run on the processor so the Work model keeps the graphics card (" + gb(s.fit.gpuFreeMiB) + " free)." : "The Talk model will run on the processor."));
    const toggle = el("label", "desktop-toggle");
    const input = el("input"); input.type = "checkbox"; input.setAttribute("role", "switch"); input.checked = s.enabled; input.disabled = !s.talk;
    const copy = el("span", "desktop-toggle-copy");
    copy.append(el("strong", "", "Answer simple messages with the Talk model"), el("small", "muted", "Replies show which lane answered. Press Go deeper to ask the Work model instead."));
    toggle.append(input, copy);
    input.onchange = async () => { try { await app.modelLanes("configure", { enabled: input.checked }); await render(); } catch (e) { input.checked = !input.checked; status.textContent = e.message; } };
    const actions = el("div", "agent-card-actions");
    const test = button("Test Talk model", async () => {
      test.disabled = true; status.textContent = "Loading the Talk model…";
      try { const r = await app.modelLanes("test"); status.textContent = "Loaded in " + (r.loadMs / 1000).toFixed(1) + " s, replied in " + (r.replyMs / 1000).toFixed(2) + " s: “" + r.text.slice(0, 80) + "”"; }
      catch (e) { status.textContent = e.message; }
      test.disabled = false;
    });
    test.disabled = !s.talk;
    actions.append(test);
    card.append(toggle, actions, status);
    if (s.stats.quick + s.stats.work) {
      card.append(el("p", "muted", "Last " + (s.stats.quick + s.stats.work) + " messages: " + s.stats.quick + " quick, " + s.stats.work + " to Work" + (s.stats.corrected ? ", " + s.stats.corrected + " sent deeper by you" : "") + "."));
    }
  }
  await render();
}
