// Models page: hardware-matched local models.
// Shows GPU and system memory, a recommended model, and every catalog or Hugging Face model as a row that
// says whether it fits this computer (or how much more memory it needs). Downloads and verification reuse
// the existing `library` and `setup` IPC calls.
import { gpuOf, gpuApi } from "./os.js";

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
function btn(title, run, primary = false) {
  const b = el("button", primary ? "btn primary" : "btn", title);
  b.type = "button";
  b.onclick = run;
  return b;
}
const gib = (bytes) => (Number(bytes) / 1073741824).toFixed(1) + " GiB";
const gibMiB = (mib) => (Number(mib) / 1024).toFixed(1) + " GiB";

// Memory budget the runtime can use for weights: mirrors src/hardware.cjs recommendModel.
export function memoryBudget(hw) {
  if (!hw) return 0;
  const dev = gpuOf(hw);
  if (dev) return Math.min(dev.freeMiB * 0.82, dev.freeMiB - 1600);
  const free = hw.availableRamMiB || hw.ramMiB || 0;
  return free - Math.max(1600, free * 0.33);
}
export function modelSizeMiB(s) {
  const bytes = Number(s?.totalBytes || s?.bytes || s?.size || (s?.sizeMiB || 0) * 1048576);
  return bytes / 1048576;
}
export function fitFor(s, hw) {
  if (!s || !hw) return null;
  const budget = memoryBudget(hw),
    mib = modelSizeMiB(s);
  return { ok: mib <= budget, budget, mib, headroomMiB: budget - mib };
}
// Quantization from labels or file names such as "Q4_K_M" or "IQ2_XS".
export function quantOf(s) {
  const m = String((s?.label || "") + " " + (s?.file || "")).match(/\b(I?Q\d(?:_[A-Z0-9]+)*|F16|BF16|F32)\b/i);
  return m ? m[1].toUpperCase() : "";
}
function familyOf(s) {
  const text = String(s?.label || s?.repo || s?.file || "?");
  const known = text.match(/qwen|llama|gemma|mistral|phi|deepseek|glm|granite|smol/i);
  return (known ? known[0] : text).slice(0, 1).toUpperCase();
}

