"use strict";
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: sleep } = require("node:timers/promises");
const { inspectHardware, recommendModel, recommendationDetails, gpuOf, deviceFor, withGpuReserve } = require("./hardware.cjs");
const { engineLayout } = require("./platform.cjs");
const MiB = 1048576;
const CATALOG = Object.freeze(
  require("./catalog.json").map((x) =>
    Object.freeze({ ...x, totalBytes: x.bytes + (x.projector?.bytes || 0), sizeMiB: (x.bytes + (x.projector?.bytes || 0)) / MiB }),
  ),
);
const safeRepo = (s) =>
  typeof s === "string" &&
  /^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(s) &&
  !s.includes("..") &&
  s.length <= 180;
const validFile = (s) =>
  typeof s === "string" &&
  s.length <= 240 &&
  s
    .split("/")
    .every((p) => /^[\w-][\w.-]{0,120}$/.test(p) && !p.includes("..")) &&
  /\.gguf$/i.test(s) &&
  !/(?:mmproj|[-.]\d{5}-of-\d{5})/i.test(s);
function cleanDirectory(dir) {
  if (typeof dir !== "string" || !path.isAbsolute(dir))
    throw Error("Choose an absolute model-library folder.");
  const resolved = path.resolve(dir);
  for (let curr = resolved; ; curr = path.dirname(curr)) {
    if (fs.existsSync(curr) && fs.lstatSync(curr).isSymbolicLink())
      throw Error("Choose a model folder without reparse points.");
    if (curr === path.dirname(curr)) break;
  }
  return resolved;
}
const resourceItem = (item) => item?.projector
  ? { ...item, bytes: item.totalBytes || item.bytes + item.projector.bytes, sizeMiB: (item.totalBytes || item.bytes + item.projector.bytes) / MiB }
  : item;
