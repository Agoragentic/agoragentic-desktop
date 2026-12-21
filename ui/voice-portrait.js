// Call-local presentation. Changing the portrait never changes the agent, voice or conversation.
import { PORTRAIT_NAMES } from "./agent-portraits-100.js";
import { avatarElement, portraitIndex, setAvatarWorking } from "./avatar-gen.js";
import { observePortraitGestures } from "./avatar-video.js";
import { voiceOwl } from "./voice-owl.mjs";
import { createSpeechStrip } from "./voice-shapes.js";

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

  // One passive tap on the scheduled reply. Visual failures must never
  // prevent a call, change speaker routing or start a second audio session.
  let analyser, samples, animal, orb;
  let pose = "idle", motion = false, disposed = false, hasOutput = false;
  let frame = null, last = -Infinity, power = 0, shown = 0;
  // One strip, loaded only for the selected animal during audible replies.
  // Replacing the canvas releases its decoder rather than drawing over video.
  let strip, painting = false;
  function restoreLoop() {
    if (!painting) return;
    painting = false;
    if (disposed) return;
    const id = Number(choice.value);
    animal = avatarElement(id, PORTRAIT_NAMES[id - 1], { talking: pose === "speaking" });
    face.replaceChildren(animal);
  }
  function paintSpeech(target) {
    if (!animal || strip === null) return;
    try {
      strip ??= createSpeechStrip(Number(choice.value), animal.title, analyser, playback.sampleRate);
      if (strip?.paint(target) && !painting) {
        animal._avatarLoop?.release();
        face.replaceChildren(strip.canvas);
        painting = true;
      }
    } catch {
      strip = null;
      restoreLoop();
    }
  }
  function clearMeter() {
    restoreLoop();
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    last = -Infinity;
    power = shown = 0;
    face.style.setProperty("--voice-power", "0");
  }
  function detachMeter() {
    clearMeter();
    try { analyser?.disconnect(); } catch { /* already detached */ }
    analyser = samples = null;
  }
  try {
    analyser = playback.createAnalyser?.();
    if (analyser) {
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = .2;
      samples = new Float32Array(analyser.fftSize);
    }
  } catch { detachMeter(); }

  function measure(now) {
    if (disposed || !motion || pose !== "speaking" || !analyser) return;
    const elapsed = now - last;
    if (elapsed >= 50) {
      last = now;
      try { analyser.getFloatTimeDomainData(samples); }
      catch { detachMeter(); return; }
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      samples.fill(0);
      const rms = Math.sqrt(sum / samples.length);
      const target = Number.isFinite(rms) && rms >= .006 ? Math.min(1, 6 * rms) : 0;
      paintSpeech(target);
      // A crisp onset and softer release, independent of display refresh rate.
      const tau = target > power ? 28 : 95;
      power += (target - power) * (1 - Math.exp(-elapsed / tau));
      const level = Math.round(power * 100);
      if (level !== shown) {
        shown = level;
        face.style.setProperty("--voice-power", String(level / 100));
      }
    }
    frame = requestAnimationFrame(measure);
  }
  function updateMeter() {
    if (!disposed && hasOutput && analyser && motion && pose === "speaking") {
      if (frame === null) frame = requestAnimationFrame(measure);
    } else clearMeter();
    if (orb) orb.style.setProperty("--level", motion && pose === "speaking" ? "var(--voice-power)" : "0");
  }
  const releaseMotion = observePortraitGestures(face, allowed => {
    motion = allowed;
    updateMeter();
  });

  function show() {
    painting = false;
    strip = undefined;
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
    connectOutput(source) {
      if (!analyser) return;
      try {
        source.connect(analyser);
        if (!hasOutput) {
          hasOutput = true;
          updateMeter();
        }
      } catch { detachMeter(); }
    },
    outputDrained() {
      hasOutput = false;
      clearMeter();
    },
    inputLevel(level) {
      if (orb && motion && pose === "listening") orb.style.setProperty("--level", String(Math.min(1, level * 6)));
    },
    setPose(next) {
      if (disposed || next === pose) return;
      const talking = pose === "speaking";
      face.dataset.pose = pose = next;
      if (orb) orb.dataset.state = pose;
      if (animal && !painting && talking !== (pose === "speaking")) setAvatarWorking(face, !talking);
      updateMeter();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      choice.disabled = true;
      choice.onchange = null;
      releaseMotion?.();
      motion = false;
      strip = undefined;
      detachMeter();
      animal?._avatarLoop?.release();
    }
  };
}
