const icons = {
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 10.5v1a6.5 6.5 0 0 0 13 0v-1M12 18v3m-3 0h6"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  cancel: '<path d="m7 7 10 10M17 7 7 17"/>',
};
function control(name, icon, className) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.setAttribute("aria-label", name);
  button.title = name;
  button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">'+icons[icon]+'</svg>';
  return button;
}
async function pcmWave(blob) {
  const decoder = new OfflineAudioContext(1, 1, 16000);
  const buffer = await decoder.decodeAudioData(await blob.arrayBuffer());
  if (buffer.length > 16000 * 100) throw Error("Dictation is limited to 90 seconds.");
  const floats = buffer.getChannelData(0);
  const bytes = new Uint8Array(44 + floats.length * 2);
  const header = new DataView(bytes.buffer);
  const label = (at, value) => bytes.set(new TextEncoder().encode(value), at);
  label(0,"RIFF"); header.setUint32(4,bytes.length-8,true); label(8,"WAVEfmt ");
  header.setUint32(16,16,true); header.setUint16(20,1,true); header.setUint16(22,1,true);
  header.setUint32(24,16000,true); header.setUint32(28,32000,true);
  header.setUint16(32,2,true); header.setUint16(34,16,true);
  label(36,"data"); header.setUint32(40,bytes.length-44,true);
  for (let i=0; i<floats.length; i++) {
    const sample = Math.max(-1, Math.min(1, floats[i]));
    header.setInt16(44+i*2, Math.round(sample*(sample<0 ? 32768 : 32767)), true);
  }
  return bytes;
}

export function mountDictation({box, toolbar, send, api, disabled, allowTyping=false, canSend=()=>Boolean(box.value.trim())}) {
  const mic = control("Dictate message", "mic", "dictation-mic");
  const discard = control("Discard dictation", "cancel", "dictation-cancel");
  const status = document.createElement("div");
  status.className = "dictation-status";
  status.setAttribute("role","status");
  status.setAttribute("aria-live","polite");
  const clock = document.createElement("span");
  clock.className = "dictation-clock";
  clock.setAttribute("aria-hidden","true");
  const text = document.createElement("span");
  status.append(text,clock);
  toolbar.before(status);
  toolbar.insertBefore(mic,send);
  toolbar.insertBefore(discard,send);
  let disposed = false, active;
  function draw(phase, message="") {
    mic.dataset.phase = phase;
    send.disabled = (disabled && !allowTyping) || phase !== "idle" || !canSend();
    mic.disabled = disabled || phase === "starting" || phase === "transcribing";
    discard.hidden = phase === "idle";
    const label = phase === "recording" ? "Finish dictation" : "Dictate message";
    mic.setAttribute("aria-label", label);
    mic.title = label;
    mic.firstElementChild.innerHTML = phase === "recording" ? icons.stop : icons.mic;
    text.textContent = message;
    clock.textContent = "";
    status.hidden = !message;
  }
  function release(current) {
    clearInterval(current.timer);
    if (current.recorder?.state === "recording") current.recorder.stop();
    current.stream?.getTracks().forEach(track => track.stop());
  }
  function cancel(message="") {
    const current = active;
    active = null;
    if (current) {
      release(current);
      current.chunks.length=0;
      if (current.id) void api.voice("cancel",{id:current.id}).catch(()=>{});
    }
    if (!disposed) draw("idle",message);
  }
  const isCurrent = current => !disposed && active === current && box.isConnected;
  async function finish(current) {
    if (!isCurrent(current) || mic.dataset.phase !== "recording") return;
    draw("transcribing","Transcribing on this device…");
    try {
      release(current);
      await current.stopped;
      if (!isCurrent(current)) return;
      const bytes = await pcmWave(new Blob(current.chunks,{type:current.recorder.mimeType}));
      current.chunks.length = 0;
      if (!isCurrent(current)) return;
      const words = (await api.voice("finish",{id:current.id,audio:bytes})).trim();
      if (!isCurrent(current)) return;
      const unchanged = box.value === current.draft;
      const from = unchanged ? current.from : box.selectionStart;
      const to = unchanged ? current.to : box.selectionEnd;
      const prefix = from && !/\s/.test(box.value[from-1]) && !/^[.,!?]/.test(words) ? " " : "";
      const suffix = box.value[to] && !/^[\s.,!?]/.test(box.value.slice(to)) ? " " : "";
      const insertion = prefix+words+suffix;
      if (box.maxLength >= 0 && box.value.length-to+from+insertion.length > box.maxLength) {
        throw Error("Dictation exceeds the draft limit. Shorten the draft and try again.");
      }
      box.setRangeText(insertion,from,to,"end");
      box.dispatchEvent(new Event("input",{bubbles:true}));
      active=null;
      draw("idle","Dictation added to your draft.");
      box.focus();
    } catch (error) {
      if (isCurrent(current)) cancel(error.message || "Could not transcribe the recording.");
    }
  }
  async function start() {
    if (active || disposed || disabled) return;
    const current={chunks:[],draft:box.value,from:box.selectionStart,to:box.selectionEnd};
    active=current;
    draw("starting","Opening microphone…");
    try {
      current.id=await api.voice("begin");
      if (!isCurrent(current)) { await api.voice("cancel",{id:current.id}).catch(()=>{}); return; }
      const micId=localStorage.getItem("voice.deviceId")||"";
      const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,...(micId?{deviceId:micId}:{})},video:false});
      if (!isCurrent(current)) { stream.getTracks().forEach(t=>t.stop()); return; }
      current.stream=stream;
      current.recorder=new MediaRecorder(stream);
      current.stopped=new Promise(resolve=>{current.recorder.onstop=resolve;});
      current.recorder.ondataavailable=e=>{if (isCurrent(current) && e.data.size) current.chunks.push(e.data);};
      current.recorder.onerror=()=>{if(isCurrent(current)) cancel("Microphone recording stopped. Try again.");};
      for (const track of stream.getTracks()) track.addEventListener("ended",()=>{if(isCurrent(current) && mic.dataset.phase==="recording") cancel("Microphone disconnected.");});
      current.recorder.start(250);
      const began=Date.now();
      draw("recording","Listening");
      const tick=()=>{
        const seconds=Math.floor((Date.now()-began)/1000);
        clock.textContent=Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
        if (seconds>=90) void finish(current);
      };
      tick(); current.timer=setInterval(tick,250);
    } catch (error) {
      if (isCurrent(current)) cancel(error.name==="NotAllowedError" ? "Microphone access is off. Check Windows microphone privacy settings." :
        error.name==="NotFoundError" ? "Connect a microphone to use dictation." : error.message || "Could not start dictation.");
    }
  }
  mic.onclick=()=>active ? void finish(active) : void start();
  discard.onclick=()=>{cancel("Dictation discarded.");box.focus();};
  const onKey=e=>{if (e.key==="Escape" && active) {e.preventDefault();cancel("Dictation discarded.");box.focus();}};
  const onHide=()=>{if(document.hidden && active) cancel("Dictation stopped.");};
  document.addEventListener("keydown",onKey);
  document.addEventListener("visibilitychange",onHide);
  const updateSend = () => { send.disabled = (disabled && !allowTyping) || Boolean(active) || !canSend(); };
  box.addEventListener("input",updateSend);
  draw("idle");
  return { get busy(){return Boolean(active);}, dispose(){
    disposed=true; cancel();
    box.removeEventListener("input",updateSend);
    document.removeEventListener("keydown",onKey);
    document.removeEventListener("visibilitychange",onHide);
  }};
}
