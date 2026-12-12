import { AVATAR_LOOP_IDS } from "./avatar-loops-data.js";

// One local decoder per visible identity/state, shared by matching canvases.
const IDS = new Set(AVATAR_LOOP_IDS);
export const avatarLoopIds = AVATAR_LOOP_IDS;
export const hasAvatarLoop = id => IDS.has(Number(id));
export const avatarLoopPath = (id, variant = "idle") => hasAvatarLoop(id)
  ? new URL("./avatar-loop-" + String(Number(id)).padStart(3, "0") + "-" + (variant === "working" ? "working" : "idle") + ".mp4", import.meta.url).href : null;
let latestModelState = null;
const underPressure = state => state?.level === "constrained" || state?.level === "critical";
const suspendMotion = s => Boolean(s?.away || s?.gameMode?.active || (s?.smart && s?.onBattery));

export function createAvatarLoopController(env) {
  const { document: doc, window: win, createVideo, observeIntersection, observeMutation,
    mediaQuery, storage, connection, requestFrame, cancelFrame, enqueue = queueMicrotask,
    initialModelState = null } = env;
  const limit = Math.min(6, Math.max(1, env.maxStreams || 6));
  const items = new Map(), streams = new Map(), failed = new Set(), interrupted = new Set();
  const played = new Set(), retried = new Set(), recentErrors = [];
  let wasPaused = false, wakeTimer = null, retryTimer = null, recoveryTimer = null, wake = 0;
  let queued = false, disposed = false, resourcePaused = false,
    pressurePaused = underPressure(initialModelState?.resource),
    smartPaused = suspendMotion(initialModelState);
  const variantOf = value => value === "working" ? "working" : "idle";
  const keyOf = item => item.id + ":" + item.variant;
  const level = () => { try { return storage?.getItem("agoragentic.portraitMotion") || "normal"; } catch { return "normal"; } };
  const paused = () => disposed || doc.hidden || resourcePaused || pressurePaused || smartPaused || mediaQuery?.matches || level() === "off" || connection?.saveData;
  const restore = item => { if (item.drawn) { item.drawn = false; item.fallback?.(); } };
  const valid = stream => !disposed && streams.get(stream.key) === stream && !stream.closed;
  function refresh() {
    if (queued || disposed) return;
    queued = true;
    enqueue(() => { queued = false; if (!disposed) reconcile(); });
  }
  function close(stream) {
    if (stream.closed) return;
    stream.closed = true; streams.delete(stream.key);
    if (stream.frame !== null) {
      if (stream.frameKind === "video") stream.video.cancelVideoFrameCallback?.(stream.frame);
      else cancelFrame?.(stream.frame);
    }
    stream.frame = null;
    stream.video.pause(); stream.video.removeAttribute("src"); stream.video.load();
    stream.refs.clear();
  }
  function retryInterrupted() {
    retryTimer = null;
    if (paused()) return;
    for (const key of interrupted) retried.add(key);
    interrupted.clear();
    refresh();
  }
  function fail(stream, kind) {
    if (!valid(stream)) return; // Ignore late promises from released decoders.
    const { key, video } = stream;
    recentErrors.push({ key, kind, code: video.error?.code ?? 0, retry: retried.has(key) });
    if (recentErrors.length > limit) recentErrors.shift();
    // A play rejection or media error may arrive after the wake check, even
    // after frames were painted. Keep the retry budget independent of its timer.
    // New portraits get one startup retry. Once painted, only a recent
    // resume (five seconds) can make a later failure eligible for retry.
    if ((recoveryTimer !== null || !played.has(key)) && !retried.has(key)) {
      interrupted.add(key);
      if (wakeTimer === null && retryTimer === null) retryTimer = setTimeout(retryInterrupted, 500);
    } else failed.add(key);
    for (const item of stream.refs) restore(item);
    close(stream); refresh();
  }
  function nextFrame(stream) {
    if (!valid(stream) || paused() || !stream.refs.size || stream.frame !== null) return;
    const draw = () => {
      stream.frame = null;
      if (!valid(stream) || paused()) return;
      stream.presented = (stream.presented || 0) + 1;
      for (const item of stream.refs) {
        if (!item.canvas.isConnected || !item.visible || keyOf(item) !== stream.key) continue;
        try {
          const context = item.canvas.getContext("2d");
          if (!context) continue;
          context.drawImage(stream.video, 0, 0, item.canvas.width, item.canvas.height);
          if (!item.drawn) played.add(stream.key);
          item.drawn = true;
        }
        catch { /* The painting stays until a frame is decoded. */ }
      }
      nextFrame(stream);
    };
    if (typeof stream.video.requestVideoFrameCallback === "function") {
      stream.frameKind = "video"; stream.frame = stream.video.requestVideoFrameCallback(draw);
    } else { stream.frameKind = "raf"; stream.frame = requestFrame(draw); }
  }
  function open(key, id, variant) {
    const video = createVideo();
    video.muted = video.defaultMuted = video.playsInline = video.loop = true;
    video.preload = "none"; video.setAttribute("aria-hidden", "true");
    const stream = { key, video, refs: new Set(), closed: false, frame: null, frameKind: null, started: false, startPending: false, ready: false };
    streams.set(key, stream); video.addEventListener("error", () => fail(stream, "media"));
    // A new URL avoids reusing an interrupted Chromium media request. The
    // workspace handler selects the same bundled asset by pathname.
    const retry = retried.has(key);
    video.src = avatarLoopPath(id, variant) + (wake || retry ? "?wake=" + wake + (retry ? "&retry=1" : "") : "");
    return stream;
  }
  function start(stream) {
    if (!valid(stream) || paused()) return;
    if (stream.started) { if (stream.ready) nextFrame(stream); return; }
    if (stream.startPending) return;
    stream.startPending = true;
    // Start exactly once, after reconcile assigns every subscriber. An open
    // stream skipped during a pause remains eligible on the next reconcile.
    enqueue(() => {
      stream.startPending = false;
      if (!valid(stream) || paused()) return;
      stream.started = true;
      try { Promise.resolve(stream.video.play()).then(() => { if (valid(stream)) { stream.ready = true; nextFrame(stream); } }, () => fail(stream, "play")); }
      catch { fail(stream, "play"); }
    });
  }
  function detach(item) { items.delete(item.canvas); intersection?.unobserve(item.canvas); restore(item); }
  // macOS may expose a restored window before Chromium presents video again.
  // Retry only stalled decoders once per wake, never in a polling loop.
  function checkWake() {
    wakeTimer = null;
    if (paused()) return;
    retryInterrupted();
    for (const stream of [...streams.values()]) {
      if ((stream.presented || 0) < 2) close(stream);
    }
    for (const { canvas, visible } of items.values()) {
      if (!visible && canvas.isConnected && intersection) {
        intersection.unobserve(canvas);
        intersection.observe(canvas);
      }
    }
  }
  function cancelRecovery() {
    if (wakeTimer !== null) clearTimeout(wakeTimer);
    if (retryTimer !== null) clearTimeout(retryTimer);
    if (recoveryTimer !== null) clearTimeout(recoveryTimer);
    wakeTimer = retryTimer = recoveryTimer = null;
    interrupted.clear();
    retried.clear();
  }
  function reconcile() {
    const sleeping = Boolean(paused());
    if (sleeping) cancelRecovery();
    if (!sleeping && wasPaused) {
      wake++;
      // A previously decoded portrait gets a fresh start after a real pause.
      // Never reopen a broken asset that has never produced a frame.
      for (const key of played) failed.delete(key);
      wakeTimer = setTimeout(checkWake, 1500);
      recoveryTimer = setTimeout(() => { recoveryTimer = null; }, 5000);
    }
    wasPaused = sleeping;
    for (const item of items.values()) {
      if (item.canvas.isConnected) item.wasConnected = true;
      else if (item.wasConnected) detach(item);
    }
    const candidates = [...items.values()].filter(item => item.visible && item.canvas.isConnected &&
      !failed.has(keyOf(item)) && !interrupted.has(keyOf(item)))
      .sort((a, b) => Number(b.variant === "working") - Number(a.variant === "working"));
    const groups = new Map();
    if (!paused()) for (const item of candidates) {
      const key = keyOf(item);
      if (!groups.has(key) && groups.size >= limit) continue;
      if (!groups.has(key)) groups.set(key, new Set());
      groups.get(key).add(item);
    }
    for (const stream of [...streams.values()]) if (!groups.has(stream.key)) close(stream);
    for (const item of items.values()) if (!groups.get(keyOf(item))?.has(item)) restore(item);
    for (const [key, refs] of groups) {
      const first = refs.values().next().value;
      const stream = streams.get(key) || open(key, first.id, first.variant);
      stream.refs = refs;
      stream.video.playbackRate = level() === "calm" ? 0.8 : level() === "lively" ? 1.15 : 1;
      start(stream);
    }
  }
  const intersection = observeIntersection?.(entries => {
    for (const entry of entries) { const item = items.get(entry.target); if (item) item.visible = entry.isIntersecting && entry.intersectionRatio !== 0; }
    refresh();
  });
  const mutation = observeMutation?.(refresh);
  const applyModelState = s => {
    smartPaused = suspendMotion(s);
    if (s && Object.hasOwn(s, "resource")) pressurePaused = underPressure(s.resource);
    refresh();
  };
  const modelChanged = event => applyModelState(event.detail);
  doc.addEventListener("visibilitychange", refresh);
  win.addEventListener("agoragentic:model-state", modelChanged);
  win.addEventListener("agoragentic:portrait-motion", refresh);
  mediaQuery?.addEventListener?.("change", refresh);
  connection?.addEventListener?.("change", refresh);
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelRecovery();
    for (const item of items.values()) restore(item);
    for (const stream of [...streams.values()]) close(stream);
    played.clear(); items.clear(); intersection?.disconnect(); mutation?.disconnect();
    doc.removeEventListener("visibilitychange", refresh);
    win.removeEventListener("agoragentic:model-state", modelChanged);
    win.removeEventListener("agoragentic:portrait-motion", refresh);
    win.removeEventListener("beforeunload", dispose);
    mediaQuery?.removeEventListener?.("change", refresh);
    connection?.removeEventListener?.("change", refresh);
  }
  win.addEventListener("beforeunload", dispose);
  return {
    attach(canvas, id, variant = "idle", fallback = null) {
      if (disposed || !hasAvatarLoop(id)) return null;
      if (items.has(canvas)) detach(items.get(canvas));
      const item = { canvas, id: Number(id), variant: variantOf(variant), fallback, visible: !intersection, drawn: false, wasConnected: canvas.isConnected };
      items.set(canvas, item); intersection?.observe(canvas); refresh();
      return {
        setFallback(fn) { item.fallback = fn; if (!item.drawn) fn?.(); },
        setVariant(next) { if (!items.has(canvas)) return; const normalized = variantOf(next); if (normalized !== item.variant) { restore(item); item.variant = normalized; refresh(); } },
        release() { if (items.has(canvas)) { detach(item); refresh(); } },
      };
    },
    setResourcePaused(value) { resourcePaused = !!value; refresh(); },
    setResourceState(state) { pressurePaused = underPressure(state); refresh(); },
    setModelState: applyModelState,
    snapshot() { return { canvases: items.size, streams: streams.size, keys: [...streams.keys()], failed: [...failed],
      interrupted: [...interrupted], recentErrors: recentErrors.slice(), paused: Boolean(paused()) }; },
    dispose,
  };
}
let controller;
export const avatarPlaybackState = () => controller?.snapshot();
export function updateAvatarModelState(state) {
  latestModelState = state && typeof state === "object" ? state : null;
  controller?.setModelState(latestModelState);
}
export function updateAvatarResourceState(state) {
  latestModelState = { ...latestModelState, resource: state };
  controller?.setResourceState(state);
}
function currentController() {
  if (typeof document === "undefined") return null;
  return controller ??= createAvatarLoopController({
    document, window, storage: window.localStorage, connection: navigator.connection,
    mediaQuery: window.matchMedia?.("(prefers-reduced-motion: reduce)"),
    initialModelState: latestModelState,
    createVideo: () => document.createElement("video"),
    requestFrame: fn => requestAnimationFrame(fn), cancelFrame: id => cancelAnimationFrame(id),
    observeIntersection: typeof IntersectionObserver === "function" ? callback => new IntersectionObserver(callback, { rootMargin: "0px" }) : null,
    observeMutation: typeof MutationObserver === "function" ? callback => { const o = new MutationObserver(callback); o.observe(document.documentElement, { childList: true, subtree: true }); return o; } : null,
  });
}
export const attachAvatarLoop = (canvas, id, variant, fallback) => currentController()?.attach(canvas, id, variant, fallback) || null;
export const setAvatarVideoResourcePaused = value => currentController()?.setResourcePaused(value);
