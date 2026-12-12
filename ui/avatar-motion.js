// Motion for the animal-agent portraits, in the spirit of Linger's agent figures.
//  - Hover: the head perks up, nods toward the pointer, leans in and follows it, blinks, and a soft glint sweeps
//    across; it settles back with a soft bounce when the pointer leaves.
//  - Working: a slow thinking loop: breathing, glances up to one side and the other, a nod, and blinks.
//  - Idle life: portraits on screen blink or glance now and then, one short moment at a time.
//  - Cheer: when an agent finishes a reply or a task, a quick happy double hop with a glint.
// A portrait is a painting, so motion is a mesh warp (the head moves around a pivot at the collar while the shoulders
// stay put) and blinks are eyelids painted over the hand-marked eyes (agent-portraits-eyes.js) in the colour of the
// fur just above each eye. Frames only run while something is moving, and nothing moves under "reduce motion".
const GRID = 8;
// Strength, from Settings -> Desktop: calm, normal (default), lively or off. "Reduce motion" always means off.
export const MOTION_LEVELS = { calm: 0.6, normal: 1, lively: 1.4, off: 0 };
export function motionLevel() { try { const v = localStorage.getItem("agoragentic.portraitMotion"); return v in MOTION_LEVELS ? v : "normal"; } catch { return "normal"; } }
let suspended = false;
const reduce = () => suspended || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) || motionLevel() === "off";
const active = new Set();
const visible = new Set();
let raf = 0;
const KEYS = ["lean", "lift", "tilt", "lx", "ly", "ex", "ey"];

// Each animated portrait: its canvas, source (image, cell, eyes), and spring state.
export function attachMotion(canvas, source) {
  const zero = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
  const m = {
    canvas, source, ctx: canvas.getContext("2d"),
    hover: false, working: false, look: [0, 0], s: zero(), v: zero(),
    t0: performance.now(), perk: 0, last: 0, amp: 1,
    blinkAt: 0, nextBlink: 0, glance: null, cheer: 0,
  };
  canvas._motion = m;
  if (typeof IntersectionObserver === "function") observer().observe(canvas);
  return m;
}

export function drawStill(m) {
  const { ctx, canvas, source } = m;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source.img, source.sx, source.sy, source.size, source.size, 0, 0, canvas.width, canvas.height);
}

export function setHover(canvas, on, point) {
  const m = canvas?._motion;
  if (!m) return;
  if (on && !m.hover) { m.perk = performance.now(); m.amp = amplitude(m); m.nextBlink = m.perk + 520; }
  m.hover = on;
  canvas.classList.toggle("is-hover", !!on);
  if (point) m.look = point;
  wake(m);
}
// mode "talk": small speaking beats (an agent writing its reply); otherwise the thinking loop.
export function setWorking(canvas, on, mode = "think") {
  const m = canvas?._motion;
  if (!m) return;
  if (on && !m.working) { m.t0 = performance.now(); m.nextBlink = m.t0 + 1800; }
  m.mode = mode;
  m.working = !!on;
  wake(m);
}
// One blink now (a peeking agent's blink, or its nod when you send).
export function blink(canvas) {
  const m = canvas?._motion;
  if (!m) return;
  m.blinkAt = performance.now();
  wake(m);
}
// A quick happy hop, for a finished reply or task.
export function cheer(canvas) {
  const m = canvas?._motion;
  if (!m) { if (canvas) canvas.dataset.cheer = "1"; return; }
  m.cheer = performance.now(); m.amp = amplitude(m); m.blinkAt = m.cheer + 380;
  wake(m);
}

function wake(m) {
  if (reduce()) { drawStill(m); return; }
  active.add(m);
  if (!raf) raf = requestAnimationFrame(tick);
}

// How strongly to move, by displayed size: small portraits (chat, cards) move relatively more, or the motion would be
// invisible at 28 px.
function amplitude(m) {
  const w = m.canvas.getBoundingClientRect().width || 64;
  return Math.max(1, Math.min(2.2, 96 / Math.max(28, w) + 0.6)) * (MOTION_LEVELS[motionLevel()] || 1);
}
// A soft pulse: 0 → 1 → 0 across [start, start + length] seconds.
const pulse = (t, start, length) => (t < start || t > start + length ? 0 : Math.sin(((t - start) / length) * Math.PI));

