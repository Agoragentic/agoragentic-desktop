// Live voice and voice settings, as in Linger: talk with an agent hands-free (xAI Grok voice), choose the
// microphone, and test it with a level meter that stops by itself after 60 seconds.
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
export const MIC_KEY = "voice.deviceId";
export const micConstraints = () => {
  const id = localStorage.getItem(MIC_KEY) || "";
  return { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, ...(id ? { deviceId: id } : {}) }, video: false };
};
export function micError(e) {
  return e?.name === "NotAllowedError" ? "Microphone access is off. Check Windows microphone privacy settings."
    : e?.name === "NotFoundError" || e?.name === "OverconstrainedError" ? "Connect a microphone, or choose another one in Settings → Voice." : e?.message || "Couldn't open the microphone.";
}
// Float samples to 16-bit PCM bytes.
export function toPcm16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) { const s = Math.max(-1, Math.min(1, samples[i])); out[i] = s < 0 ? s * 0x8000 : s * 0x7fff; }
  return new Uint8Array(out.buffer);
}

async function openCapture(onSamples, rate) {
  const stream = await navigator.mediaDevices.getUserMedia(micConstraints());
  const ctx = new AudioContext(rate ? { sampleRate: rate } : undefined);
  await ctx.audioWorklet.addModule("pcm-worklet.js");
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "pcm-capture");
  node.port.onmessage = (e) => onSamples(e.data.samples, e.data.level);
  source.connect(node);
  return { stream, ctx, close() { try { node.port.onmessage = null; source.disconnect(); } catch {} stream.getTracks().forEach((t) => t.stop()); void ctx.close().catch(() => {}); } };
}

