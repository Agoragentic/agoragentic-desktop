"use strict";

const MODES = ["automatic", "balanced", "performance", "gaming"];
const validTime = n => Number.isFinite(n) && n > 0 && n <= 600000;
const validScore = score => validTime(score?.coldMs) && validTime(score?.medianTotalMs);
const desktop = reason => ({ engine: "desktop", reason });

// Compare the expected time to finish a short burst, including the cost of
// loading a cold engine. Keeping an already warm engine avoids needless swaps.
function chooseEngine({ mode = "automatic", game, pressure, background, vision, warm, desktopWarm, comparison } = {}) {
  if (game || mode === "gaming") return desktop("Game Mode reserves the GPU for other apps.");
  if (vision) return desktop("Image requests use the built-in vision engine.");
  if (pressure) return desktop("Local resources are limited or still being measured.");
  if (!MODES.includes(mode) || !validScore(comparison?.desktop) || !validScore(comparison?.magnitude))
    return desktop("Compare this model on your computer before switching engines.");
  const { desktop: d, magnitude: m } = comparison;
  if (background && !warm && mode !== "performance")
    return desktop("Background work avoids starting a second runtime.");
  const turns = mode === "performance" ? 10 : mode === "balanced" || background ? 2 : 4;
  const cost = (score, ready) => (ready ? score.medianTotalMs : score.coldMs) + (turns - 1) * score.medianTotalMs;
  const threshold = mode === "performance" ? 1 : mode === "balanced" ? 0.8 : 0.9;
  return cost(m, warm) < threshold * cost(d, desktopWarm)
    ? { engine: "magnitude", reason: warm ? "Reusing the faster warm engine." : "Magnitude won this model’s local comparison." }
    : desktop("The measured advantage did not justify switching to Magnitude.");
}

const samples = [["Reply with the word READY only.", "READY"], ["Reply with just 21 + 16 as a number.", "37"],
  ["Return only the city from this record: owner=Jamie, city=Boston.", "Boston"],
  ["Return just the color from this record: item=chair, color=blue.", "blue"]];

async function measure(session, started, { clock, signal, check, request }) {
  const times = [];
  const { config } = session;
  for (const [prompt, expected] of samples) {
    check();
    const t = times.length ? clock() : started;
    const response = await request(config.endpoint + "/chat/completions", {
      method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(!times.length && config.backend === "magnitude" ? 300000 : 120000)]),
      headers: { "Content-Type": "application/json", ...(config.token ? { Authorization: "Bearer " + config.token } : {}) },
      body: JSON.stringify({ model: config.model, messages: [{ role: "user", content: prompt }],
        temperature: 0, max_tokens: 256, stream: false, ...requestOptions(config) }),
    });
    if (!response.ok) throw Error("The comparison failed on " + config.backend + " (HTTP " + response.status + ").");
    const text = (await response.json())?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || text.trim().toLowerCase() !== expected.toLowerCase())
      throw Error("A test answer did not match on " + config.backend + ". No new routing result was saved.");
    times.push(Math.max(1, Math.round(clock() - t)));
  }
  return { coldMs: times.shift(), medianTotalMs: times.sort((a, b) => a - b)[1] };
}

function requestOptions(config) {
  return config.backend === "magnitude" ? (config.noReasoning ? { reasoning_effort: "none" } : {})
    : { chat_template_kwargs: { enable_thinking: false } };
}