async function hashFile(file, signal, report) {
  const hash = createHash("sha256");
  let done = 0;
  for await (const data of fs.createReadStream(file, {
    highWaterMark: 2 * MiB,
    signal,
  })) {
    hash.update(data);
    done += data.length;
    report?.(done);
  }
  return hash.digest("hex");
}
async function fetchModel(fetchImpl, source, range, signal) {
  let url = new URL(source);
  for (let i = 0; i < 6; i++) {
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !(
        url.hostname === "huggingface.co" ||
        url.hostname.endsWith(".huggingface.co") ||
        url.hostname.endsWith(".hf.co")
      )
    )
      throw Error("Unexpected Hugging Face download host.");
    signal.throwIfAborted();
    const res = await fetchImpl(url, {
      headers: range ? { Range: range } : {},
      redirect: "manual",
      signal,
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get("location");
      await res.body?.cancel?.();
      if (!location) throw Error("Missing model download location.");
      url = new URL(location, url);
      continue;
    }
    return res;
  }
  throw Error("Too many model download redirects.");
}
async function transfer(spec, temp, fetchImpl, controller, report) {
  const size = spec.bytes,
    step = 16 * MiB,
    signal = controller.signal;
  const file = await fsp.open(temp, "wx");
  let next = 0,
    finished = 0;
  const url =
    "https://huggingface.co/" +
    spec.repo +
    "/resolve/" +
    spec.revision +
    "/" +
    spec.file.split("/").map(encodeURIComponent).join("/");
  const progress = new Map();
  function update() {
    report(finished + [...progress.values()].reduce((n, v) => n + v, 0));
  }
  async function worker() {
    while (next < size) {
      signal.throwIfAborted();
      const start = next;
      next += step;
      const end = Math.min(size, next) - 1;
      for (let attempt = 0; ; attempt++) {
        let received = 0;
        const attemptCtrl = new AbortController();
        try {
          const combined = AbortSignal.any([
            signal,
            attemptCtrl.signal,
            AbortSignal.timeout(120000),
          ]);
          const range = size > step ? "bytes=" + start + "-" + end : null;
          const res = await fetchModel(
            fetchImpl,
            url + (range ? "?slice=" + start + "&attempt=" + attempt : ""),
            range,
            combined,
          );
          if (
            !res.ok ||
            !res.body ||
            (range &&
              (res.status !== 206 ||
                res.headers.get("content-range") !==
                  "bytes " + start + "-" + end + "/" + size))
          )
            throw Error(
              "Hugging Face returned unexpected download data (HTTP " +
                res.status +
                ").",
            );
          for await (const block of res.body) {
            combined.throwIfAborted();
            if (received + block.length > end - start + 1)
              throw Error("Model transfer exceeded its pinned size.");
            let offset = 0;
            while (offset < block.length) {
              const wrote = await file.write(
                block,
                offset,
                block.length - offset,
                start + received + offset,
              );
              if (!wrote.bytesWritten)
                throw Error("Could not write model file.");
              offset += wrote.bytesWritten;
            }
            received += block.length;
            progress.set(start, received);
            update();
          }
          if (received !== end - start + 1)
            throw Error("Model transfer ended before the pinned size.");
          progress.delete(start);
          finished += received;
          update();
          break;
        } catch (e) {
          attemptCtrl.abort();
          progress.delete(start);
          signal.throwIfAborted();
          if (
            attempt >= 3 ||
            /unexpected .*host|exceeded its pinned size|ENOSPC|EACCES/i.test(
              e.message,
            )
          )
            throw e;
          await sleep(500 * 2 ** attempt, undefined, { signal });
        }
      }
    }
  }
  try {
    const outcomes = await Promise.allSettled(
      Array.from({ length: Math.min(4, Math.ceil(size / step)) }, () =>
        worker().catch((e) => {
          if (!signal.aborted) controller.abort(e);
          throw e;
        }),
      ),
    );
    const failure = outcomes.find((o) => o.status === "rejected");
    if (failure) throw signal.reason || failure.reason;
    await file.sync();
  } finally {
    await file.close();
  }
}
function createModelLibrary({
  getState,
  updateState,
  pickFolder,
  defaultDirectory,
  engine,
  resources,
  fetchImpl = fetch,
  hardware = () =>
    inspectHardware({
      // Windows lists Vulkan cards with the bundled Vulkan build; macOS reads the Apple GPU from the system.
      vulkanBinary:
        resources && engineLayout(resources).gpu?.backend === "vulkan" ? engineLayout(resources).gpu.binary : undefined,
    }),
  catalog = CATALOG,
  now = () => Date.now(),
}) {
  const discovered = new Map(),
    statCache = new Map();
  let op;
  let hardwareCache, hardwarePending;
  // Setup and the library ask for the same GPU/RAM data together. Share that
  // probe and briefly reuse it for display; loading a model still probes afresh.
  async function displayHardware(refresh = false) {
    if (hardwarePending) return hardwarePending;
    if (!refresh && hardwareCache && now() - hardwareCache.at < 15000) return hardwareCache.value;
    hardwarePending = Promise.resolve().then(hardware).then(value => {
      hardwareCache = { at: now(), value }; return value;
    }).finally(() => { hardwarePending = null; });
    return hardwarePending;
  }
  const state = () => getState().modelLibrary || {};
  const root = () => cleanDirectory(state().directory || defaultDirectory);
  const installed = () => state().models || {};
  const lookup = (id) =>
    catalog.find((x) => x.id === id) || discovered.get(id) || installed()[id];
  function present(item) {
    return (
      !!item?.path &&
      fs.existsSync(item.path) &&
      fs.lstatSync(item.path).isFile() &&
      (!item.projector || (!!item.projectorPath && fs.existsSync(item.projectorPath) && fs.lstatSync(item.projectorPath).isFile()))
    );
  }
  function checkPath(item) {
    if (
      !present(item) ||
      path.dirname(item.path) !== cleanDirectory(path.dirname(item.path))
    )
      throw Error(
        "The verified model file is unavailable on its original drive.",
      );
    return item.path;
  }
  async function confirmFile(item, signal, report) {
    const files = [{ path: checkPath(item), bytes: item.bytes, sha256: item.sha256, label: "model" }];
    if (item.projector) files.push({ path: item.projectorPath, bytes: item.projector.bytes, sha256: item.projector.sha256, label: "vision projector" });
    for (const file of files) {
      if (!file.path || !present({ path: file.path })) throw Error("The verified " + file.label + " file is unavailable.");
      const s = await fsp.stat(file.path);
      if (s.size !== file.bytes) throw Error("The " + file.label + " file size has changed.");
      const marker = [file.sha256, s.size, s.mtimeMs, s.ctimeMs].join("/");
      if (statCache.get(file.path) !== marker) {
        if ((await hashFile(file.path, signal, report)) !== file.sha256) throw Error("The " + file.label + " SHA-256 verification failed.");
        statCache.set(file.path, marker);
      }
    }
  }
  async function metadata(route) {
    const res = await fetchImpl("https://huggingface.co/api/models" + route, {
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw Error("Hugging Face returned HTTP " + res.status + ".");
    return res.json();
  }
  async function download(id, operationId = randomUUID()) {
    if (op) throw Error("A model transfer is already in progress.");
    const spec = lookup(id);
    if (!spec)
      throw Error("Choose a model from the catalog or search results.");
    const saved = installed()[id];
    if (saved?.bundled && spec.preferredStarter && spec.projector) {
      // Read-only app resources need neither a writable download folder nor disk space.
      const controller = new AbortController();
      op = { operationId, id, controller, bytes: 0, total: spec.totalBytes, phase: "Verifying" };
      try {
        const pair = { ...spec, path: saved.path, projectorPath: saved.projectorPath };
        await confirmFile(pair, controller.signal, n => { op.bytes = n; });
        controller.signal.throwIfAborted();
        return { id, path: pair.path, projectorPath: pair.projectorPath, bytes: spec.totalBytes, verified: true, reused: true, bundled: true };
      } finally { op = undefined; }
    }
    const dir = root();
    await fsp.mkdir(dir, { recursive: true });
    cleanDirectory(dir);
    if (op) throw Error("A model transfer is already in progress.");
    const localName = catalog.some((c) => c.id === id) ? spec.file : spec.sha256.slice(0, 16) + "-" + path.posix.basename(spec.file);
    const current = installed()[id];
    // A user may already have placed a pinned pair in its publisher-named
    // subfolder on the selected drive. Inspect only that exact location and
    // verify both digests below; never recursively scan other drives.
    const leaf = String(spec.repo || "").split("/").at(-1);
    const nested = spec.projector && /^[A-Za-z0-9._-]+$/.test(leaf || "") && ![".",".."].includes(leaf)
      ? path.join(dir, leaf) : null;
    const reuseDirectory = nested && fs.existsSync(path.join(nested, localName)) && fs.existsSync(path.join(nested, spec.projector.file)) ? nested : dir;
    const target = present(current) ? current.path : path.join(reuseDirectory, localName);
    const projectorTarget = spec.projector
      ? (present(current) ? current.projectorPath : path.join(reuseDirectory, spec.projector.file))
      : null;
    const artifacts = [{ ...spec, path: target, label: "model" }];
    if (spec.projector) artifacts.push({ ...spec.projector, path: projectorTarget, repo: spec.repo, revision: spec.revision, label: "vision projector" });
    const controller = new AbortController(),
      signal = controller.signal;
    const totalBytes = artifacts.reduce((n, artifact) => n + artifact.bytes, 0);
    op = {
      operationId,
      id,
      controller,
      bytes: 0,
      total: totalBytes,
      phase: "Verifying",
    };
    const report = (n) => {
      op.bytes = n;
    };
    try {
      let reused = true;
      const disk = await fsp.statfs(dir);
      if (disk.bavail * disk.bsize < totalBytes + 256 * MiB)
          throw Error(
            "The model drive needs " +
              ((totalBytes + 256 * MiB) / MiB / 1024).toFixed(1) +
              " GiB free.",
          );
      let offset = 0;
      for (const artifact of artifacts) {
        const temp = path.join(dir, "." + randomUUID() + ".partial");
        try {
          if (fs.existsSync(artifact.path)) {
            await confirmFile({ path: artifact.path, bytes: artifact.bytes, sha256: artifact.sha256 }, signal, (n) => report(offset + n));
          } else {
            reused = false;
            op.phase = "Downloading";
            await transfer(artifact, temp, fetchImpl, controller, (n) => report(offset + n));
            op.phase = "Verifying";
            if ((await hashFile(temp, signal, (n) => report(offset + n))) !== artifact.sha256) throw Error("The " + artifact.label + " SHA-256 verification failed.");
            signal.throwIfAborted();
            try { await fsp.link(temp, artifact.path); }
            catch (error) {
              if (process.platform !== "win32" || !["EPERM", "ENOTSUP", "EINVAL", "ENOSYS"].includes(error.code)) throw error;
              const exec = require("node:util").promisify(require("node:child_process").execFile);
              await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; [IO.File]::Move($env:AGORA_MODEL_TEMP,$env:AGORA_MODEL_FINAL)"], { windowsHide: true, env: { ...process.env, AGORA_MODEL_TEMP: temp, AGORA_MODEL_FINAL: artifact.path } });
            }
          }
        } finally { await fsp.rm(temp, { force: true }).catch(() => {}); }
        offset += artifact.bytes;
      }
      signal.throwIfAborted();
      const entry = { ...spec, path: target, ...(spec.projector ? { projectorPath: projectorTarget } : {}) };
      await confirmFile(entry, signal, report);
      updateState((s) => {
        s.modelLibrary ??= {};
        s.modelLibrary.models ??= {};
        s.modelLibrary.models[id] = {
          ...entry,
          verifiedAt: new Date().toISOString(),
        };
      });
      return { id, path: target, ...(spec.projector ? { projectorPath: projectorTarget } : {}), bytes: totalBytes, verified: true, reused };
    } finally { op = undefined; }
  }
  async function rpc(action, p = {}) {
    const dir = root();
    if (action === "list") {
      const items = new Map(
        [...catalog, ...Object.values(installed())].map((x) => [x.id, x]),
      );
      let freeDiskMiB;
      try {
        const disk = await fsp.statfs(
          fs.existsSync(dir) ? dir : path.dirname(dir),
        );
        freeDiskMiB = Math.floor((disk.bavail * disk.bsize) / MiB);
      } catch {
        freeDiskMiB = null;
      }
      return {
        directory: dir,
        running: engine.current?.()?.model || null,
        freeDiskMiB,
        selected: state().selected || "",
        catalog: [...items.values()].map((x) => ({
          ...x,
          installed: present(installed()[x.id]),
        })),
      };
    }
    if (action === "load") {
      // Load an on-disk model into memory now. Chat keeps using the selected model and reloads it when needed.
      if (!installed()[p.id]) throw Error("Download this model before loading it.");
      const live = await rpc.connect({ id: p.id });
      return { running: live?.model || p.id };
    }
    if (action === "unload") {
      await engine.unload();
      return { unloaded: true };
    }
    if (action === "hardware") return displayHardware(!!p.refresh);
    if (action === "recommend") {
      await fsp.mkdir(dir, { recursive: true });
      const disk = await fsp.statfs(dir);
      const hw = await displayHardware(!!p.refresh);
      const availableDiskMiB = (disk.bavail * disk.bsize) / MiB;
      const details = recommendationDetails(
        hw,
        catalog.map((x) => ({ ...x, installed: present(installed()[x.id]), bundled: installed()[x.id]?.bundled === true })),
        availableDiskMiB,
        { preferStarter: true },
      );
      return details.model
        ? { ...details.model, recommendation: { reason: details.reason, budgetMiB: details.budgetMiB, availableDiskMiB, backend: hw.backend } }
        : null;
    }
    if (action === "chooseDirectory") {
      if (op) throw Error("Finish or cancel the active transfer first.");
      const pick = await pickFolder();
      if (!pick) return { cancelled: true };
      const directory = cleanDirectory(pick);
      await fsp.mkdir(directory, { recursive: true });
      await fsp.access(directory, fs.constants.W_OK);
      updateState((s) => {
        s.modelLibrary ??= {};
        s.modelLibrary.directory = directory;
      });
      return { directory };
    }
    if (action === "search") {
      const q = String(p.query || "")
        .trim()
        .slice(0, 120);
      if (!q) return [];
      const entries = await metadata(
        "?filter=gguf&limit=20&search=" + encodeURIComponent(q),
      );
      return entries
        .filter((x) => safeRepo(x.id) && !x.private && !x.gated)
        .map((x) => ({ repo: x.id }));
    }
    if (action === "files") {
      if (!safeRepo(p.repo)) throw Error("Invalid Hugging Face repository.");
      const m = await metadata("/" + p.repo + "?blobs=true");
      if (m.private || m.gated || !/^[a-f0-9]{40}$/.test(m.sha))
        throw Error("Choose a public, ungated GGUF repository.");
      const specs = [];
      for (const x of m.siblings || []) {
        if (
          !validFile(x.rfilename) ||
          !/^[a-f0-9]{64}$/.test(x.lfs?.sha256) ||
          !Number.isSafeInteger(x.size) ||
          x.size <= 0
        )
          continue;
        const s = {
          id: "hf-" + x.lfs.sha256,
          repo: p.repo,
          revision: m.sha,
          file: x.rfilename,
          bytes: x.size,
          sizeMiB: x.size / MiB,
          sha256: x.lfs.sha256,
          label: p.repo + " · " + x.rfilename,
          license: String(m.cardData?.license || "See publisher model card"),
        };
        discovered.set(s.id, s);
        specs.push(s);
        if (specs.length >= 160) break;
      }
      return specs;
    }
    if (action === "download") return download(p.id, p.operationId);
    if (action === "status") {
      const match = op && (!p.operationId || op.operationId === p.operationId);
      return match
        ? {
            active: true,
            operationId: op.operationId,
            id: op.id,
            bytes: op.bytes,
            total: op.total,
            phase: op.phase,
          }
        : { active: false };
    }
    if (action === "cancel") {
      if (!op || op.operationId !== p.operationId) return { cancelled: false };
      op.controller.abort(new Error("Transfer cancelled."));
      return { cancelled: true };
    }
    if (action === "select") {
      const item = installed()[p.id];
      await confirmFile(item);
      updateState((s) => {
        s.modelLibrary.selected = item.id;
      });
      return { id: item.id };
    }
    throw Error("Unknown model-library action.");
  }
  // Say what's actually short: how much is free, what the model needs, and whether it's this app or other programs.
  function memoryShort(h, item, live) {
    const gb = (mib) => (mib / 1024).toFixed(1) + " GB";
    const free = h.availableRamMiB ?? h.ramMiB, need = (item.totalBytes || item.bytes + (item.projector?.bytes || 0)) / MiB + 1600;
    const who = live ? "Another model is loaded in this app; it unloads when idle, or " : "Other programs are using most of your memory; ";
    const freeText = Number.isFinite(free) ? gb(free) : "too little";
    // On a graphics card the model goes to its memory, but loading still needs some free RAM.
    if (gpuOf(h) && free < 1300) return "Not enough free memory to start " + (item.name || item.id) + ": loading it needs at least 1.3 GB of free RAM and " + freeText + " is free. " + who + "close some apps and try again.";
    return "Not enough free memory to load " + (item.name || item.id) + ": it needs about " + gb(need) + " and " + freeText + " is free. " + who + "close some apps or choose a smaller model.";
  }
  // Where and how a library model would run (GPU or CPU), without loading it. `reserveMiB` keeps GPU memory free for
  // another model already resident (the other lane).
  rpc.plan = async ({ id, reserveMiB = 0, preferCpu = false, vision = false, resourcePlanning = false } = {}) => {
    const item = installed()[id];
    if (!item) throw Error("That model isn't downloaded.");
    await confirmFile(item);
    if (vision && !item.projector) throw Error("This model cannot read images. Choose Liquid Fusion VL in Models for this agent.");
    const h = await hardware();
    const gpu = withGpuReserve(h, reserveMiB);
    const sized = vision ? resourceItem(item) : { ...item, sizeMiB: item.bytes / MiB }, fitsGPU = !preferCpu && gpu && (resourcePlanning || recommendModel(gpu, [sized]));
    const base = { modelPath: item.path, modelId: item.id, sha256: item.sha256, sizeMiB: sized.sizeMiB, ...(vision ? { projectorPath: item.projectorPath, vision: true } : {}) };
    if (fitsGPU) return { ...base, backend: h.backend, device: deviceFor(h) };
    if (!resourcePlanning && !recommendModel({ ...h, backend: "cpu" }, [sized])) throw Error("Available memory is below the estimated model requirement. Choose a smaller model.");
    return { ...base, backend: "cpu" };
  };
  rpc.connect = async ({ id, vision = false } = {}) => {
    const item = installed()[id || state().selected];
    await confirmFile(item);
    const live = engine.current?.();
    if (vision && !item.projector) throw Error("This model cannot read images. Choose Liquid Fusion VL in Models for this agent.");
    if (live?.model === item.id && Boolean(live.vision) === vision) { engine.touch?.(); return live; }
    const h = await hardware();
    const sized = vision ? resourceItem(item) : { ...item, sizeMiB: item.bytes / MiB };
    const fitsGPU = gpuOf(h) && recommendModel(h, [sized]);
    const fitsCPU = recommendModel({ ...h, backend: "cpu" }, [sized]);
    if (!fitsGPU && !fitsCPU) throw Error(memoryShort(h, item, live));
    if (!fitsGPU)
      return engine.connect({
        modelPath: item.path,
        modelId: item.id,
        backend: "cpu",
        ...(vision ? { projectorPath: item.projectorPath, vision: true } : {}),
      });
    return engine.connect({
      modelPath: item.path,
      modelId: item.id,
      backend: h.backend,
      device: deviceFor(h),
      ...(vision ? { projectorPath: item.projectorPath, vision: true } : {}),
    });
  };
  return rpc;
}
module.exports = { createModelLibrary, CATALOG, cleanDirectory, transfer, hashFile };
