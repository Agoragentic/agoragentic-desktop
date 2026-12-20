// Call-local presentation. Changing the portrait never changes the agent, voice or conversation.
import { PORTRAIT_NAMES } from "./agent-portraits-100.js";
import { avatarElement, portraitIndex, setAvatarWorking } from "./avatar-gen.js";
import { observePortraitGestures } from "./avatar-video.js";
import { voiceOwl } from "./voice-owl.mjs";

export function createVoicePortrait(seed, playback) {
  const face = document.createElement("div");
  face.className = "voice-portrait";
  face.setAttribute("aria-hidden", "true");
  const choice = document.createElement("select");
  choice.className = "voice-portrait-choice";
  choice.setAttribute("aria-label", "Call portrait");
  choice.title = "Change the portrait for this call only";
  function option(value, text) {
    const item = document.createElement("option");
    item.value = value;
    item.textContent = text;
    choice.append(item);
  }
  option("orb", "Voice orb");
  option("owl", "Paper owl");
  PORTRAIT_NAMES.forEach((name, i) => option(String(i + 1), name));
  choice.value = Number.isSafeInteger(seed) && seed > 0 ? String(portraitIndex(seed) + 1) : "orb";

  // A passive tap on the scheduled reply, never on the microphone. Keep the
  // audio path independent of the meter. Discard each sample after measuring.
  const analyser = playback.createAnalyser?.();
  if (analyser) analyser.fftSize = 512;
  const samples = analyser && new Float32Array(analyser.fftSize);
  let animal, orb, pose = "idle", motion = false, frame = null, last = -Infinity;
  function measure(now) {
    if (now - last >= 50) {
      last = now;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      const power = Math.min(1, 6 * Math.sqrt(sum / samples.length));
      face.style.setProperty("--voice-power", power.toFixed(2));
    }
    frame = requestAnimationFrame(measure);
  }
  function updateMeter() {
    if (analyser && motion && pose === "speaking" && animal) {
      if (frame === null) frame = requestAnimationFrame(measure);
    } else {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      face.style.setProperty("--voice-power", "0");
    }
  }
  const releaseMotion = observePortraitGestures(face, allowed => {
    motion = allowed;
    if (!motion && orb) orb.style.setProperty("--level", "0");
    updateMeter();
  });

  function show() {
    animal?._avatarLoop?.release();
    animal = orb = null;
    if (choice.value === "orb") {
      orb = document.createElement("div");
      orb.className = "voice-orb";
      orb.dataset.state = pose;
      face.replaceChildren(orb);
    } else if (choice.value === "owl") {
      face.replaceChildren(voiceOwl());
    } else {
      const id = Number(choice.value);
      animal = avatarElement(id, PORTRAIT_NAMES[id - 1], { talking: pose === "speaking" });
      face.replaceChildren(animal);
    }
    updateMeter();
  }
  face.dataset.pose = pose;
  choice.onchange = show;
  show();
  return {
    face, choice,
    connectOutput(source) { if (analyser) source.connect(analyser); },
    inputLevel(level) {
      if (orb && motion) orb.style.setProperty("--level", String(Math.min(1, level * 6)));
    },
    setPose(next) {
      if (next === pose) return;
      const talking = pose === "speaking";
      face.dataset.pose = pose = next;
      if (orb) orb.dataset.state = pose;
      if (animal && talking !== (pose === "speaking")) setAvatarWorking(face, !talking);
      updateMeter();
    },
    dispose() {
      choice.disabled = true;
      choice.onchange = null;
      releaseMotion?.();
      motion = false;
      updateMeter();
      animal?._avatarLoop?.release();
      analyser?.disconnect();
    }
  };
}