// Where each value wants to be right now.
function targets(m, now) {
  const t = (now - m.t0) / 1000, k = m.amp || 1;
  const tg = { lean: 0, lift: 0, tilt: 0, lx: 0, ly: 0, ex: 0, ey: 0 };
  if (m.working && m.mode === "talk") {
    // Speaking: quick bobs in uneven beats (phrases, then a short pause), a little sway, eyes on the reader.
    const phrase = 1.6, n = Math.floor(t / phrase), pt = t - n * phrase, speaking = pt < 1.25;
    const rate = 2.6 + ((n * 7919) % 5) * 0.35;
    const beat = speaking ? Math.abs(Math.sin(pt * Math.PI * rate)) : 0;
    tg.ly += beat * 2.6 * k; tg.lift += (1.5 + beat * 1.5) * k; tg.lean += (0.008 + beat * 0.01) * k;
    tg.tilt += Math.sin(t * 2 * Math.PI / 3.1) * 0.025 * k;
    tg.lx += Math.sin(t * 2 * Math.PI / 4.3) * 2.5 * k;
  } else if (m.working) {
    const breath = (1 - Math.cos(t * 2 * Math.PI / 3.4)) / 2;
    tg.lift += (1 + breath * 3.2) * k;
    tg.lean += (0.006 + breath * 0.014) * k;
    const cycle = 4.5, n = Math.floor(t / cycle), ct = t - n * cycle, side = n % 2 ? 1 : -1;
    const glance = pulse(ct, 0.4, 1.8);
    tg.lx += side * glance * 6 * k; tg.ly -= glance * 3.5 * k; tg.tilt += side * glance * 0.045 * k;
    tg.ex += side * glance; tg.ey -= glance * 0.8;
    const nod = pulse(ct, 2.5, 0.55);
    tg.ly += nod * 3 * k; tg.lean += nod * 0.01 * k;
  }
  if (m.hover) {
    const since = (now - m.perk) / 1000;
    const perk = pulse(since, 0, 0.42), nod = pulse(since, 0.32, 0.34);
    tg.lean += (0.075 + perk * 0.03) * k;
    tg.lift += (6 + perk * 9 - nod * 4) * k;
    tg.lx += m.look[0] * 10 * k;
    tg.ly += m.look[1] * 5 * k + nod * 2 * k;
    tg.tilt += (m.look[0] * 0.07 + Math.sign(m.look[0] || 1) * nod * 0.03) * k;
    // Eyes follow the pointer further than the head does.
    tg.ex += Math.max(-1, Math.min(1, m.look[0] * 2.2)); tg.ey += Math.max(-1, Math.min(1, m.look[1] * 2.2));
  }
  if (m.glance && now < m.glance.until) {
    const g = pulse((now - m.glance.at) / 1000, 0, (m.glance.until - m.glance.at) / 1000);
    tg.lx += m.glance.dir * g * 5 * k; tg.ly -= g * 2 * k; tg.tilt += m.glance.dir * g * 0.035 * k;
    tg.ex += m.glance.dir * g;
  }
  if (m.cheer) {
    const since = (now - m.cheer) / 1000;
    if (since < 1) {
      const hop = pulse(since, 0, 0.32) * 15 + pulse(since, 0.34, 0.26) * 7;
      tg.lift += hop * k; tg.lean += (pulse(since, 0, 0.32) * 0.05 + 0.02 * (1 - since)) * k;
      tg.tilt += Math.sin(since * 20) * 0.035 * (1 - since) * k;
    } else m.cheer = 0;
  }
  return tg;
}

// Blinks: 0 open → 1 closed. Quick close, a beat shut, a slightly slower open (about 0.24 s in all).
function blinkAmount(m, now) {
  if (!m.blinkAt || now < m.blinkAt) return 0;
  const t = (now - m.blinkAt) / 1000;
  if (t < 0.07) return t / 0.07;
  if (t < 0.11) return 1;
  if (t < 0.24) return 1 - (t - 0.11) / 0.13;
  m.blinkAt = 0;
  return 0;
}
function scheduleBlinks(m, now) {
  if (!(m.hover || m.working) || !m.nextBlink || now < m.nextBlink) return;
  m.blinkAt = now;
  // A double blink now and then, as people do.
  const gap = m.working ? 2600 + Math.random() * 2600 : 3000 + Math.random() * 3000;
  m.nextBlink = now + (Math.random() < 0.18 ? 300 : gap);
}

