"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs/promises"),
  path = require("node:path"),
  crypto = require("node:crypto");
const {
  CATALOG,
  createModelLibrary,
  cleanDirectory,
} = require("../src/model-library.cjs");
const {
  parseVulkanDevices,
  inspectHardware,
  recommendModel,
  recommendationDetails,
} = require("../src/hardware.cjs");
const parent = path.resolve(__dirname, "..");

test("display hardware shares in-flight probes, caches briefly, and execution still reads fresh memory", async t => {
  const f = await fixture(t);
  let calls = 0, clock = 0, release;
  const blocked = new Promise(resolve => { release = resolve; });
  const hardware = async () => { calls++; if (calls === 1) await blocked; return { backend: "cpu", ramMiB: 16000, availableRamMiB: calls === 1 ? 8000 : 7000 }; };
  const lib = createModelLibrary({ ...f.options, hardware, now: () => clock });
  const both = Promise.all([lib("hardware"), lib("recommend")]);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls, 1, "setup must share one active probe");
  release(); await both;
  assert.equal((await lib("hardware")).availableRamMiB, 8000);
  await lib("recommend"); assert.equal(calls, 1);
  assert.equal((await lib("hardware", { refresh: true })).availableRamMiB, 7000);
  assert.equal(calls, 2, "Recheck memory bypasses display cache");
  clock = 16000; await lib("hardware"); assert.equal(calls, 3);
  await lib("download", { id: spec.id });
  await lib.plan({ id: spec.id }); assert.equal(calls, 4, "execution must not reuse display memory estimates");
});

test("a failed hardware check is retried instead of cached", async t => {
  const f = await fixture(t); let calls = 0;
  const lib = createModelLibrary({ ...f.options, hardware: async () => { if (++calls === 1) throw Error("probe failed"); return { ramMiB: 16000, backend: "cpu" }; } });
  await assert.rejects(lib("hardware"), /probe failed/);
  assert.equal((await lib("hardware")).ramMiB, 16000); assert.equal(calls, 2);
});
const blob = Buffer.from("GGUF fixture data");
const sha = crypto.createHash("sha256").update(blob).digest("hex"),
  revision = "a".repeat(40);
