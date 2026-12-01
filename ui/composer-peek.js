// Agents peek over the composer while you write to them, after Linger's composer-agent-peek. They rise once you've
// been typing for a while (not on the first key, so quick replies stay quiet), lean in and watch the draft, blink now
// and then, a beat apart, duck away when you pause, nod and duck when you send, and stay down for the rest of the
// draft if you click one. Typing drives every timer; nothing polls. Nothing shows under reduce motion or Motion: Off.
import { avatarElement } from "./avatar-gen.js";
import { setHover, blink as blinkOnce } from "./avatar-motion.js";
import { motionLevel } from "./avatar-motion.js";

const TYPING_MS = 2500;      // typing must run this long…
const TYPING_GAP_MS = 1500;  // …with pauses no longer than this
const MIN_LENGTH = 12;       // and the draft must be at least this long
const IDLE_MS = 5000;        // a pause this long sends them back down
const BLINK_MIN_MS = 4000, BLINK_SPREAD_MS = 2000;
const NOD_MS = 320;
const PASTE_EDIT_MS = 100;
const MAX_AGENTS = 3, STAGGER_MS = 150;

const reduced = () => matchMedia?.("(prefers-reduced-motion: reduce)").matches || motionLevel() === "off";

// agents: [{ seed, name }]. Returns { submitted() } for the composer to call on send.
export function mountComposerPeek(compose, box, agents) {
  const none = { submitted() {}, destroy() {} };
  if (!agents?.length || reduced()) return none;
  const shown = agents.slice(0, MAX_AGENTS), hidden = agents.length - shown.length;
  const strip = document.createElement("div");
  strip.className = "composer-peek";
  strip.setAttribute("aria-hidden", "true");
  const faces = shown.map((a, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "composer-peek-agent";
    b.tabIndex = -1;
    b.style.transitionDelay = i * STAGGER_MS + "ms";
    b.title = a.name + " (click to send " + (shown.length > 1 ? "them" : a.name) + " away for this draft)";
    b.setAttribute("aria-label", "Dismiss " + a.name);
    const c = avatarElement(a.seed, a.name);
    b.append(c);
    b.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the draft
    b.addEventListener("click", dismiss);
    strip.append(b);
    return { b, c, delay: i * STAGGER_MS };
  });
  if (hidden > 0) { const more = document.createElement("span"); more.className = "composer-peek-more"; more.textContent = "+" + hidden; strip.append(more); }
  compose.classList.add("has-peek");
  compose.prepend(strip);

  const st = { visible: false, engaged: false, dismissed: false, lastTypedAt: 0, streakStartedAt: 0, pastedAt: -Infinity, length: 0 };
  const timers = {};
  const clear = (n) => { clearTimeout(timers[n]); timers[n] = 0; };
  const look = (on) => faces.forEach(({ c }) => setHover(c, on, on ? [-0.35, 0.55] : undefined)); // lean in, eyes down toward the draft
  function setVisible(v) {
    st.visible = v;
    strip.dataset.visible = v ? "true" : "";
    faces.forEach(({ b }) => { b.tabIndex = v ? 0 : -1; });
    look(v);
  }
  function lower() { setVisible(false); clear("blink"); clear("idle"); }
  function scheduleBlink() {
    clear("blink");
    timers.blink = setTimeout(() => {
      if (!st.visible) return;
      faces.forEach(({ c, delay }) => setTimeout(() => blinkOnce(c), delay * 2)); // never in lockstep
      scheduleBlink();
    }, BLINK_MIN_MS + Math.random() * BLINK_SPREAD_MS);
  }
  function raise() {
    st.engaged = true;
    if (!st.visible) { setVisible(true); scheduleBlink(); }
    clear("idle");
    timers.idle = setTimeout(lower, IDLE_MS);
  }
  function reset() { clear("show"); lower(); Object.assign(st, { dismissed: false, engaged: false, lastTypedAt: 0, streakStartedAt: 0 }); }
  function dismiss() { clear("show"); st.dismissed = true; lower(); box.focus(); }
  const ready = () => st.length >= MIN_LENGTH && performance.now() - st.streakStartedAt >= TYPING_MS;
  function typed() {
    st.length = box.value.length;
    if (!st.length) return reset();
    if (st.dismissed) return;
    const now = performance.now();
    if (now - st.pastedAt < PASTE_EDIT_MS) return; // a paste is not typing
    if (now - st.lastTypedAt > TYPING_GAP_MS) st.streakStartedAt = now;
    st.lastTypedAt = now;
    if (st.engaged) return raise(); // once summoned for this draft, typing brings them straight back
    if (ready()) return raise();
    clear("show");
    timers.show = setTimeout(() => {
      if (!st.engaged && performance.now() - st.lastTypedAt <= TYPING_GAP_MS && ready()) raise();
    }, Math.max(0, st.streakStartedAt + TYPING_MS - now));
  }
  const onPaste = () => { st.pastedAt = performance.now(); };
  box.addEventListener("input", typed);
  box.addEventListener("paste", onPaste);
  return {
    // On send they nod once, then duck away.
    submitted() {
      const was = st.visible;
      clear("show"); clear("blink"); clear("idle");
      Object.assign(st, { dismissed: false, engaged: false, lastTypedAt: 0, streakStartedAt: 0 });
      if (!was) return;
      faces.forEach(({ c, delay }) => setTimeout(() => blinkOnce(c), delay));
      timers.idle = setTimeout(lower, NOD_MS);
    },
    destroy() { for (const n of Object.keys(timers)) clear(n); box.removeEventListener("input", typed); box.removeEventListener("paste", onPaste); strip.remove(); },
  };
}
