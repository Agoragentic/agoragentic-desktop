// The same audio graph that feeds the speakers drives four pre-rendered poses.
// These are approximate acoustic shapes, not transcript or phoneme timing.
const CELL = 192;
export function articulation(bins, sampleRate) {
  if (!bins?.length || !(sampleRate > 0)) return 2;
  const hz = sampleRate / (2 * bins.length);
  let low = -Infinity, mid = -Infinity, high = -Infinity;
  for (let i = 1; i < bins.length && i * hz < 4000; i++) {
    const db = bins[i];
    if (!Number.isFinite(db) || i * hz < 200) continue;
    if (i * hz < 550) low = Math.max(low, db);
    else if (i * hz < 1500) mid = Math.max(mid, db);
    else high = Math.max(high, db);
  }
  if (high > mid + 3 && high > low - 9) return 3; // brighter, spread
  if (low > mid + 7 && low > high + 9) return 1; // rounded
  return 2; // open
}

export function createSpeechStrip(id, title, analyser, sampleRate) {
  if (!Number.isInteger(id) || id < 1 || id > 100) return null;
  const image = new Image();
  image.src = new URL("./voice-poses-" + String(id).padStart(3, "0") + ".webp", import.meta.url).href;
  const canvas = document.createElement("canvas");
  canvas.className = "generated-avatar";
  canvas.title = title;
  canvas.width = canvas.height = CELL;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  let bins = analyser.getFloatFrequencyData ? new Float32Array(analyser.frequencyBinCount) : null;
  let previous = -1, strength = -1;
  return {
    canvas,
    paint(target) {
      if (!image.complete || image.naturalWidth !== 4 * CELL || image.naturalHeight !== CELL) return false;
      let pose = 0;
      const gain = Math.min(10, Math.round(target * 19));
      if (gain > 0) {
        pose = 2;
        if (bins) {
          try {
            analyser.getFloatFrequencyData(bins);
            pose = articulation(bins, sampleRate);
          } catch { bins = null; } // keep jaw movement if spectral analysis fails
          finally { bins?.fill(0); }
        }
      }
      if (pose === previous && gain === strength) return true;
      ctx.globalAlpha = 1;
      ctx.drawImage(image, 0, 0, CELL, CELL, 0, 0, CELL, CELL);
      if (pose) {
        ctx.globalAlpha = gain / 10;
        ctx.drawImage(image, pose * CELL, 0, CELL, CELL, 0, 0, CELL, CELL);
        ctx.globalAlpha = 1;
      }
      canvas.dataset.mouth = String(pose);
      previous = pose;
      strength = gain;
      return true;
    },
  };
}