// The call panel. Opens over the conversation, streams the microphone, plays the agent and shows both sides' words.
export async function startLiveCall(app, conversationId, { onEnded } = {}) {
  if (document.querySelector(".voice-live")) return;
  const panel = el("div", "voice-live");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Live voice");
  const orb = el("div", "voice-orb");
  orb.setAttribute("aria-hidden", "true");
  const state = el("p", "voice-state", "Connecting…");
  state.setAttribute("role", "status");
  const log = el("div", "voice-log");
  log.setAttribute("aria-live", "polite");
  const end = button("End call", () => stop("ended"), "btn danger");
  const mute = button("Mute", () => { muted = !muted; mute.textContent = muted ? "Unmute" : "Mute"; mute.setAttribute("aria-pressed", String(muted)); });
  mute.setAttribute("aria-pressed", "false");
  const actions = el("div", "voice-actions");
  actions.append(mute, end);
  panel.append(orb, state, log, actions, el("p", "voice-note muted", "Your voice goes to xAI while the call is on. The words are saved in this conversation when it ends."));
  document.body.append(panel);
  end.focus();

  let call, capture, muted = false, stopped = false, userLine = null, agentLine = null, agentText = "";
  const play = new AudioContext({ sampleRate: 24000 });
  let nextAt = 0;
  const sources = new Set();
  const silence = () => { for (const s of sources) { try { s.stop(); } catch {} } sources.clear(); nextAt = 0; };
  const line = (who, text) => { const p = el("p", "voice-line voice-" + who); p.append(el("strong", "", who === "user" ? "You" : "Agent"), document.createTextNode(" " + text)); log.append(p); log.scrollTop = log.scrollHeight; return p; };
  const setText = (p, text) => { p.lastChild.textContent = " " + text; log.scrollTop = log.scrollHeight; };
  let buffer = [], buffered = 0;
  const unsubscribe = app.onVoiceLive((ev) => {
    if (!call || ev.id !== call.id) return;
    if (ev.type === "state") {
      if (ev.state === "listening") { state.textContent = "Listening. Just talk."; orb.dataset.state = "listening"; }
      if (ev.state === "ended") stop(ev.reason, true);
    } else if (ev.type === "audio") {
      const pcm = new Int16Array(ev.pcm.buffer.slice(ev.pcm.byteOffset, ev.pcm.byteOffset + (ev.pcm.byteLength & ~1)));
      const audio = play.createBuffer(1, pcm.length, 24000);
      const ch = audio.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
      const src = play.createBufferSource();
      src.buffer = audio; src.connect(play.destination);
      nextAt = Math.max(nextAt, play.currentTime + 0.05);
      src.start(nextAt); nextAt += audio.duration;
      sources.add(src); src.onended = () => sources.delete(src);
      state.textContent = "Speaking…"; orb.dataset.state = "speaking";
    } else if (ev.type === "speech_started") {
      silence(); agentLine = null; state.textContent = "Listening…"; orb.dataset.state = "listening";
    } else if (ev.type === "user_transcript") {
      if (!ev.text) return;
      if (!userLine) userLine = line("user", ev.text); else setText(userLine, ev.text);
      if (ev.final) userLine = null;
    } else if (ev.type === "assistant_transcript") {
      agentText = agentLine ? agentText + ev.delta : ev.delta;
      if (!agentLine) agentLine = line("agent", agentText); else setText(agentLine, agentText);
    } else if (ev.type === "response_done") {
      agentLine = null;
      setTimeout(() => { if (!stopped && !sources.size) { state.textContent = "Listening…"; orb.dataset.state = "listening"; } }, Math.max(0, (nextAt - play.currentTime) * 1000));
    } else if (ev.type === "error") state.textContent = ev.message;
  });
  async function stop(reason, fromMain = false) {
    if (stopped) return;
    stopped = true;
    unsubscribe(); capture?.close(); silence(); void play.close().catch(() => {});
    if (call && !fromMain) await app.voiceLive("stop", { id: call.id }).catch(() => {});
    panel.remove();
    document.removeEventListener("keydown", onKey);
    onEnded?.(reason);
  }
  const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); void stop("ended"); } };
  document.addEventListener("keydown", onKey);
  try {
    call = await app.voiceLive("start", { conversationId });
    capture = await openCapture((samples, level) => {
      orb.style.setProperty("--level", String(Math.min(1, level * 6)));
      if (muted || stopped) return;
      buffer.push(samples); buffered += samples.length;
      if (buffered >= 2400) { // 100 ms at 24 kHz
        const joined = new Float32Array(buffered); let o = 0;
        for (const b of buffer) { joined.set(b, o); o += b.length; }
        buffer = []; buffered = 0;
        app.voiceLive("audio", { id: call.id, pcm: toPcm16(joined) }).catch(() => {});
      }
    }, 24000);
  } catch (e) {
    state.textContent = micError(e);
    app.notify?.(state.textContent);
    setTimeout(() => void stop("failed"), 2500);
  }
}

