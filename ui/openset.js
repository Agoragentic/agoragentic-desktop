// Settings → Models: "No graphics card?" — OpenSet LLM runs a 27B model on the processor, through WSL2. The card checks
// this PC, shows the install steps to run in Ubuntu (Copy buttons), then Start / Stop and Use for chat.
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const btn = (text, cls, fn) => { const b = el("button", cls || "btn", text); b.type = "button"; b.onclick = fn; return b; };

export async function mountOpenset(host, app, notify = () => {}) {
  const card = el("div", "settings-card openset-card");
  host.append(card);
  async function render(state) {
    card.replaceChildren(el("h3", "", "No graphics card? Run on your processor"),
      el("p", "muted", "OpenSet LLM runs a 27B model (Ternary Bonsai) on an ordinary CPU, inside Ubuntu on Windows (WSL2). It answers more slowly than a graphics card and uses about 7 GB of memory while it runs. Free and open source (MIT)."));
    if (!state) { card.append(el("p", "muted", "Checking this PC…")); return; }
    if (!state.supported) { card.append(el("p", "muted", state.reason)); return; }
    if (state.gpu) card.append(el("p", "openset-note", "This PC has a graphics card, so a downloaded model in Quick setup will be faster. OpenSet LLM is for PCs without one."));
    const checks = el("ul", "openset-checks");
    const row = (ok, text) => { const li = el("li", ok === true ? "is-ok" : ok === false ? "is-no" : "is-info"); li.append(el("span", "openset-dot"), document.createTextNode(text)); checks.append(li); };
    row(state.wsl, state.wsl ? "Ubuntu in WSL2: " + state.distro : "Ubuntu in WSL2: not set up");
    if (state.wsl) {
      row(state.enoughMemory, "Memory for WSL: " + state.wslMemoryGB + " GB" + (state.enoughMemory ? "" : " (needs 8 GB or more)"));
      row(state.glibcOk, state.glibcOk ? "Ubuntu version is new enough" : "Ubuntu is too old (needs 22.04 or newer)");
      if (state.cpu) row(null, state.cpu.label + ". " + state.cpu.note);
      row(state.installed, state.installed ? "OpenSet LLM is installed" : "OpenSet LLM isn't installed yet");
      row(state.running, state.running ? "Running at " + state.endpoint : state.starting ? "Starting… (loading the model takes a minute or two)" : "Not running");
    }
    card.append(checks);
    const inst = state.install || {};
    // No Ubuntu yet: Windows installs it, behind its own administrator prompt.
    if (state.wsl === false) {
      card.append(el("p", "", "OpenSet LLM runs inside Ubuntu on Windows (WSL2), which isn't set up on this PC."),
        btn("Install Ubuntu (WSL2)", "btn primary", async () => {
          if (!confirm("Windows will ask for administrator permission to install Ubuntu (WSL2). It may ask you to restart. Continue?")) return;
          try { await app.settings("openset", { step: "installUbuntu" }); notify("Follow Windows' prompts. After any restart, come back and press Check again."); } catch (e) { notify(e.message); }
        }));
    }
    // Installing now: live progress, with Cancel.
    if (inst.running) {
      const box = el("div", "openset-progress");
      box.append(el("strong", "", "Installing OpenSet LLM " + (state.version || "") + "… this can take a while (about 7 GB)."));
      if (inst.current) box.append(el("code", "openset-current", inst.current));
      const log = el("pre", "openset-log", (inst.lines || []).slice(-6).join("\n")); box.append(log);
      box.append(btn("Cancel install", "btn", () => act("cancelInstall", "Install cancelled.")));
      card.append(box);
      clearTimeout(poll); poll = setTimeout(() => refresh(true), 2000);
    } else if (inst.started && !inst.ok && !state.installed) {
      const box = el("div", "openset-progress is-failed");
      box.append(el("strong", "", inst.cancelled ? "The install was cancelled." : "The install stopped before finishing. Its last lines:"), el("pre", "openset-log", (inst.lines || []).slice(-8).join("\n")));
      card.append(box);
    }
    // Ready to install: say exactly what it does, and install only after the person agrees.
    if (state.wsl && !state.installed && !inst.running) {
      const consent = el("div", "openset-consent");
      consent.append(el("strong", "", "Install OpenSet LLM on this PC?"));
      const ul = el("ul"); for (const d of state.disclosure || []) ul.append(el("li", "", d)); consent.append(ul);
      if (!state.enoughMemory) consent.append(el("p", "openset-note", "First give WSL at least 8 GB of memory (the step below), or the install will refuse."));
      const agree = el("input"); agree.type = "checkbox"; agree.id = "openset-agree";
      const label = el("label", "openset-agree"); label.htmlFor = agree.id; label.append(agree, document.createTextNode(" I understand what this installs and want to install it"));
      const go = btn("Install OpenSet LLM", "btn primary", async () => {
        go.disabled = true;
        try { await app.settings("openset", { step: "install", agreed: agree.checked }); } catch (e) { notify(e.message); }
        refresh(true);
      });
      go.disabled = !state.enoughMemory; agree.onchange = () => { go.disabled = !agree.checked || !state.enoughMemory; };
      go.disabled = true;
      consent.append(label, go);
      card.append(consent);
    }
    if (!state.installed && !inst.running && (!state.wsl || !state.enoughMemory)) {
      const ol = el("ol", "openset-steps");
      for (const step of state.steps || []) {
        const li = el("li"); li.append(el("p", "", step.text));
        if (step.command) {
          const line = el("div", "openset-command"); line.append(el("code", "", step.command));
          line.append(btn("Copy", "btn ghost small", async () => { await navigator.clipboard.writeText(step.command); notify("Copied."); }));
          li.append(line);
        }
        ol.append(li);
      }
      card.append(ol);
    }
    const actions = el("div", "row");
    if (state.installed && !state.running) actions.append(btn(state.starting ? "Starting…" : "Start", "btn primary", () => act("start")));
    if (state.running) actions.append(btn("Use for chat", "btn primary", () => act("use", "Chat now uses OpenSet LLM on your processor.")), btn("Stop", "btn", () => act("stop", "OpenSet LLM stopped; its memory is free again.")));
    actions.append(btn("Check again", "btn ghost", () => refresh()));
    card.append(actions);
    // The installer has no uninstall step; these are the three places it writes to (in Ubuntu).
    if (state.installed) {
      const remove = el("details", "openset-remove"); remove.append(el("summary", "", "Remove OpenSet LLM"));
      const cmd = "rm -rf ~/.local/bin/openset-llm ~/.local/share/openset-llm ~/.openset-llm";
      const line = el("div", "openset-command"); line.append(el("code", "", cmd), btn("Copy", "btn ghost small", async () => { await navigator.clipboard.writeText(cmd); notify("Copied."); }));
      remove.append(el("p", "muted", "Stop it first, then run this in the Ubuntu terminal. It frees about 6-15 GB."), line);
      card.append(remove);
    }
  }
  async function act(step, done) {
    card.querySelectorAll("button").forEach((b) => (b.disabled = true));
    try { await app.settings("openset", { step }); if (done) notify(done); } catch (e) { notify(e.message); }
    await refresh();
  }
  let poll = null;
  // quiet: refresh without the "Checking…" flash (used while an install is running).
  async function refresh(quiet) { if (!card.isConnected && quiet) return; if (!quiet) render(null); try { render(await app.settings("openset", { step: "check" })); } catch (e) { card.append(el("p", "status", e.message)); } }
  await refresh();
}
