const el = (tag, cls, text) => {
  const item = document.createElement(tag);
  item.className = cls || "";
  if (text !== undefined) item.textContent = text;
  return item;
};
function button(text, fn) {
  const b = el("button", "btn", text);
  b.type = "button";
  b.onclick = async () => { b.disabled = true; try { await fn(); } finally { if (!b.dataset.renderManaged) b.disabled = false; } };
  return b;
}
function managedButton(text, fn) {
  const b = button(text, fn);
  b.dataset.renderManaged = "true";
  return b;
}
const inferenceModes = [
  ["automatic", "Automatic · 4 turns"],
  ["balanced", "Balanced · 2 turns"],
  ["performance", "Performance · 10 turns"],
  ["gaming", "Gaming · CPU"],
];
function inferenceAvailability(error) {
  const reason = error?.message || "Inference Manager is unavailable in this build.";
  return { available: false, supported: false, installed: false, enabled: false, mode: "automatic", reason };
}
export async function mountRuntimes(root, app, { embedded = false } = {}) {
  const page = el("div", "stack"), status = el("p", "status"), list = el("div","stack");
  status.setAttribute("role", "status");
  page.append(embedded ? el("h3", "", "Runtimes on this PC") : el("h1", "", "Runtimes"), status, list);
  root.replaceChildren(page);
  const section = title => { const s = el("section","panel stack"); s.append(el("h2","",title)); list.append(s); return s; };
  let panelCleanup = () => {};
  let mountDisposed = false;
  async function load(action = "inventory") {
    if (mountDisposed) return;
    panelCleanup();
    const response = await app.desktopRuntimes(action);
    const data = response.inventory || response;
    list.replaceChildren();
    status.textContent = response.inventory ? (response.ok ? "Bundled inference files found." : "Missing components: " + response.missing.join(", ")) : "";
    const agent = section("Conversation runtime");
    agent.append(el("p","muted","Choose how local conversations use workspace tools."));
    for (const [mode,title] of [["prime","Prime Agent"],["desktop","Direct model"],["pi","Pi · local tool calling"]]) {
      const active = data.mode === mode;
      const b = button(title + (active ? " · selected" : ""),async () => {
        try { await app.desktopRuntimes("setRuntime",{mode}); await load(); } catch (e) { status.textContent = e.message; }
      });
      b.disabled = active;
      agent.append(b);
    }
    const builtins = section("Installed with Agoragentic");
    for (const x of data.builtins) {
      const row=el("div","runtime-row");
      row.append(el("strong","",x.label),el("span","muted",x.present ? x.version || "Installed" : "Missing"));
      builtins.append(row);
    }
    builtins.append(button("Verify bundled files",() => load("verify")));
    const inference = section("Inference Manager");
    const inferenceCopy = el("p", "muted", "Compare the built-in engine with Magnitude using local sample questions. A successful comparison enables automatic selection. If you already run Magnitude, connect it under Local model servers.");
    const launcherNotice = el("p", "muted", "The official launcher uses a temporary link in a new .magnitude folder in your user profile. Existing installations stay untouched.");
    launcherNotice.hidden = true;
    const comparisonNotice = el("p", "muted");
    const inferenceReason = el("p", "muted");
    const inferenceStatus = el("p", "muted");
    const inferenceModel = el("p", "muted");
    const inferenceComparison = el("p", "muted");
    const inferenceFeedback = el("p", "status");
    inferenceFeedback.setAttribute("role", "status");
    const modeLabel = el("label", "row");
    modeLabel.append(el("span", "", "Inference mode"));
    const mode = el("select");
    mode.setAttribute("aria-label", "Inference mode");
    for (const [value, label] of inferenceModes) mode.append(new Option(label, value));
    modeLabel.append(mode);
    const modeHint = el("p", "muted");
    const controls = el("div", "row");
    const install = managedButton("Download Magnitude from GitHub", () => runInference("installMagnitude"));
    const reinstall = managedButton("Reinstall Magnitude (replace corrupt archive)", () => runInference("installMagnitude"));
    const compare = managedButton("Compare this library model", () => runInference("compareInference"));
    const cancel = managedButton("Cancel inference test", () => runInference("cancelInferenceTest"));
    const disable = managedButton("Disable Magnitude", () => runInference("disableMagnitude"));
    controls.append(install, reinstall, compare, cancel, disable);
    inference.append(inferenceCopy, comparisonNotice, launcherNotice, inferenceReason, inferenceStatus, inferenceModel, inferenceComparison, modeLabel, modeHint, controls, inferenceFeedback);

    let inferenceState = inferenceAvailability();
    let inferenceRun = 0;
    let modelRevision = 0;
    let liveGame;
    let disposed = false;
    let unsubscribeModelState = null;
    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      inferenceRun++;
      unsubscribeModelState?.();
      unsubscribeModelState = null;
    };
    panelCleanup = cleanup;
    async function readInference() {
      if (typeof app.desktopRuntimes !== "function") return inferenceAvailability();
      try {
        const value = await app.desktopRuntimes("inferenceStatus");
        return { available: true, ...(value && typeof value === "object" ? value : {}) };
      } catch (error) { return inferenceAvailability(error); }
    }
    function renderInference() {
      const data = inferenceState;
      launcherNotice.hidden = !data.windows;
      comparisonNotice.hidden = !data.supported;
      comparisonNotice.textContent = (data.installed ? "" : "Download size is about " + (data.windows ? "274" : "183") + " MB. ") +
        "The first comparison can take several minutes. You can cancel it at any time.";
      const modeValue = inferenceModes.some(([value]) => value === data.mode) ? data.mode : "automatic";
      mode.value = modeValue;
      const descriptions = {
        automatic: "Automatic switches engines when it expects to save over 10% across four replies.",
        balanced: "Balanced looks for over 20% savings across two replies and releases idle Magnitude sooner.",
        performance: "Performance chooses the faster engine over ten replies. Background jobs can start Magnitude.",
        gaming: "Gaming runs new managed requests on the CPU so games can use the GPU.",
      };
      modeHint.textContent = descriptions[modeValue];
      const gameMessage = data.game || modeValue === "gaming" ? "Game Mode takes priority. Your external server selection stays the same." : "";
      const last = data.last?.engine ? `Last engine: ${data.last.engine}${data.last.reason ? ` — ${data.last.reason}` : "."}` : "";
      inferenceReason.textContent = gameMessage || last || data.reason || "Compare the selected library model before automatic use.";
      inferenceStatus.textContent = data.available === false
        ? "Inference Manager is unavailable. You can still use local model servers."
        : `Magnitude: ${data.supported === false ? "not supported on this computer" : data.installed ? "installed" : "not installed"}${data.enabled ? " · enabled for automatic selection" : " · opt-in"}.`;
      inferenceModel.textContent = data.model ? `Selected library model: ${data.model}.` : "Select a downloaded library model to compare engines.";
      inferenceComparison.textContent = data.comparison?.desktop && data.comparison?.magnitude
        ? `Last local comparison: Desktop ${data.comparison.desktop.coldMs} ms cold / ${data.comparison.desktop.medianTotalMs} ms median. Magnitude ${data.comparison.magnitude.coldMs} ms cold / ${data.comparison.magnitude.medianTotalMs} ms median.${data.enabled ? " Exact model match saved for automatic use." : ""}`
        : "No exact local comparison is saved for the selected library model.";
      const unavailable = data.available === false;
      const corrupt = data.corrupt === true || data.installStatus === "corrupt" || /corrupt|invalid archive|failed archive/i.test(String(data.reason || ""));
      mode.disabled = unavailable || !!data.task;
      install.hidden = corrupt;
      install.disabled = unavailable || data.supported === false || !!data.installed || !!data.task;
      reinstall.hidden = !corrupt && (!data.installed || data.enabled);
      reinstall.disabled = unavailable || data.supported === false || !!data.task;
      compare.disabled = unavailable || data.supported === false || !data.installed || !data.model || !!data.game || modeValue === "gaming" || !!data.task;
      cancel.hidden = !["installMagnitude", "compareInference"].includes(data.task);
      cancel.disabled = unavailable;
      disable.disabled = unavailable || !data.enabled || !!data.task;
    }
    async function runInference(action, payload) {
      inferenceFeedback.textContent = "";
      if (typeof app.desktopRuntimes !== "function") {
        inferenceState = inferenceAvailability();
        inferenceFeedback.textContent = inferenceState.reason;
        renderInference();
        return;
      }
      const runId = ++inferenceRun;
      const actionRevision = modelRevision;
      if (action !== "cancelInferenceTest") {
        if (action === "installMagnitude") inferenceFeedback.textContent = "Downloading and verifying Magnitude…";
        if (action === "compareInference") inferenceFeedback.textContent = "Testing both engines with local sample questions…";
        inferenceState = { ...inferenceState, task: action };
        renderInference();
      }
      try {
        const response = await app.desktopRuntimes(action, payload);
        if (runId !== inferenceRun) return;
        inferenceState = { ...inferenceState, task: undefined, corrupt: false, ...(response && typeof response === "object" ? response : {}) };
        if (modelRevision !== actionRevision && liveGame !== undefined) inferenceState.game = liveGame;
        if (action === "installMagnitude") inferenceFeedback.textContent = "Magnitude download completed. Compare the selected library model before enabling automatic use.";
        else if (action === "compareInference") inferenceFeedback.textContent = "Comparison completed using synthetic prompts only.";
        else if (action === "cancelInferenceTest") inferenceFeedback.textContent = "Inference test cancelled.";
        else if (action === "disableMagnitude") inferenceFeedback.textContent = "Magnitude disabled. The built-in engine remains available.";
      } catch (error) {
        if (runId !== inferenceRun) return;
        inferenceState = { ...inferenceState, task: undefined, corrupt: /archive changed/i.test(error.message) };
        if (modelRevision !== actionRevision && liveGame !== undefined) inferenceState.game = liveGame;
        inferenceFeedback.textContent = error?.message || "Inference action failed.";
      }
      renderInference();
    }
    mode.onchange = async () => {
      const previous = inferenceState.mode;
      await runInference("inferenceMode", { mode: mode.value });
      if (inferenceFeedback.textContent && inferenceState.available === false) mode.value = previous;
    };
    if (typeof app.onModelState === "function") {
      unsubscribeModelState = app.onModelState((state) => {
        if (disposed) return;
        if (!inference.isConnected) { cleanup(); return; }
        modelRevision++;
        liveGame = Boolean(state?.gameMode?.active);
        inferenceState = { ...inferenceState, game: liveGame };
        renderInference();
      }) || null;
    }
    const readAtRevision = modelRevision;
    const readState = await readInference();
    if (disposed) return;
    inferenceState = { ...inferenceState, ...readState };
    if (readAtRevision !== modelRevision || liveGame !== undefined) inferenceState.game = liveGame;
    renderInference();
    const local = section("Local model servers");
    local.append(el("p","muted",data.selectedServer.reason));
    const found = el("div","stack");
    local.append(el("p","muted","External servers are manual choices. Find one, test its advertised model, and select it. Game Mode keeps that choice."));
    local.append(button("Find local model servers", async () => {
      found.replaceChildren(el("p","muted","Finding local model servers…"));
      try {
        const results = await app.desktopRuntimes("discoverServers");
        found.replaceChildren();
        for (const x of results) {
          const row=el("div","stack");
          row.append(el("strong","",x.label),el("span","muted",x.reason));
          if (x.models?.length) {
            const select = el("select"); select.setAttribute("aria-label", x.label + " model");
            for (const model of x.models) select.append(new Option(model, model));
            const result = el("span","muted runtime-test-result");
            const use = el("div","runtime-test-actions");
            const test = button("Test selected model", async () => {
              test.disabled = true;
              select.disabled = true;
              use.replaceChildren();
              result.textContent = "Testing the selected model… The first reply may take time while it loads.";
              try {
                const checked = await app.desktopRuntimes("testServer",{id:x.id,model:select.value});
                result.textContent = checked.reason;
                if (checked.runnable) use.append(button("Use " + checked.model, async () => {
                  try { await app.desktopRuntimes("selectServer",{id:checked.id,proof:checked.proof,endpoint:checked.endpoint,model:checked.model}); await load(); }
                  catch(e) { status.textContent=e.message; }
                }));
              } catch(e) { status.textContent=e.message; }
              finally { test.disabled = false; select.disabled = false; }
            });
            select.onchange = () => { result.textContent = ""; use.replaceChildren(); };
            row.append(select, test, result, use);
          }
          found.append(row);
        }
      } catch(e) { found.textContent=e.message; }
    }),found);
    const shell = section("Project shell");
    shell.append(el("p","muted","Allow your agent to list files and summarize file types in an imported project with Windows PowerShell."));
    const projects = await app.desktopRuntimes("shellProjects");
    if(!projects.length)shell.append(el("p","muted","Import a folder in Projects & agents to enable its shell tools."));
    for(const project of projects){
      const label=el("label","row");
      const allow=el("input");allow.type="checkbox";allow.checked=project.enabled;
      allow.onchange=async()=>{try{await app.desktopRuntimes("configureShell",{id:project.id,enabled:allow.checked});}catch(e){allow.checked=!allow.checked;status.textContent=e.message;}};
      label.append(allow,document.createTextNode(project.name));shell.append(label);
    }
    const cli = section("Other tools on this PC");
    for (const x of data.external) cli.append(el("div","runtime-row",x.label+" · "+(x.detected?x.location:"Not found")));
  }
  await load();
  return () => { mountDisposed = true; panelCleanup(); };
}