// Settings → Voice: microphone, a level test, live voice key, voice and speed.
export async function mountVoiceSettings(section, app) {
  const card = el("div", "settings-card voice-settings");
  section.append(card);
  let test = null;
  async function render() {
    const st = await app.voiceLive("status");
    card.replaceChildren();
    card.append(el("h3", "", "Microphone"));
    const mics = el("select");
    mics.setAttribute("aria-label", "Microphone");
    const fillMics = async () => {
      mics.replaceChildren(new Option("System default", ""));
      try {
        for (const d of await navigator.mediaDevices.enumerateDevices())
          if (d.kind === "audioinput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications") mics.append(new Option(d.label || "Microphone " + mics.length, d.deviceId));
      } catch {}
      mics.value = localStorage.getItem(MIC_KEY) || "";
      if (mics.selectedIndex < 0) mics.value = "";
    };
    await fillMics();
    mics.onchange = () => { localStorage.setItem(MIC_KEY, mics.value); if (test) stopTest(); };
    const meter = el("div", "voice-meter");
    meter.setAttribute("role", "meter");
    meter.setAttribute("aria-label", "Microphone level");
    meter.setAttribute("aria-valuemin", "0"); meter.setAttribute("aria-valuemax", "100"); meter.setAttribute("aria-valuenow", "0");
    const bar = el("span"); meter.append(bar);
    const note = el("p", "muted", "Dictation and live voice use this microphone. Names appear after the first test.");
    const testBtn = button(test ? "Stop test" : "Test microphone", async () => {
      if (test) return stopTest();
      try {
        await app.voiceLive("micTest");
        test = await openCapture((_s, level) => { const v = Math.min(100, Math.round(level * 600)); bar.style.width = v + "%"; meter.setAttribute("aria-valuenow", String(v)); });
        test.timer = setTimeout(() => { stopTest(); note.textContent = "The test stopped after 60 seconds."; }, 60000);
        testBtn.textContent = "Stop test"; note.textContent = "Speak. The bar should move.";
        await fillMics();
      } catch (e) { note.textContent = micError(e); }
    });
    function stopTest() { if (!test) return; clearTimeout(test.timer); test.close(); test = null; bar.style.width = "0"; testBtn.textContent = "Test microphone"; }
    const row = el("div", "settings-row"); row.append(mics, testBtn);
    card.append(row, meter, note);

    card.append(el("h3", "", "Meeting transcription"));
    const ms = typeof app.meetings === "function" ? await app.meetings("status") : null;
    if (ms) {
      card.append(el("p", "muted", "Recordings get a live transcript with speaker labels from Soniox, the service Linger uses. Without a key, English is transcribed on this PC instead."));
      const row = el("div", "settings-row");
      if (ms.hasKey) row.append(el("span", "voice-key-ok", "Soniox key saved"), button("Remove key", async () => { await app.meetings("removeKey"); await render(); }, "btn ghost"));
      else {
        const key = Object.assign(el("input"), { type: "password", placeholder: "Soniox API key", autocomplete: "off" });
        key.setAttribute("aria-label", "Soniox API key");
        const msg = el("span", "muted");
        row.append(key, button("Save key", async () => { try { await app.meetings("setKey", { key: key.value }); await render(); } catch (e) { msg.textContent = e.message; } }, "btn primary"),
          button("Get a key", () => app.voiceLive("openKeyPage", { provider: "soniox" }), "btn ghost"), msg);
      }
      card.append(row);
    }
    card.append(el("h3", "", "Live voice"));
    card.append(el("p", "muted", "Talk with Prime or any agent hands-free, with xAI's Grok voice (the same service Linger uses). It hears when you stop talking, can search the web, and saves both sides' words in the conversation. Dictation stays on this PC."));
    const keyRow = el("div", "settings-row");
    if (st.hasKey) {
      keyRow.append(el("span", "voice-key-ok", "xAI key saved"), button("Remove key", async () => { await app.voiceLive("removeKey"); await render(); }, "btn ghost"));
    } else {
      const key = Object.assign(el("input"), { type: "password", placeholder: "xai-…", autocomplete: "off" });
      key.setAttribute("aria-label", "xAI API key");
      const msg = el("span", "muted");
      keyRow.append(key, button("Save key", async () => { try { await app.voiceLive("setKey", { key: key.value }); await render(); } catch (e) { msg.textContent = e.message; } }, "btn primary"),
        button("Get a key", () => app.voiceLive("openKeyPage"), "btn ghost"), msg);
    }
    card.append(keyRow);
    const voice = el("select"); voice.setAttribute("aria-label", "Speaking voice");
    for (const v of st.voices) voice.append(new Option(v[0].toUpperCase() + v.slice(1), v));
    voice.value = st.voice;
    voice.onchange = () => app.voiceLive("setPrefs", { voice: voice.value });
    const speed = Object.assign(el("input"), { type: "range", min: "0.7", max: "1.5", step: "0.05", value: String(st.speed) });
    speed.setAttribute("aria-label", "Speaking speed");
    const speedLabel = el("span", "muted", st.speed.toFixed(2) + "×");
    speed.oninput = () => { speedLabel.textContent = Number(speed.value).toFixed(2) + "×"; };
    speed.onchange = () => app.voiceLive("setPrefs", { speed: Number(speed.value) });
    const prefs = el("div", "settings-row");
    const vl = el("label", "settings-inline"); vl.append(document.createTextNode("Speaking voice "), voice);
    const sl = el("label", "settings-inline"); sl.append(document.createTextNode("Speed "), speed, speedLabel);
    prefs.append(vl, sl);
    card.append(prefs);
  }
  await render();
  return { dispose() { if (test) { clearTimeout(test.timer); test.close(); test = null; } } };
}
