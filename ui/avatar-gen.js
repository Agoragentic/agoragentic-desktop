// Agent portraits from the library of 100 hand-made animal agents (agent-portraits-100.webp, a 10 x 10 sheet of
// 192 px cells; names in agent-portraits-100.js). An agent's avatarSeed picks its portrait: (seed - 1) % 100. The six
// original portraits in agent-portraits.png stay available as fixed choices.
import { PORTRAIT_NAMES } from "./agent-portraits-100.js";
import { attachMotion, drawStill, setWorking, cheer } from "./avatar-motion.js";
import { PORTRAIT_EYES } from "./agent-portraits-eyes.js";
import { attachAvatarLoop, hasAvatarLoop } from "./avatar-video.js";

export const PORTRAIT_COUNT = PORTRAIT_NAMES.length;
const CELL = 192, COLUMNS = 10;
const SHEET = new URL("./agent-portraits-100.webp", import.meta.url).href;

export const portraitIndex = (seed) => ((Math.max(1, Math.floor(Number(seed) || 1)) - 1) % PORTRAIT_COUNT);
export const avatarSpecies = (seed) => PORTRAIT_NAMES[portraitIndex(seed)];
const random = () => crypto.getRandomValues(new Uint32Array(1))[0];
// A random portrait (seeds 1-100 map one to one).
export const newSeed = () => 1 + (random() % PORTRAIT_COUNT);
// Another portrait than the current one, for "New look".
export function nextSeed(current) {
  const now = current ? portraitIndex(current) : -1;
  let i = random() % PORTRAIT_COUNT;
  if (i === now) i = (i + 1 + (random() % (PORTRAIT_COUNT - 1))) % PORTRAIT_COUNT;
  return i + 1;
}

let sheet = null;
function loadSheet() {
  sheet ??= new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => { sheet = null; reject(Error("Portraits unavailable")); };
    img.src = SHEET;
  });
  return sheet;
}

export function avatarElement(seed, label = "Agent", { working = false, talking = false } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = CELL;
  canvas.className = "generated-avatar";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", label);
  canvas.title = avatarSpecies(seed);
  const i = portraitIndex(seed);
  const loop = hasAvatarLoop(i + 1) ? attachAvatarLoop(canvas, i + 1, working || talking ? "working" : "idle") : null;
  if (loop) { canvas.dataset.avatarLoop = String(i + 1); canvas.dataset.avatarLoopState = working || talking ? "working" : "idle"; canvas._avatarLoop = loop; }
  void loadSheet().then((img) => {
    // Video-backed avatars use the painting only as a static fallback. Do not
    // attach the procedural motion loop as it would compete with video frames.
    if (loop) {
      const fallback = () => canvas.getContext("2d")?.drawImage(img, (i % COLUMNS) * CELL, Math.floor(i / COLUMNS) * CELL, CELL, CELL, 0, 0, CELL, CELL);
      fallback(); loop.setFallback(fallback); return;
    }
    // Still by default; hover and work make it move (avatar-motion.js).
    const m = attachMotion(canvas, { img, sx: (i % COLUMNS) * CELL, sy: Math.floor(i / COLUMNS) * CELL, size: CELL, eyes: PORTRAIT_EYES[i] || [] });
    drawStill(m);
    if (talking) setWorking(canvas, true, "talk");
    else if (working || canvas.dataset.working === "true") setWorking(canvas, true);
    if (canvas.dataset.cheer) { delete canvas.dataset.cheer; cheer(canvas); }
  }).catch(() => {});
  return canvas;
}
// A happy hop from every portrait inside an element (a finished reply or task).
export function cheerAvatars(host) { for (const c of host?.querySelectorAll?.("canvas.generated-avatar") || []) cheer(c); }
// Start or stop the working loop on every portrait inside an element.
export function setAvatarWorking(host, on) {
  for (const c of host?.querySelectorAll?.("canvas.generated-avatar") || []) {
    c.dataset.working = String(!!on); c.dataset.avatarLoopState = on ? "working" : "idle";
    if (c._avatarLoop) c._avatarLoop.setVariant(on ? "working" : "idle"); else setWorking(c, on);
  }
}
