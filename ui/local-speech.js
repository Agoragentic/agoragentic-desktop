// Settings → Voice → Speech model (as Linger's "On this computer" list): download SenseVoice or Whisper, choose
// which one dictation and meetings use, the spoken language, and how long the model stays loaded.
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
export function formatSize(bytes) {
  const mb = bytes / 1048576;
  return mb >= 1024 ? (mb / 1024).toFixed(1) + " GB" : Math.max(1, Math.round(mb)) + " MB";
}
export function downloadStats(d) {
  if (!d) return "";
  if (d.phase === "Verifying") return "Verifying…";
  const pct = d.total > 0 ? Math.min(100, Math.round((d.done / d.total) * 100)) : 0;
  return pct + "% · " + formatSize(d.done) + " / " + formatSize(d.total);
}
const LANGS = [["auto", "Detect automatically"], ["zh", "Chinese"], ["en", "English"], ["ja", "Japanese"], ["ko", "Korean"], ["yue", "Cantonese"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["pt", "Portuguese"], ["ru", "Russian"], ["ar", "Arabic"], ["hi", "Hindi"]];
const KEEP = [[0, "Unload right away"], [300, "5 minutes"], [900, "15 minutes"], [1800, "30 minutes"], [-1, "Keep loaded"]];
const STATE = { absent: "Not downloaded", downloading: "Downloading…", idle: "Downloaded", loading: "Loading…", loaded: "Loaded", failed: "Failed", error: "Runtime error" };

export async function mountLocalSpeech(section, app) {
  if (typeof app.localSpeech !== "function") return;
  const card = el("div", "settings-card local-speech");
  const mic = section.querySelector(".voice-settings");
  if (mic) mic.before(card); else section.append(card);
  let timer = null, error = "";
  async function act(action, payload) {
    error = "";
    try { await app.localSpeech(action, payload); } catch (e) { error = e.message; }
    await render();
  }
  function confirmLicense(m) {
    return new Promise((resolve) => {
      const dlg = el("dialog", "modal local-speech-license");
      dlg.append(el("h3", "", "Download " + m.name + "?"), el("p", "", "This model uses a custom license (" + m.license + "). Review it before downloading. It's " + formatSize(m.sizeBytes) + " and stays on this computer."));
      const row = el("div", "agent-card-actions");
      const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
      row.append(button("Review license", () => app.localSpeech("openLicense", { id: m.id }), "btn ghost"), button("Cancel", () => done(false)), button("Accept and download", () => done(true), "btn primary"));
      dlg.append(row);
      dlg.addEventListener("cancel", () => done(false));
      document.body.append(dlg);
      dlg.showModal();
    });
  }
  async function render() {
    clearTimeout(timer);
    if (!card.isConnected && card.parentNode === null) return;
    let s;
    try { s = await app.localSpeech("snapshot"); } catch (e) { card.replaceChildren(el("p", "status", e.message)); return; }
    card.replaceChildren(el("h3", "", "Speech model"), el("p", "muted", "Runs on this computer, so dictation and meeting transcripts work offline in more languages. " + (s.active ? "Dictation and meetings use " + s.models.find((m) => m.id === s.active).name + "." : "Without one, dictation uses Windows' English recognizer.")));
    const list = el("ul", "local-speech-list");
    for (const m of s.models) {
      const li = el("li", "local-speech-row");
      li.dataset.model = m.id;
      const head = el("div", "local-speech-head");
      const name = el("strong", "", m.name);
      const badge = el("span", "local-speech-badge", m.quality === "fast" ? "Fast" : "High accuracy");
      const inUse = s.active === m.id;
      const state = el("span", "mcp-state " + (inUse ? "is-ok" : m.state === "failed" ? "is-error" : m.state === "absent" ? "is-off" : "is-ok"), inUse ? "In use" : STATE[m.state] || m.state);
      head.append(name, badge, state);
      const meta = el("p", "muted", m.description + " " + formatSize(m.sizeBytes) + " download · about " + formatSize(m.ramBytes) + " of memory while loaded.");
      const lic = el("p", "muted local-speech-license-line");
      lic.append("License: ");
      const link = el("a", "", m.license); link.href = "#"; link.onclick = (e) => { e.preventDefault(); void app.localSpeech("openLicense", { id: m.id }); };
      lic.append(link);
      if (m.needsLicense) lic.append(" · Custom license, opt-in download only.");
      li.append(head, meta, lic);
      if (m.download) {
        const bar = el("div", "local-speech-progress");
        bar.setAttribute("role", "progressbar");
        bar.setAttribute("aria-label", m.name + " download progress");
        const pct = m.download.total ? Math.round((m.download.done / m.download.total) * 100) : 0;
        bar.setAttribute("aria-valuenow", String(pct)); bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100");
        const fill = el("span"); fill.style.width = pct + "%"; bar.append(fill);
        li.append(bar, el("p", "muted", downloadStats(m.download)));
      }
      if (m.error) li.append(el("p", "status", m.error));
      const actions = el("div", "agent-card-actions");
      if (m.state === "downloading") actions.append(button("Cancel", () => act("cancel", { id: m.id })));
      else if (m.state === "absent" || m.state === "failed") actions.append(button(m.state === "failed" ? "Retry" : "Download", async () => {
        if (m.needsLicense && !(await confirmLicense(m))) return;
        await act("download", { id: m.id, acceptLicense: m.needsLicense ? true : undefined });
      }, "btn"));
      else {
        if (!inUse) actions.append(button("Use", () => act("use", { id: m.id }), "btn"));
        else actions.append(button("Stop using", () => act("use", { id: null })));
        actions.append(button("Delete", async () => {
          if (!confirm("Delete " + m.name + "? This frees " + formatSize(m.sizeBytes) + ". You can download it again later.")) return;
          await act("remove", { id: m.id });
        }, "btn ghost"));
      }
      li.append(actions);
      list.append(li);
    }
    card.append(list);
    const opts = el("div", "local-speech-options");
    const lang = el("select"); lang.setAttribute("aria-label", "Spoken language");
    for (const [v, t] of LANGS) lang.append(new Option(t, v));
    lang.value = s.language;
    lang.onchange = () => act("configure", { language: lang.value });
    const keep = el("select"); keep.setAttribute("aria-label", "Keep the model loaded");
    for (const [v, t] of KEEP) keep.append(new Option(t, String(v)));
    keep.value = String(s.keepLoadedSeconds);
    keep.onchange = () => act("configure", { keepLoadedSeconds: Number(keep.value) });
    const l1 = el("label", "", "Spoken language"); l1.append(lang);
    const l2 = el("label", "", "Keep loaded after use"); l2.append(keep);
    opts.append(l1, l2);
    card.append(opts);
    const rt = s.runtime;
    card.append(el("p", "muted", "Runs on CPU (" + s.threads + " threads). " + (rt.state === "loaded" ? "Loaded now." : rt.state === "loading" ? "Loading…" : rt.state === "error" ? "The model failed to load: " + (rt.error || "unknown error") : "Loads when you dictate or record.")));
    if (error) card.append(el("p", "status", error));
    if (s.models.some((m) => m.state === "downloading" || m.state === "loading")) timer = setTimeout(() => { if (card.isConnected) void render(); }, 1500);
  }
  await render();
}