// Springs run in fixed 60 Hz steps so the motion feels the same on any refresh rate.
function tick(now) {
  raf = 0;
  // A preference can change while hover/work frames are already scheduled.
  // Stop that loop immediately instead of waiting for another pointer event.
  if (document.hidden || reduce()) {
    for (const m of active) { drawStill(m); m.last = 0; }
    active.clear();
    return;
  }
  for (const m of [...active]) {
    if (!m.canvas.isConnected) { active.delete(m); continue; }
    if (!m.last) { m.last = now; m.amp = amplitude(m); }
    const steps = Math.min(6, Math.max(1, Math.round((now - m.last) / (1000 / 60))));
    m.last = now;
    scheduleBlinks(m, now);
    const tg = targets(m, now);
    const engaged = m.hover || m.working || !!m.cheer;
    const stiff = engaged ? 0.14 : 0.09, damp = engaged ? 0.3 : 0.2;
    for (let n = 0; n < steps; n++) for (const key of KEYS) {
      const a = (tg[key] - m.s[key]) * stiff - m.v[key] * damp;
      m.v[key] += a; m.s[key] += m.v[key];
    }
    const blink = blinkAmount(m, now);
    const glint = glintAt(m, now);
    let moving = engaged || !!m.blinkAt || glint !== null || (m.glance && now < m.glance.until);
    for (const key of KEYS) if (Math.abs(tg[key] - m.s[key]) > 0.0008 || Math.abs(m.v[key]) > 0.0008) moving = true;
    if (moving) render(m, blink, glint);
    else { for (const key of KEYS) { m.s[key] = 0; m.v[key] = 0; } m.last = 0; m.glance = null; drawStill(m); active.delete(m); }
  }
  if (active.size) raf = requestAnimationFrame(tick);
}

// A soft light sweeping across the portrait once, when the pointer arrives or on a cheer: position 0 → 1, or null.
function glintAt(m, now) {
  const start = Math.max(m.hover ? m.perk : 0, m.cheer || 0);
  if (!start) return null;
  const p = (now - start) / 700;
  return p >= 0 && p <= 1 ? p : null;
}

// Warp the portrait: points above the collar follow the head's transform, fading to none at the collar.
function render(m, blink = 0, glint = null) {
  const { ctx, canvas, source, s } = m;
  const W = canvas.width, scale = W / source.size;
  const pivot = [W * 0.5, W * 0.8], face = [W * 0.5, W * 0.42];
  const cos = Math.cos(s.tilt), sin = Math.sin(s.tilt);
  const weight = (y) => { const w0 = Math.max(0, Math.min(1, (pivot[1] - y) / (pivot[1] * 0.75))); return w0 * w0 * (3 - 2 * w0); };
  const warp = (x, y) => {
    const w = weight(y);
    const px = face[0] + (x - face[0]) * (1 + s.lean * w), py = face[1] + (y - face[1]) * (1 + s.lean * w);
    const dx = px - pivot[0], dy = py - pivot[1], a = w;
    const rx = pivot[0] + dx * (1 - a + a * cos) - dy * (a * sin), ry = pivot[1] + dx * (a * sin) + dy * (1 - a + a * cos);
    return [rx + s.lx * w, ry - s.lift * w + s.ly * w];
  };
  ctx.clearRect(0, 0, W, W);
  ctx.drawImage(source.img, source.sx, source.sy, source.size, source.size, 0, 0, W, W);
  const step = W / GRID, pts = [];
  for (let j = 0; j <= GRID; j++) for (let i = 0; i <= GRID; i++) pts.push([i * step, j * step, ...warp(i * step, j * step)]);
  const P = (i, j) => pts[j * (GRID + 1) + i];
  for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
    const a = P(i, j), b = P(i + 1, j), c = P(i, j + 1), d = P(i + 1, j + 1);
    tri(ctx, source, scale, a, b, c); tri(ctx, source, scale, b, d, c);
  }
  if (source.eyes?.length && (Math.abs(s.ex) > 0.02 || Math.abs(s.ey) > 0.02)) pupils(m, warp, W);
  if (blink > 0.02 && source.eyes?.length) lids(m, blink, warp, W);
  if (glint !== null) {
    // A diagonal band of warm light, brightest mid-sweep.
    const x = (-0.4 + glint * 1.8) * W, g = ctx.createLinearGradient(x - W * 0.25, 0, x + W * 0.25, W * 0.35);
    const a = Math.sin(glint * Math.PI) * 0.28;
    g.addColorStop(0, "rgba(255,240,210,0)"); g.addColorStop(0.5, `rgba(255,240,210,${a})`); g.addColorStop(1, "rgba(255,240,210,0)");
    ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.fillStyle = g; ctx.fillRect(0, 0, W, W); ctx.restore();
  }
}