const spec = {
  id: "fixture",
  label: "Fixture",
  repo: "test/model",
  revision,
  file: "demo.gguf",
  sha256: sha,
  bytes: blob.length,
  sizeMiB: blob.length / 1048576,
};
async function fixture(t, fetchImpl = async () => new Response(blob), catalog = [spec]) {
  const dir = await fs.mkdtemp(path.join(parent, ".smoke-model-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let state = {},
    chosen = dir,
    connections = [];
  const options = {
    defaultDirectory: dir,
    catalog,
    getState: () => structuredClone(state),
    updateState: (f) => {
      const n = structuredClone(state);
      f(n);
      state = n;
    },
    pickFolder: async () => chosen,
    fetchImpl,
    hardware: async () => ({
      ramMiB: 16000,
      availableRamMiB: 4500,
      backend: "vulkan",
      vulkanDevice: { index: 1, freeMiB: 11000 },
    }),
    engine: {
      connect: async (s) => {
        connections.push(s);
        return s;
      },
    },
  };
  const lib = createModelLibrary(options);
  return {
    dir,
    lib,
    state: () => state,
    choose: (d) => {
      chosen = d;
    },
    connections,
    options,
  };
}
const projectorBlob = Buffer.from("MMProj fixture data"),
  pairSpec = {
    id: "vision-fixture", label: "Vision fixture", repo: "test/vision", revision,
    file: "model.gguf", sha256: sha, bytes: blob.length,
    projector: { file: "mmproj-model.gguf", sha256: crypto.createHash("sha256").update(projectorBlob).digest("hex"), bytes: projectorBlob.length },
  };
test("vision pair downloads and verifies both artifacts atomically and passes projector planning fields", async (t) => {
  let calls = 0;
  const f = await fixture(t, async (url) => { calls++; return new Response(String(url).includes("mmproj") ? projectorBlob : blob); }, [pairSpec]);
  const first = await f.lib("download", { id: pairSpec.id });
  assert.equal(first.verified, true); assert.equal(first.reused, false); assert.equal(calls, 2);
  const saved = f.state().modelLibrary.models[pairSpec.id];
  assert.ok(saved.projectorPath); assert.equal((await f.lib("download", { id: pairSpec.id })).reused, true); assert.equal(calls, 2);
  await f.lib("select", { id: pairSpec.id });
  const plan = await f.lib.plan({ id: pairSpec.id, preferCpu: true, vision: true });
  assert.equal(plan.vision, true); assert.equal(plan.projectorPath, saved.projectorPath); assert.equal(plan.sizeMiB, (blob.length + projectorBlob.length) / 1048576);
  await f.lib.connect({ id: pairSpec.id, vision: true });
  assert.equal(f.connections.at(-1).projectorPath, saved.projectorPath); assert.equal(f.connections.at(-1).vision, true);
  const textOnly = await f.lib.plan({ id: pairSpec.id, preferCpu:true });
  assert.equal(textOnly.projectorPath, undefined);
  assert.equal(textOnly.sizeMiB, blob.length / 1048576);
});
test("GPU recommendation budgets available discrete VRAM, CPU RAM and target storage", () => {
  assert.ok(
    CATALOG.every(
      (s) =>
        /^[a-f0-9]{64}$/.test(s.sha256) && /^[a-f0-9]{40}$/.test(s.revision),
    ),
  );
  const devices = parseVulkanDevices(
    "Vulkan0: Intel UHD (16000 MiB, 15000 MiB free)\nVulkan1: RTX 4080 (11995 MiB, 11227 MiB free)",
  );
  const hw = {
    ramMiB: 32386,
    availableRamMiB: 5329,
    backend: "vulkan",
    vulkanDevice: devices[1],
  };
  assert.equal(recommendModel(hw, CATALOG).id, "qwen3-14b-q4km");
  assert.equal(
    recommendModel({ ...hw, backend: "cpu", availableRamMiB: 1000 }, CATALOG),
    null,
  );
  assert.equal(recommendModel(hw, CATALOG, 200), null);
  assert.throws(() => cleanDirectory("relative"));
});
test("recommendation includes fit guidance without changing the selected model", async (t) => {
  const f = await fixture(t);
  const choice = await f.lib("recommend");
  assert.equal(choice.id, "fixture");
  assert.match(choice.recommendation.reason, /Largest catalog model/);
  assert.equal(choice.recommendation.backend, "vulkan");
  assert.ok(choice.recommendation.budgetMiB > choice.sizeMiB);
  assert.equal(f.state().modelLibrary?.selected, undefined);
});

test("Quick Setup prefers Liquid over larger fitting models and never changes saved choices", async t => {
  const f = await fixture(t, undefined, CATALOG);
  const choice = await f.lib("recommend");
  assert.equal(choice.id, "liquid-fusion-vl-2b-q4km");
  assert.match(choice.recommendation.reason, /Preferred local starter/);
  assert.equal(choice.totalBytes, choice.bytes + choice.projector.bytes);
  assert.equal(f.state().modelLibrary?.selected, undefined);
  assert.equal(f.state().settings, undefined);
});

test("preferred starter reserves runtime memory and returns to the included fallback when it cannot fit", () => {
  const pick = (hw, disk = Infinity, catalog = CATALOG) => recommendationDetails(hw, catalog, disk, {preferStarter:true}).model;
  const cpu = {backend:"cpu",ramMiB:32000,availableRamMiB:16000};
  assert.equal(pick(cpu).id, "liquid-fusion-vl-2b-q4km");
  assert.equal(pick({...cpu,availableRamMiB:3000}), null);
  assert.equal(pick(cpu, 200), null);
  assert.equal(pick({...cpu,availableRamMiB:NaN}), null);
  const gpu = {...cpu,backend:"vulkan",vulkanDevice:{index:1,freeMiB:8000}};
  assert.equal(pick(gpu).id, "liquid-fusion-vl-2b-q4km");
  assert.equal(pick({...gpu,availableRamMiB:2000}), null, "loading also needs host RAM");
  assert.equal(pick({...gpu,vulkanDevice:{index:1,freeMiB:3300}}), null, "leave the execution reserve in GPU memory");
  assert.equal(pick(cpu, 0, CATALOG.map(x=>({...x,installed:true}))).id, "liquid-fusion-vl-2b-q4km");
  assert.equal(recommendModel(cpu,CATALOG).id, "qwen3-14b-q4km", "generic planner still compares all models");
});
test("hardware selects discrete Vulkan even when Intel advertises more shared VRAM", async () => {
  if (process.platform !== "win32") return;
  const h = await inspectHardware({
    vulkanBinary: "fixture",
    execFileImpl: (cmd, args, opt, done) =>
      done(
        null,
        cmd === "fixture"
          ? "Vulkan0: Intel UHD (16000 MiB, 15000 MiB free)\nVulkan1: NVIDIA RTX 4080 (11995 MiB, 11227 MiB free)"
          : "[]",
        "",
      ),
  });
  assert.equal(h.vulkanDevice.index, 1);
  assert.equal(h.backend, "vulkan");
  assert.ok(h.availableRamMiB > 0);
});
test("successful transfer, verify, explicit activation, restart and new drive", async (t) => {
  let calls = 0;
  const f = await fixture(t, async () => {
    calls++;
    return new Response(blob);
  });
  assert.equal((await f.lib("download", { id: "fixture" })).verified, true);
  assert.equal(f.state().modelLibrary.selected, undefined);
  assert.equal((await f.lib("download", { id: "fixture" })).reused, true);
  assert.equal(calls, 1);
  await f.lib("select", { id: "fixture" });
  f.choose(path.join(f.dir, "other"));
  await f.lib("chooseDirectory");
  const restarted = createModelLibrary(f.options);
  await restarted.connect();
  assert.equal(f.connections[0].device, "Vulkan1");
  assert.equal(f.connections[0].modelPath, path.join(f.dir, "demo.gguf"));
  await fs.writeFile(path.join(f.dir, "demo.gguf"), Buffer.alloc(blob.length));
  await assert.rejects(createModelLibrary(f.options).connect(), /SHA-256/);
});
test("Hub file metadata pins a selectable file and survives restart", async (t) => {
  const f = await fixture(t, async (url) =>
    String(url).includes("/api/models/")
      ? Response.json({
          sha: revision,
          siblings: [
            {
              rfilename: "safe/model.gguf",
              size: blob.length,
              lfs: { sha256: sha },
            },
            { rfilename: "../escape.gguf", size: 4, lfs: { sha256: sha } },
            {
              rfilename: "model-00001-of-00002.gguf",
              size: 5,
              lfs: { sha256: sha },
            },
            { rfilename: "mmproj-Q8.gguf", size: 6, lfs: { sha256: sha } },
          ],
        })
      : new Response(blob),
  );
  const found = await f.lib("files", { repo: "test/model" });
  assert.equal(found.length, 1);
  await f.lib("download", { id: found[0].id });
  await f.lib("select", { id: found[0].id });
  assert.equal(
    (await createModelLibrary(f.options)("list")).catalog.some(
      (x) => x.id === found[0].id && x.installed,
    ),
    true,
  );
  await assert.rejects(f.lib("files", { repo: "../bad" }));
  await assert.rejects(f.lib("connect"));
});
test("digest mismatch and outside-host redirect never publish files", async (t) => {
  const f = await fixture(
    t,
    async () => new Response(Buffer.alloc(blob.length)),
  );
  await assert.rejects(f.lib("download", { id: "fixture" }), /SHA-256/);
  const bad = createModelLibrary({
    ...f.options,
    fetchImpl: async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://example.org/file" },
      }),
  });
  await assert.rejects(bad("download", { id: "fixture" }), /host/);
  assert.deepEqual(await fs.readdir(f.dir), []);
  assert.equal(f.state().modelLibrary, undefined);
});
test("cancel releases transfer lock and cleans unpublished bytes", async (t) => {
  const f = await fixture(
    t,
    async (_url, { signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      ),
  );
  const attempt = f.lib("download", { id: "fixture", operationId: "mine" });
  const rejected = assert.rejects(attempt, /cancel/i);
  for (
    let i = 0;
    i < 100 && !(await f.lib("status", { operationId: "mine" })).active;
    i++
  )
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(
    (await f.lib("status", { operationId: "mine" })).total,
    blob.length,
  );
  await assert.rejects(f.lib("download", { id: "fixture" }), /progress/);
  await f.lib("cancel", { operationId: "mine" });
  await rejected;
  assert.deepEqual(await fs.readdir(f.dir), []);
});