export async function mountLibrary(root, app, { onFinish } = {}) {
  const panel = el("section", "panel stack model-library");
  const head = el("div", "models-head");
  head.append(el("h2", "", "Hardware-matched local models"));
  panel.append(head);
  root.append(panel);

  // Selection state. `model` keeps the old select-like shape so the flows below stay unchanged.
  const model = { value: "", disabled: false };
  const info = el("div", "hardware-summary"),
    resourceStatus = el("small", "resource-status muted"),
    path = el("code"),
    status = el("p", "status"),
    source = el("small", "source-chip"),
    details = el("p", "model-details muted"),
    list = el("div", "model-list"),
    featured = el("div", "model-featured"),
    warn = el("div", "memory-warning");
  panel.append(resourceStatus);
  const fallbackLabel = el("label", "row model-resource-choice");
  const fallback = el("input"); fallback.type = "checkbox"; fallback.checked = true;
  fallbackLabel.append(fallback, document.createTextNode("Use a smaller local model when other apps need memory"));
  panel.append(fallbackLabel, el("small", "muted", "Background work waits when memory is tight. Active replies finish first. Image requests keep a vision model; nothing switches to a paid service."));
  app.settings("get").then(s => { fallback.checked = s.resourceFallback !== false; }).catch(() => {});
  fallback.onchange = async () => { try { await app.settings("resourceFallback", {enabled:fallback.checked}); } catch(e) { fallback.checked = !fallback.checked; app.notify?.(e.message); } };
  warn.hidden = true;
  status.setAttribute("role", "status");
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-label", "Local model");
  const folder = btn("Choose drive or folder", () =>
    run(async () => {
      const changed = await app.library("chooseDirectory");
      if (!changed.cancelled) await refresh(true);
    }),
  );
  const actions = el("div", "row model-actions"),
    storage = el("div", "row model-storage");
  storage.append(el("span", "model-storage-label", "Model folder"), path, folder);
  let library,
    recommended,
    hw,
    proof = null,
    busy = false,
    operation = "",
    timer,
    specs = new Map(),
    external = new Map();

  const pick = btn(
    "Download and test",
    () =>
      run(async () => {
        const spec = specs.get(model.value);
        if (!spec) throw Error("Choose a model first.");
        proof = null;
        operation = crypto.randomUUID();
        const id = spec.id;
        status.textContent = "Verifying model files on the selected drive…";
        progress.hidden = false;
        progress.removeAttribute("value");
        const poll = async () => {
          try {
            const p = await app.library("status", { operationId: operation });
            if (p?.total && p.bytes != null) {
              progress.max = p.total;
              progress.value = p.bytes;
              status.textContent = (p.phase || "Checking model files") + " · " + gib(p.bytes) + " / " + gib(p.total);
            }
          } catch {}
        };
        timer = setInterval(poll, 700);
        cancel.hidden = false;
        try {
          await app.library("download", { id, operationId: operation });
        } finally {
          clearInterval(timer);
          operation = "";
          cancel.hidden = true;
          progress.hidden = true;
        }
        status.textContent = "Loading the model and requesting a real reply…";
        proof = await app.setup("verify", { provider: "library", id });
        status.textContent =
          "Verified on " +
          (proof.device || proof.backend) +
          " · " +
          (proof.offload ? proof.offload + " layers on GPU · " : "") +
          (proof.replyMs / 1000).toFixed(1) +
          "s · " +
          proof.reply;
        use.hidden = false;
        unload.hidden = false;
      }),
    true,
  );
  const unload = btn("Unload running model", () =>
    run(async () => {
      await app.library("unload");
      await refresh(true);
      status.textContent = "Model unloaded. The next local chat reloads your selected model.";
    }),
  );
  unload.hidden = true;
  const cancel = btn("Cancel transfer", async () => {
    if (operation) await app.library("cancel", { operationId: operation });
  });
  cancel.hidden = true;
  const use = btn(
    "Use verified model",
    () =>
      run(async () => {
        if (!proof) return;
        await app.setup("finish", { provider: "library", id: proof.libraryId, model: proof.model });
        app.notify("Local model selected.");
        if (onFinish) onFinish();
        else {
          await refresh(true);
          status.textContent = "Selected for local chat.";
        }
      }),
    true,
  );
  use.hidden = true;
  const progress = el("progress");
  progress.hidden = true;

  const browse = el("details", "hf-search");
  browse.append(el("summary", "", "Browse Hugging Face"));
  const query = el("input");
  query.placeholder = "Search public GGUF models";
  query.setAttribute("aria-label", "Hugging Face search");
  const found = el("div", "stack"),
    hubStatus = el("p", "muted");
  const search = btn("Search Hugging Face", () =>
    run(async () => {
      found.replaceChildren();
      hubStatus.textContent = "Searching…";
      const response = await app.library("search", { query: query.value });
      const repos = Array.isArray(response) ? response : response.items || response.models || [];
      hubStatus.textContent = repos.length + " public repositories";
      for (const item of repos) {
        const repo = typeof item === "string" ? item : item.id || item.repo;
        found.append(
          btn(repo, () =>
            run(async () => {
              const response = await app.library("files", { repo });
              const files = Array.isArray(response) ? response : response.files || [];
              found.replaceChildren();
              hubStatus.textContent = repo + " · " + files.length + " single-file GGUF options";
              for (const f of files) {
                const name = f.file || f.filename;
                found.append(
                  btn(name + " · " + gib(f.size || f.bytes || f.sizeMiB * 1048576), () => {
                    external.set(f.id, f);
                    fill(f.id);
                    browse.open = false;
                  }),
                );
              }
            }),
          ),
        );
      }
    }),
  );
  query.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      search.click();
    }
  });
  browse.append(query, search, hubStatus, found);
  actions.append(pick, cancel, use, unload);

  const meters = el("div", "memory-meters"),
    recheck = btn("Recheck memory", () => run(() => refresh(true, true)));
  recheck.classList.add("memory-recheck");
  const selectedCard = el("div", "model-selected");
  selectedCard.append(source, details, actions, progress, status);
  const filterBar = el("label", "model-filter");
  const onDisk = el("input");
  onDisk.type = "checkbox";
  onDisk.setAttribute("role", "switch");
  onDisk.onchange = () => fill(model.value);
  filterBar.append(onDisk, el("span", "", "On this computer only"));
  panel.append(info, meters, warn, featured, storage, filterBar, list, selectedCard, browse);

  function setSelected(id, focus) {
    model.value = id;
    for (const row of list.querySelectorAll(".model-row")) {
      const on = row.dataset.id === id;
      row.setAttribute("aria-checked", String(on));
      row.tabIndex = on ? 0 : -1;
      if (on && focus) row.focus();
    }
    changed();
  }
  list.addEventListener("keydown", (e) => {
    const rows = [...list.querySelectorAll(".model-row:not([aria-disabled='true'])")];
    const i = rows.findIndex((r) => r.dataset.id === model.value);
    let next = null;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = rows[(i + 1) % rows.length];
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = rows[(i - 1 + rows.length) % rows.length];
    else if (e.key === "Home") next = rows[0];
    else if (e.key === "End") next = rows.at(-1);
    if (!next || model.disabled) return;
    e.preventDefault();
    setSelected(next.dataset.id, true);
  });

  function changed() {
    proof = null;
    use.hidden = true;
    const s = specs.get(model.value),
      f = fitFor(s, hw);
    source.textContent = s ? [s.repo, s.file, (s.revision || "").slice(0, 10)].filter(Boolean).join(" · ") : "";
    details.textContent = s
      ? `${s.license || "License: see publisher model card"} · ${gib(s.totalBytes || s.bytes || s.sizeMiB * 1048576)} · ${f?.ok ? "Fits current memory budget" : "Unavailable: exceeds current memory budget"}` + (s.projector ? " · Optional vision: includes a verified image projector. Select this model for a room agent, then attach an image." : "")
      : "";
    status.textContent = "";
    pick.textContent = s?.installed ? "Test model" : "Download and test";
    pick.disabled = !s || (!s.installed && !f?.ok) || (!s.installed && !s.sha256);
  }

  function row(s) {
    const f = fitFor(s, hw);
    const unavailable = !!(f && !f.ok && !s.installed);
    const r = el("div", "model-row");
    r.dataset.id = s.id;
    r.setAttribute("role", "radio");
    r.setAttribute("aria-checked", "false");
    r.tabIndex = -1;
    if (unavailable) r.setAttribute("aria-disabled", "true");
    const tile = el("span", "model-tile", familyOf(s));
    tile.setAttribute("aria-hidden", "true");
    const body = el("div", "model-row-body");
    const title = el("div", "model-row-title");
    title.append(el("strong", "", s.label || s.file));
    if (s.id === recommended?.id) title.append(el("span", "model-chip is-rec", "Recommended"));
    if (s.id === library?.selected) title.append(el("span", "model-chip is-on", "Selected"));
    else if (s.installed) title.append(el("span", "model-chip", "On disk"));
    if (library?.running && s.id === library.running) title.append(el("span", "model-chip is-live", "Running"));
    const engine = "llama.cpp · " + gpuApi(hw);
    const meta = el(
      "div",
      "model-row-meta",
      [gib(s.totalBytes || s.bytes || s.size || s.sizeMiB * 1048576), quantOf(s), s.projector ? "Text + vision" : engine, s.license].filter(Boolean).join(" · "),
    );
    const fit = el("div", "model-row-fit");
    if (f) {
      fit.dataset.fit = unavailable ? "no" : f.ok ? "yes" : "disk";
      fit.textContent = unavailable
        ? "Needs " + gibMiB(-f.headroomMiB) + " more memory"
        : f.ok
          ? "Fits · " + gibMiB(f.headroomMiB) + " headroom"
          : "On disk · may not fit in memory now";
    }
    body.append(title, meta);
    r.append(tile, body, fit);
    r.setAttribute("aria-label", (s.label || s.file) + (unavailable ? ", needs more memory" : ""));
    r.addEventListener("click", () => {
      if (!unavailable && !model.disabled) setSelected(s.id, false);
    });
    if (!s.installed) return r;
    // On-disk models can be loaded into memory now, or unloaded to free it.
    const wrap = el("div", "model-row-wrap");
    const acts = el("div", "model-row-actions");
    const live = library?.running === s.id;
    const toggle = btn(live ? "Unload" : "Load", () =>
      run(async () => {
        if (live) await app.library("unload");
        else {
          status.textContent = "Loading " + (s.label || s.file) + " into memory…";
          await app.library("load", { id: s.id });
        }
        await refresh(true);
        status.textContent = live ? "Model unloaded." : (s.label || s.file) + " is loaded.";
      }),
    );
    toggle.setAttribute("aria-label", (live ? "Unload " : "Load ") + (s.label || s.file));
    acts.append(toggle);
    wrap.append(r, acts);
    return wrap;
  }

  function fill(id) {
    specs = new Map([...(library?.catalog || []), ...external.values()].map((s) => [s.id, s]));
    const all = [...specs.values()];
    // Models that fit come first (largest first), then on-disk ones, then those needing more memory.
    const rank = (s) => {
      const f = fitFor(s, hw);
      return f && !f.ok && !s.installed ? 1 : 0;
    };
    all.sort((a, b) => rank(a) - rank(b) || modelSizeMiB(b) - modelSizeMiB(a));
    list.replaceChildren();
    const local = onDisk.checked;
    const available = all.filter((s) => rank(s) === 0 && (!local || s.installed)),
      blocked = local ? [] : all.filter((s) => rank(s) === 1);
    if (available.length) list.append(el("h3", "model-list-title", "Available on this computer"), ...available.map(row));
    if (blocked.length) list.append(el("h3", "model-list-title", "Needs more memory"), ...blocked.map(row));
    if (!all.length) list.append(el("p", "muted", "No models in the catalog yet. Search Hugging Face below."));
    else if (local && !available.length) list.append(el("p", "muted", "No models are downloaded to this computer yet."));
    const first = id || recommended?.id || library?.selected || available[0]?.id || "";
    setSelected(specs.has(first) ? first : available[0]?.id || "", false);
  }

  async function run(fn) {
    if (busy) return;
    busy = true;
    model.disabled = folder.disabled = pick.disabled = use.disabled = search.disabled = true;
    list.setAttribute("aria-busy", "true");
    try {
      await fn();
    } catch (e) {
      status.textContent = e.message;
      app.notify(e.message);
    } finally {
      busy = false;
      list.removeAttribute("aria-busy");
      model.disabled = folder.disabled = use.disabled = search.disabled = false;
      const item = specs.get(model.value);
      pick.disabled = !item || (!item.installed && (!fitFor(item, hw)?.ok || !item.sha256));
    }
  }

  function meter(label, total, free, note) {
    if (!total) return;
    const used = Math.max(0, total - free);
    const pct = Math.min(100, Math.round((used / total) * 100));
    const cell = el("div", "memory-meter");
    const top = el("div", "memory-meter-top");
    top.append(el("strong", "", label), el("span", "muted", gibMiB(used) + " of " + gibMiB(total) + " in use"));
    const bar = el("div", "memory-bar");
    bar.setAttribute("role", "meter");
    bar.setAttribute("aria-label", label + " in use");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", String(Math.round(total)));
    bar.setAttribute("aria-valuenow", String(Math.round(used)));
    const fillBar = el("span");
    fillBar.style.width = pct + "%";
    fillBar.dataset.level = pct >= 85 ? "high" : pct >= 60 ? "mid" : "low";
    bar.append(fillBar);
    const foot = el("small", "muted", gibMiB(free) + " free" + (note ? " · " + note : ""));
    cell.append(top, bar, foot);
    meters.append(cell);
  }

  async function refresh(detect = true, forceHardware = false) {
    const previous = model.value;
    library = await app.library("list");
    path.textContent = library.directory;
    unload.hidden = !library.running;
    if (detect) {
      if (forceHardware) await app.library("hardware", { refresh: true });
      const [hardware, choice] = await Promise.all([app.library("hardware"), app.library("recommend")]);
      hw = hardware;
      recommended = choice?.model || choice;
      const dev = gpuOf(hw);
      info.replaceChildren(
        el("strong", "", dev ? dev.name : "CPU inference"),
        el(
          "span",
          "muted",
          [
            (hw.availableRamMiB / 1024).toFixed(1) + " of " + (hw.ramMiB / 1024).toFixed(1) + " GiB RAM free",
            dev ? (dev.freeMiB / 1024).toFixed(1) + " GiB GPU memory free" : "CPU memory budget",
            gpuApi(hw),
          ].join(" · "),
        ),
      );
      resourceStatus.textContent = "Resource monitor: checking fresh main-process headroom…";
      meters.replaceChildren();
      if (dev) meter("GPU memory", dev.memoryMiB, dev.freeMiB, "models run here");
      meter("System memory", hw.ramMiB, hw.availableRamMiB, dev ? "" : "models run here");
      meters.append(recheck);

      // Explain a tight memory budget the way Linger does: what is using memory and what to do.
      const budget = memoryBudget(hw);
      const smallest = Math.min(...(library.catalog || []).map(modelSizeMiB).filter((n) => n > 0));
      warn.replaceChildren();
      const usedByOthers = dev ? dev.memoryMiB - dev.freeMiB : 0;
      if (Number.isFinite(smallest) && budget < smallest) {
        warn.hidden = false;
        warn.dataset.level = "block";
        warn.append(
          el("strong", "", "Not enough free memory for any model"),
          el(
            "span",
            "",
            dev && usedByOthers > 0
              ? `Other apps hold ${gibMiB(usedByOthers)} of GPU memory. Close some, then recheck.`
              : "Close other apps to free memory, then recheck.",
          ),
        );
      } else if (dev && usedByOthers > dev.memoryMiB * 0.25) {
        warn.hidden = false;
        warn.dataset.level = "info";
        warn.append(
          el("strong", "", "Free GPU memory for larger models"),
          el("span", "", `Other apps hold ${gibMiB(usedByOthers)} of GPU memory (${gibMiB(dev.freeMiB)} free). Close some, then recheck.`),
        );
      } else warn.hidden = true;

      const disk = library.freeDiskMiB ? gibMiB(library.freeDiskMiB) + " free on this drive" : "";
      featured.replaceChildren();
      if (recommended?.id) {
        const card = el("div", "model-featured-card");
        card.append(el("span", "model-featured-label", "Recommended fit for this computer"));
        const name = el("strong", "", recommended.label);
        const why = el("span", "muted", [choice.reason || "Largest catalog model within the current memory estimate", disk].filter(Boolean).join(" · "));
        card.append(name, why);
        const choose = btn("Select", () => setSelected(recommended.id, true));
        featured.append(card, choose);
      } else featured.append(el("p", "muted", "No catalog model fits the current memory budget." + (disk ? " " + disk + "." : "")));
    }
    fill(previous || library.selected || recommended?.id);
    const active = await app.library("status", {}).catch(() => ({ active: false }));
    if (!active.active) return;
    operation = active.operationId;
    cancel.hidden = false;
    progress.hidden = false;
    pick.disabled = model.disabled = folder.disabled = true;
    clearInterval(timer);
    timer = setInterval(async () => {
      if (!root.isConnected) {
        clearInterval(timer);
        return;
      }
      try {
        const p = await app.library("status", { operationId: operation });
        if (p.active) {
          progress.max = p.total;
          progress.value = p.bytes;
          status.textContent = p.phase + " · " + gib(p.bytes) + " / " + gib(p.total);
        } else {
          clearInterval(timer);
          operation = "";
          cancel.hidden = progress.hidden = true;
          model.disabled = folder.disabled = false;
          library = await app.library("list");
          fill(previous || active.id);
          status.textContent = "Transfer ended. Run the model check to verify a reply.";
        }
      } catch (e) {
        clearInterval(timer);
        status.textContent = e.message;
      }
    }, 700);
  }
  pick.disabled = true;
  status.textContent = "Detecting graphics hardware and memory…";
  try {
    await refresh();
  } catch (e) {
    status.textContent = e.message;
    folder.disabled = false;
  }
  const showResource = (state) => {
    if (!state || typeof state !== "object") return;
    const level = String(state.level || "unknown");
    resourceStatus.textContent = level === "normal"
      ? "Resource monitor: normal headroom"
      : level === "unknown"
        ? "Resource monitor: waiting for fresh main-process headroom"
        : "Resource monitor: " + level + " headroom · idle local models may be released sooner";
    resourceStatus.title = String(state.reason || "");
  };
  app.settings("resourceState").then(showResource).catch(() => {});
  app.onResourceState?.(showResource);
}