// Eyelids: the fur colour just above each eye, closing down over it, with a dark lash line at its edge.
const lidColours = new Map();
function lidColour(source, eye) {
  const key = source.sx + "," + source.sy + "," + eye.join(",");
  if (lidColours.has(key)) return lidColours.get(key);
  let colour = "rgb(90,60,45)";
  try {
    const c = document.createElement("canvas"); c.width = c.height = 64;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(source.img, source.sx, source.sy, source.size, source.size, 0, 0, 64, 64);
    const [ex, ey, er] = eye, cx = Math.round(ex * 64), cy = Math.round((ey - er * 1.7) * 64), rr = Math.max(1, Math.round(er * 64 * 0.6));
    const d = g.getImageData(Math.max(0, cx - rr), Math.max(0, cy - rr), rr * 2, rr * 2).data;
    let r = 0, gg = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
    if (n) colour = `rgb(${Math.round(r / n * 0.92)},${Math.round(gg / n * 0.92)},${Math.round(b / n * 0.92)})`;
  } catch {}
  lidColours.set(key, colour);
  return colour;
}
const darker = (rgb, k) => rgb.replace(/\d+/g, (n) => String(Math.round(Number(n) * k)));
// Eyes follow: the inside of each eye (iris and pupil) shifts a little toward where the animal looks.
const scratch = typeof document !== "undefined" ? document.createElement("canvas") : null;
function pupils(m, warp, W) {
  const { ctx, source, s } = m;
  for (const [ex, ey, er] of source.eyes) {
    const [cx, cy] = warp(ex * W, ey * W);
    const r = er * W * (1 + s.lean), shiftX = s.ex * r * 0.3, shiftY = s.ey * r * 0.22;
    const size = Math.ceil(r * 2.6), x0 = Math.round(cx - size / 2), y0 = Math.round(cy - size / 2);
    scratch.width = scratch.height = size;
    scratch.getContext("2d").drawImage(ctx.canvas, x0, y0, size, size, 0, 0, size, size);
    ctx.save();
    ctx.beginPath(); ctx.ellipse(cx, cy, r * 1.15, r * 0.95, 0, 0, Math.PI * 2); ctx.clip();
    ctx.drawImage(scratch, x0 + shiftX, y0 + shiftY);
    ctx.restore();
  }
}
// Eyelids: the painting's own fur from just above each eye slides down over it, darkening toward the lash line.
function lids(m, amount, warp, W) {
  const { ctx, source, s } = m;
  for (const eye of source.eyes) {
    const [ex, ey, er] = eye;
    const [cx, cy] = warp(ex * W, ey * W);
    const grow = 1 + s.lean;
    const rx = er * W * 1.32 * grow, ry = er * W * 1.08 * grow;
    const top = cy - ry, edge = top + ry * 2 * amount, sag = ry * 0.35 * (1 - amount * 0.6);
    const h = Math.max(2, Math.ceil(edge - top + sag + 2)), w = Math.ceil(rx * 2.4);
    const fx = Math.round(cx - w / 2), fy = Math.max(0, Math.round(top - h - ry * 0.15));
    scratch.width = w; scratch.height = h;
    scratch.getContext("2d").drawImage(ctx.canvas, fx, fy, w, h, 0, 0, w, h);
    ctx.save();
    ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.clip();
    ctx.beginPath(); ctx.moveTo(cx - rx * 1.1, top - 2); ctx.lineTo(cx + rx * 1.1, top - 2); ctx.lineTo(cx + rx * 1.1, edge);
    ctx.quadraticCurveTo(cx, edge + sag, cx - rx * 1.1, edge); ctx.closePath(); ctx.clip();
    ctx.fillStyle = lidColour(source, eye); ctx.fillRect(cx - rx * 1.2, top - 2, rx * 2.4, h + 4);
    ctx.drawImage(scratch, fx, edge + sag - h);
    const shade = ctx.createLinearGradient(0, top, 0, edge + sag);
    shade.addColorStop(0, "rgba(40,20,10,0)"); shade.addColorStop(0.65, "rgba(40,20,10,0.12)"); shade.addColorStop(1, "rgba(30,14,6,0.45)");
    ctx.fillStyle = shade; ctx.fillRect(cx - rx * 1.2, top - 2, rx * 2.4, h + 4);
    ctx.restore();
    ctx.save();
    ctx.beginPath(); ctx.ellipse(cx, cy, rx * 1.02, ry * 1.02, 0, 0, Math.PI * 2); ctx.clip();
    ctx.strokeStyle = "rgba(25,12,6," + (0.4 + amount * 0.45).toFixed(2) + ")"; ctx.lineWidth = Math.max(1, er * W * 0.15); ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(cx - rx, edge); ctx.quadraticCurveTo(cx, edge + sag, cx + rx, edge); ctx.stroke();
    ctx.restore();
  }
}

