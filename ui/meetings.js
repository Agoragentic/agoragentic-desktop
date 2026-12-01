// Meetings, as in Linger: record a meeting with a live transcript, then find the recording, transcript and notes
// (summary, decisions, action items) on the Meetings page. The recorder can include computer audio, so other
// people on a call are heard too.
import { micConstraints, micError, toPcm16 } from "./voice-live.js";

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
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600); return (h ? h + ":" : "") + String(Math.floor(s / 60) % 60).padStart(h ? 2 : 1, "0") + ":" + String(s % 60).padStart(2, "0"); };
const speakerName = (s) => (s ? "Speaker " + s : "");

let active = null;

export function openRecorder(app) {
  if (document.querySelector(".meeting-recorder")) return document.querySelector(".meeting-recorder").focus();
  const panel = el("div", "meeting-recorder");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Record a meeting");
  panel.tabIndex = -1;
  document.body.append(panel);
  const close = () => { if (!active) panel.remove(); };

  async function setup() {
    const st = await app.meetings("status");
    panel.replaceChildren();
    const head = el("div", "meeting-head");
    head.append(el("strong", "", "Record a meeting"), button("✕", close, "btn ghost small"));
    head.lastChild.setAttribute("aria-label", "Close");
    const sys = el("input"); sys.type = "checkbox"; sys.id = "meeting-system"; sys.checked = localStorage.getItem("meeting.system") !== "0";
    const sysLabel = el("label", "agents-inline"); sysLabel.htmlFor = sys.id;
    sysLabel.append(sys, document.createTextNode(" Include computer audio (other people on the call)"));
    const how = el("p", "muted", st.hasKey ? "Live transcript with speaker labels by Soniox, the service Linger uses." : st.offline === "local" ? "Transcribed on this PC by your local speech model, 30 seconds at a time. Add a Soniox key in Settings → Voice for a live transcript with speaker labels." : st.offline ? "Transcribed on this PC in English, 30 seconds at a time. Add a Soniox key in Settings → Voice for a live transcript with speaker labels." : "Add a Soniox key in Settings → Voice to get a transcript. The recording is saved either way.");
    const start = button("Start recording", () => begin(sys.checked), "btn primary");
    panel.append(head, sysLabel, how, el("p", "muted", "Let everyone know you're recording."), start);
    start.focus();
  }

  async function begin(system) {
    localStorage.setItem("meeting.system", system ? "1" : "0");
    panel.replaceChildren(el("p", "meeting-status", "Starting…"));
    let meeting, ctx, streams = [];
    try {
      meeting = await app.meetings("start", { system });
      streams.push(await navigator.mediaDevices.getUserMedia(micConstraints()));
      if (system) {
        try {
          const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
          display.getVideoTracks().forEach((t) => t.stop());
          if (display.getAudioTracks().length) streams.push(display);
          else app.notify?.("Computer audio isn't available, so only your microphone is recorded.");
        } catch { app.notify?.("Computer audio isn't available, so only your microphone is recorded."); }
      }
      ctx = new AudioContext({ sampleRate: 16000 });
      await ctx.audioWorklet.addModule("pcm-worklet.js");
      const node = new AudioWorkletNode(ctx, "pcm-capture", { channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers" });
      for (const s of streams) ctx.createMediaStreamSource(s).connect(node);
      let buf = [], size = 0;
      node.port.onmessage = (e) => {
        if (!active) return;
        meter.style.setProperty("--level", String(Math.min(1, e.data.level * 6)));
        buf.push(e.data.samples); size += e.data.samples.length;
        if (size >= 1600) { // 100 ms at 16 kHz
          const joined = new Float32Array(size); let o = 0;
          for (const b of buf) { joined.set(b, o); o += b.length; }
          buf = []; size = 0;
          app.meetings("audio", { id: meeting.id, pcm: toPcm16(joined) }).catch(() => {});
        }
      };
    } catch (e) {
      streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
      void ctx?.close();
      if (meeting) await app.meetings("stop", { id: meeting.id }).catch(() => {});
      panel.replaceChildren(el("p", "meeting-status", micError(e)), button("Close", () => panel.remove()));
      return;
    }
    const started = Date.now();
    const dot = el("span", "meeting-dot"); dot.setAttribute("aria-hidden", "true");
    const time = el("strong", "meeting-time", "0:00");
    const meter = el("span", "meeting-meter"); meter.setAttribute("aria-hidden", "true");
    const head = el("div", "meeting-head"); head.append(dot, time, meter, el("span", "muted", meeting.engine === "soniox" ? "Live transcript" : meeting.engine === "windows" || meeting.engine === "local" ? "Offline transcript" : "Recording only"));
    const log = el("div", "meeting-log"); log.setAttribute("aria-live", "polite");
    const partial = el("p", "meeting-partial muted");
    const stop = button("Stop and save", () => finish(), "btn danger");
    panel.replaceChildren(head, log, partial, stop);
    stop.focus();
    const lines = new Map();
    const unsubscribe = app.onMeeting((ev) => {
      if (ev.id !== meeting.id) return;
      if (ev.type === "meeting_final") {
        for (const s of ev.segments) {
          const key = s.startMs + ":" + s.speaker;
          let p = lines.get(key);
          if (!p) { p = el("p", "meeting-line"); if (s.speaker) p.append(el("strong", "", speakerName(s.speaker) + " ")); p.append(el("span")); lines.set(key, p); log.append(p); }
          p.lastChild.textContent = s.text;
        }
        log.scrollTop = log.scrollHeight;
      } else if (ev.type === "meeting_partial") partial.textContent = ev.text;
      else if (ev.type === "meeting_error") app.notify?.(ev.message);
    });
    const tick = setInterval(() => { time.textContent = clock(Date.now() - started); }, 500);
    active = { id: meeting.id, finish };
    async function finish() {
      if (!active) return;
      active = null;
      clearInterval(tick);
      stop.disabled = true; stop.textContent = "Saving…";
      streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
      void ctx.close();
      const out = await app.meetings("stop", { id: meeting.id }).catch((e) => ({ error: e.message }));
      unsubscribe();
      panel.replaceChildren(el("p", "meeting-status", out?.error || "Saved · " + clock(out?.durationMs || 0) + (out?.segments ? ". Notes are being written and will appear in Prime's conversation." : ".")),
        button("Open meeting", () => { panel.remove(); app.openMeeting(meeting.id); }, "btn primary"), button("Close", () => panel.remove()));
    }
  }
  void setup();
}

export async function mountMeetings(root, app, focusId) {
  root.classList.add("meetings-page");
  let urls = [];
  const freeUrls = () => { urls.forEach((u) => URL.revokeObjectURL(u)); urls = []; };
  async function render(selected) {
    freeUrls();
    const list = await app.meetings("list");
    root.replaceChildren();
    const head = el("header", "agents-head");
    const t = el("div");
    t.append(el("h1", "", "Meetings"), el("p", "muted", "Recordings with their transcript and notes. Notes are also saved in Knowledge, so agents can cite them."));
    head.append(t, button("Record a meeting", () => openRecorder(app), "btn primary"));
    root.append(head);
    if (!list.length) { root.append(el("p", "muted", "No meetings yet. Select Record in the top bar, or Record a meeting here.")); return; }
    const layout = el("div", "meetings-layout");
    const side = el("ul", "meetings-list");
    side.setAttribute("aria-label", "Meetings");
    const current = list.find((m) => m.id === selected) || list[0];
    for (const m of list) {
      const li = el("li");
      const b = button("", () => render(m.id), "meetings-item" + (m.id === current.id ? " is-active" : ""));
      if (m.id === current.id) b.setAttribute("aria-current", "true");
      b.append(el("strong", "", m.title), el("small", "muted", new Date(m.startedAt).toLocaleString() + (m.durationMs ? " · " + clock(m.durationMs) : "") + (m.status === "recording" ? " · recording" : m.status === "processing" ? " · writing notes" : "")));
      li.append(b); side.append(li);
    }
    const detail = el("article", "meeting-detail");
    layout.append(side, detail);
    root.append(layout);
    const m = await app.meetings("get", { id: current.id });
    const title = el("h2", "", m.title);
    const meta = el("p", "muted", new Date(m.startedAt).toLocaleString() + (m.durationMs ? " · " + clock(m.durationMs) : "") + " · " + (m.engine === "soniox" ? "Soniox transcript" : m.engine === "windows" || m.engine === "local" ? "Offline transcript" : "No transcript") + (m.system ? " · with computer audio" : ""));
    detail.append(title, meta);
    if (m.status !== "recording") {
      const audio = el("audio"); audio.controls = true; audio.preload = "none";
      audio.setAttribute("aria-label", "Recording of " + m.title);
      const load = button("Load recording", async () => {
        try { const bytes = await app.meetings("audioFile", { id: m.id }); const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" })); urls.push(url); audio.src = url; load.replaceWith(audio); void audio.play().catch(() => {}); }
        catch (e) { app.notify?.(e.message); }
      });
      detail.append(load);
    }
    if (m.notes) {
      const n = m.notes;
      const sec = el("section", "meeting-notes");
      if (n.summary) sec.append(el("p", "", n.summary));
      for (const topic of n.topics || []) { sec.append(el("h3", "", topic.title)); const ul = el("ul"); for (const b of topic.bullets) ul.append(el("li", "", b)); sec.append(ul); }
      if (n.decisions?.length) { sec.append(el("h3", "", "Decisions")); const ul = el("ul"); for (const d of n.decisions) ul.append(el("li", "", d)); sec.append(ul); }
      if (n.actionItems?.length) { sec.append(el("h3", "", "Action items")); const ul = el("ul", "meeting-actions"); for (const a of n.actionItems) { const li = el("li"); if (a.owner) li.append(el("strong", "", a.owner + ": ")); li.append(document.createTextNode(a.task)); ul.append(li); } sec.append(ul); }
      detail.append(sec);
    } else if (m.status === "processing") detail.append(el("p", "muted", "Writing notes…"));
    else if (m.notesError) detail.append(el("p", "mcp-error", m.notesError));
    const actions = el("div", "agent-card-actions");
    if (m.transcript?.length) actions.append(button(m.notes ? "Rewrite notes" : "Write notes", async () => { actions.querySelectorAll("button").forEach((b) => (b.disabled = true)); try { await app.meetings("summarize", { id: m.id }); } catch (e) { app.notify?.(e.message); } await render(m.id); }));
    actions.append(button("Rename", async () => { const t = prompt("Meeting title", m.title); if (t && t.trim()) { await app.meetings("rename", { id: m.id, title: t }).catch((e) => app.notify?.(e.message)); await render(m.id); } }),
      button("Delete", async () => { if (!confirm("Delete this meeting, its recording and its notes? This can't be undone.")) return; await app.meetings("remove", { id: m.id }).catch((e) => app.notify?.(e.message)); await render(); }, "btn ghost"));
    if (m.conversationId) actions.append(button("Open in Prime's conversation", () => app.openChat(m.conversationId), "btn ghost"));
    detail.append(actions);
    const tr = el("details", "meeting-transcript");
    tr.open = !m.notes;
    tr.append(el("summary", "", "Transcript (" + (m.transcript?.length || 0) + " parts)"));
    if (m.transcript?.length) for (const s of m.transcript) { const p = el("p", "meeting-line"); if (s.speaker) p.append(el("strong", "", speakerName(s.speaker) + " ")); p.append(document.createTextNode(s.text)); tr.append(p); }
    else tr.append(el("p", "muted", "No speech was transcribed."));
    detail.append(tr);
  }
  await render(focusId);
  return { dispose: freeUrls };
}