// The work queue owns the transition between the two engines. No endpoint,
// file path, measurements or proposed dispatch can be supplied by the renderer.
function createInferenceManager({ runtime, engine, getState, updateState, gameMode, level,
  begin, busy, shutdown, version, clock = () => performance.now(), request = fetch }) {
  let operation, last, loaded, lastUsed = 0, stopping;
  const prefs = () => getState().settings || {};
  const mode = () => MODES.includes(prefs().inferenceMode) ? prefs().inferenceMode : "automatic";
  const gaming = () => gameMode() || mode() === "gaming";
  const allowed = () => !gaming() && level() === "normal" && !shutdown?.aborted;
  const eligible = plan => !!plan.modelPath && !plan.vision && /^[a-f0-9]{64}$/.test(plan.sha256);
  const key = plan => [version, process.platform, process.arch, plan.backend, plan.device || "", plan.sha256].join("/");
  const scores = () => Array.isArray(prefs().inferenceScores) ? prefs().inferenceScores : [];
  function selected() {
    const state = getState();
    const id = state.settings?.provider === "library" && state.settings.model || state.modelLibrary?.selected;
    const entry = state.modelLibrary?.models?.[id];
    return id && entry ? { id, name: entry.name || id, sha256: entry.sha256 } : null;
  }
  function unload() {
    if (stopping) return stopping;
    loaded = null;
    stopping = Promise.resolve().then(() => runtime.stop()).finally(() => { stopping = null; });
    return stopping;
  }
  async function prepare(plan, { kind, signal, preferCpu, benchmark, engineFallback }) {
    if (stopping) await stopping;
    signal?.throwIfAborted();
    const match = eligible(plan) && scores().find(x => x?.key === key(plan));
    const warm = !!loaded && loaded.key === key(plan) && !!runtime.current();
    const decision = engineFallback ? desktop(engineFallback)
      : preferCpu ? desktop("Respecting CPU-only execution.")
      : !eligible(plan) ? desktop(plan.vision ? "Vision uses the built-in engine." : "Built-in starter model.")
      : !prefs().magnitudeEnabled ? desktop("Managed Magnitude is off.")
      : chooseEngine({ mode: mode(), game: gaming(), pressure: level() !== "normal",
        background: kind === "background", warm, desktopWarm: engine.current()?.model === plan.modelId, comparison: match });
    if (benchmark) {
      if (!allowed() || !eligible(plan)) throw Error("Comparison requires a verified model and available resources outside Game Mode.");
      if (runtime.current() || loaded) await unload();
      if (engine.current()) await engine.unload();
      decision.engine = benchmark;
    }
    if (decision.engine === "magnitude") {
      if (engine.current()) {
        try { await engine.unload(); }
        catch (error) {
          if (benchmark) throw error;
          return { ...plan, reason: "The built-in engine is still in use." };
        }
      }
      if (!warm && (loaded || runtime.current())) await unload();
      // Reserve enough RAM for the whole model even on a discrete GPU.
      // Magnitude can move layers back to host memory at runtime.
      return { ...plan, modelKey: "magnitude/" + plan.modelId, magnitude: true,
        ramMiB: Math.max(plan.ramMiB, Math.ceil(plan.sizeMiB) + 1400), reason: decision.reason };
    }
    if (loaded || runtime.current()) await unload();
    return { ...plan, reason: decision.reason };
  }
  async function connect(plan, signal) {
    signal?.throwIfAborted();
    if (!allowed()) throw Error("Resource conditions changed.");
    const config = await runtime.connect(plan, { signal });
    loaded = { key: key(plan), model: plan.modelId };
    lastUsed = clock();
    return { ...config, backend: "magnitude", gameMode: false };
  }
  function record(plan) {
    last = { engine: plan.magnitude ? "magnitude" : "desktop", model: plan.modelId, reason: plan.reason };
  }
  async function sweep(minutes) {
    if (!loaded || busy()) return;
    const limit = mode() === "balanced" && minutes > 0 ? Math.min(2, minutes) : minutes;
    if (!prefs().magnitudeEnabled || gaming() || ["critical", "constrained"].includes(level()) ||
        (limit > 0 && clock() - lastUsed >= limit * 60000)) await unload();
  }
  async function compare(signal) {
    const model = selected();
    const check = () => {
      signal.throwIfAborted();
      if (!allowed()) throw Error("Leave Game Mode and wait for free memory to compare engines.");
      const item = selected();
      if (!model || model.id !== item?.id || model.sha256 !== item?.sha256)
        throw Error("Choose one downloaded library model and keep it selected during the comparison.");
    };
    let fingerprint;
    const result = {};
    for (const benchmark of ["desktop", "magnitude"]) {
      check();
      if (busy()) throw Error("Wait for the active local reply to finish.");
      let start;
      const session = await begin({ provider: "library", model: model.id, resourceFallback: false },
        { benchmark, onBenchmarkStart: () => { start = clock(); }, signal, kind: "foreground", deferIfWaiting: true });
      try {
        const id = key(session.plan);
        if (session.plan.sha256 !== model.sha256 || (fingerprint && id !== fingerprint) ||
            (session.config.backend === "magnitude") !== (benchmark === "magnitude")) throw Error("Model or hardware changed during comparison.");
        fingerprint = id;
        result[benchmark] = await measure(session, start, { clock, signal, check, request });
      } finally {
        session.release();
      }
    }
    check();
    const rows = [{ ...result, key: fingerprint }, ...scores().filter(x => x?.key !== fingerprint)].slice(0, 10);
    updateState(s => { s.settings.inferenceScores = rows; s.settings.magnitudeEnabled = true; });
  }
  async function status() {
    const model = selected();
    const score = model && scores().find(x => typeof x?.key === "string" &&
      x.key.startsWith([version, process.platform, process.arch, ""].join("/")) && x.key.endsWith("/" + model.sha256));
    const state = await runtime.status();
    return { mode: mode(), game: gaming(), enabled: prefs().magnitudeEnabled === true,
      supported: state.supported, windows: state.windows, installed: state.installed, corrupt: state.corrupt, model: model?.name, last,
      comparison: validScore(score?.desktop) && validScore(score?.magnitude)
        ? { desktop: score.desktop, magnitude: score.magnitude } : null, task: operation?.action };
  }
  async function rpc(action, p = {}) {
    if (action === "inferenceStatus") return status();
    if (action === "cancelInferenceTest") {
      const task = operation;
      task?.controller.abort();
      await task?.finished;
      return status();
    }
    if (operation) throw Error("Finish or cancel the current operation first.");
    if (action === "inferenceMode") {
      if (!MODES.includes(p.mode)) throw Error("Choose an inference mode.");
      updateState(s => { s.settings.inferenceMode = p.mode; });
      await sweep(0);
    } else if (action === "disableMagnitude") {
      updateState(s => { s.settings.magnitudeEnabled = false; });
      await sweep(0);
    } else if (action === "installMagnitude" || action === "compareInference") {
      const controller = new AbortController();
      const signal = shutdown ? AbortSignal.any([shutdown, controller.signal]) : controller.signal;
      let finish;
      operation = { action, controller, finished: new Promise(resolve => { finish = resolve; }) };
      try {
        if (action === "installMagnitude") await runtime.install({ signal });
        else await compare(signal);
      } finally {
        try { if (!busy() && !prefs().magnitudeEnabled && loaded) await unload(); }
        finally { operation = null; finish(); }
      }
    } else throw Error("Unknown inference setting.");
    return status();
  }
  return { prepare, connect, allowed, unload, record, sweep, rpc, gaming,
    current: () => loaded && runtime.current() ? loaded.model : null,
    touch: () => { lastUsed = clock(); },
    resident: plan => loaded && loaded.key === key(plan) && runtime.current() ? { hostOwned: true, plan } : undefined };
}

module.exports = { chooseEngine, createInferenceManager, requestOptions };