// Draw one source triangle onto its warped place (affine texture mapping).
function tri(ctx, source, scale, p0, p1, p2) {
  const [x0, y0, u0, v0] = p0, [x1, y1, u1, v1] = p1, [x2, y2, u2, v2] = p2;
  const den = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (!den) return;
  const a = ((u1 - u0) * (y2 - y0) - (u2 - u0) * (y1 - y0)) / den;
  const b = ((v1 - v0) * (y2 - y0) - (v2 - v0) * (y1 - y0)) / den;
  const c = ((u2 - u0) * (x1 - x0) - (u1 - u0) * (x2 - x0)) / den;
  const d = ((v2 - v0) * (x1 - x0) - (v1 - v0) * (x2 - x0)) / den;
  const e = u0 - a * x0 - c * y0, f = v0 - b * x0 - d * y0;
  const cx = (u0 + u1 + u2) / 3, cy = (v0 + v1 + v2) / 3, g = (x, y) => { const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1; return [x + dx / l * 0.6, y + dy / l * 0.6]; };
  ctx.save();
  ctx.beginPath(); ctx.moveTo(...g(u0, v0)); ctx.lineTo(...g(u1, v1)); ctx.lineTo(...g(u2, v2)); ctx.closePath(); ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(source.img, source.sx, source.sy, source.size, source.size, 0, 0, source.size * scale, source.size * scale);
  ctx.restore();
}

// Idle life: about once every 9 seconds per portrait on screen, a blink (mostly) or a short glance. Only portraits that
// are visible take part, and nothing happens while the window is hidden.
let io = null;
function observer() {
  io ??= new IntersectionObserver((entries) => {
    for (const e of entries) { const m = e.target._motion; if (!m) continue; if (e.isIntersecting) visible.add(m); else visible.delete(m); }
  });
  return io;
}
if (typeof document !== "undefined") {
  globalThis.addEventListener?.("agoragentic:model-state", ({ detail: state }) => {
    const wasSuspended = suspended;
    suspended = Boolean(state?.away || state?.gameMode?.active);
    if (wasSuspended && !suspended && !document.hidden && !reduce())
      for (const m of visible) if (m.working) wake(m);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !reduce()) for (const m of visible) if (m.working) wake(m);
  });
  setInterval(() => {
    if (document.hidden || reduce()) return;
    const now = performance.now();
    for (const m of [...visible]) {
      if (!m.canvas.isConnected) { visible.delete(m); continue; }
      if (m.hover || m.working || m.cheer || m.blinkAt || Math.random() > 1 / 9) continue;
      if ((Math.random() < 0.72 || motionLevel() === "calm") && m.source.eyes?.length) m.blinkAt = now + Math.random() * 600;
      else { m.amp = amplitude(m); m.glance = { at: now, until: now + 1400, dir: Math.random() < 0.5 ? -1 : 1 }; }
      wake(m);
    }
  }, 1000);
}

// Hover anywhere on a card or row that shows a portrait wakes it; the pointer's position steers its gaze.
const HOSTS = ".agent-card, .room-task-row, .agent-look, .portrait-choice, .turn .message-agent, .agent-avatar";
let hovered = null;
if (typeof document !== "undefined") {
  document.addEventListener("pointerover", (e) => {
    const host = e.target.closest?.(HOSTS);
    const canvas = host?.querySelector("canvas.generated-avatar");
    if (canvas === hovered) return;
    if (hovered) setHover(hovered, false);
    hovered = canvas || null;
    if (canvas) setHover(canvas, true, gaze(canvas, e));
  });
  document.addEventListener("pointermove", (e) => { if (hovered?._motion) hovered._motion.look = gaze(hovered, e); }, { passive: true });
  document.addEventListener("pointerleave", () => { if (hovered) setHover(hovered, false); hovered = null; });
}
function gaze(canvas, e) {
  const r = canvas.getBoundingClientRect();
  const nx = (e.clientX - (r.left + r.width / 2)) / Math.max(120, r.width * 3);
  const ny = (e.clientY - (r.top + r.height / 2)) / Math.max(120, r.height * 3);
  return [Math.max(-1, Math.min(1, nx)), Math.max(-1, Math.min(1, ny))];
}
