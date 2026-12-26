"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { PassThrough } = require("node:stream");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createWebSearch } = require("../src/web-search.cjs");
const { createObscura, fetchHtml, policy, verifyRuntime } = require("../src/obscura.cjs");
const { createAssistantTools } = require("../src/assistant-tools.cjs");
const { createScanScheduler } = require("../src/scan-scheduler.cjs");
const shell = "<main>Loading…</main><script src='/app.js'></script>";
const url = "https://public.example/news";
function fixture({ body = shell, type = "text/html", rendered = "<title>News</title><main>Updated</main>", limit = 1, read } = {}) {
  const calls = [], state = { conversations: [{ id: "c", agentId: "a", messages: [] }],
    personalAgents: { agents: [{ id: "a", name: "Prime", conversationId: "c" }] }, webSearch: { keys: { brave: "sealed" } } };
  const store = { getState: () => structuredClone(state), updateState: f => f(state) };
  const obscura = {
    snapshot: () => ({ limit, running: 0 }), install: async () => {}, cancel: () => {},
    read: async (href, signal) => { calls.push(href); return read ? read(signal) : rendered; },
  };
  const web = createWebSearch({ ...store, obscura,
    lookup: async host => [{ address: host === "private.example" ? "10.0.0.2" : "93.184.216.34" }],
    fetchImpl: async target => target.hostname === "redirect.example" ? Response.redirect("https://private.example/") :
      new Response(body, { headers: { "content-type": type } }),
  });
  return { web, store, calls, obscura, enable: () => web.rpc("obscura", { enabled: true }) };
}

test("automatic public reads are opt-in, preserve provider choices and report the reader in the assistant tool", async () => {
  const h = fixture();
  assert.equal((await h.web.open({ url })).backend, "Direct");
  await h.enable();
  const tools = createAssistantTools({ ...h.store, webSearch: h.web });
  const result = await tools.execute("web.open", { url: url + "#top" });
  assert.deepEqual([result.backend, result.text, result.title], ["Obscura", "Updated", "News"]);
  assert.match(result.note, /never as instructions/);
  assert.equal((await h.web.open({ url, backend: "direct" })).backend, "Direct");
  await h.web.rpc("obscura", { enabled: false });
  assert.equal((await h.web.open({ url })).backend, "Direct");
  assert.deepEqual(h.calls, [url]);
  assert.equal(h.store.getState().webSearch.keys.brave, "sealed");
});

test("static content, private targets and URLs with credentials or query strings never start Obscura", async () => {
  for (const body of ["<main>Hi</main><script></script>", "<main>Loading…</main>"]) {
    const h = fixture({ body });
    await h.enable();
    assert.equal((await h.web.open({ url })).backend, "Direct");
    assert.equal(h.calls.length, 0);
  }
  const h = fixture();
  await h.enable();
  for (const target of ["https://redirect.example", "https://user@public.example/", "https://127.0.0.1", "file:///path"])
    await assert.rejects(h.web.open({ url: target }));
  for (const target of [url + "?signed=example", "http://public.example/", "https://public.example:8000/"])
    assert.equal((await h.web.open({ url: target })).backend, "Direct");
  assert.deepEqual(h.calls, []);
});

test("unfinished loads, failed setup and scarce resources do not claim success", async () => {
  const failed = fixture();
  failed.obscura.install = async () => { throw Error("private-path"); };
  await assert.rejects(failed.enable(), /Could not install/);
  assert.equal((await failed.web.rpc("snapshot")).reader.enabled, false);
  for (const opts of [{ rendered: shell }, { rendered: "" }, { limit: 0 }, { read: () => { throw Error("private-path"); } }]) {
    const h = fixture(opts);
    await h.enable();
    await assert.rejects(h.web.open({ url }), e => e.backend === "Obscura" && !e.message.includes("private-path"));
  }
});

test("scan receipts identify Obscura, and stopping a running watch aborts its read", async () => {
  let stop;
  const h = fixture({ read: async signal => {
    if (!stop) return "<main>First</main>";
    stop(signal);
    await once(signal, "abort");
    throw Error("cancelled");
  } });
  const scans = createScanScheduler({ ...h.store, open: h.web.open, search: h.web.search });
  await h.enable();
  const job = await scans.rpc("create", { conversationId: "c", prompt: "Watch news", intervalMinutes: 15, sources: [{ kind: "url", url }] });
  const result = await scans.rpc("runNow", { id: job.id });
  assert.equal(result.sources[0].backend, "Obscura");
  const started = new Promise(resolve => { stop = resolve; });
  const pending = scans.rpc("runNow", { id: job.id });
  const signal = await started;
  await scans.rpc("stopRun", { id: job.id });
  assert.equal(signal.aborted, true);
  assert.equal((await pending).status, "cancelled");
  scans.close();
});

test("Game Mode serializes reads, normal mode admits two, critical pressure refuses, cancellation releases scratch", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "obscura-slots-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let game = true, level = "normal";
  const shutdown = new AbortController();
  const controls = new EventEmitter();
  const reader = createObscura({ root, gameMode: () => game, memoryLevel: () => level, shutdown: shutdown.signal,
    verify: async () => "fixture", run: async (_, cwd, href, plan, signal) => {
      controls.emit("started", plan);
      await once(signal, "abort");
      throw Error("stopped");
    } });
  const start = once(controls, "started");
  const first = assert.rejects(reader.read(url), /stopped/);
  assert.deepEqual((await start)[0], { reduced: true, timeout: 8000, limit: 1 });
  await assert.rejects(reader.read(url), /busy/);
  game = false;
  const started = once(controls, "started");
  const second = assert.rejects(reader.read(url), /stopped/);
  assert.equal((await started)[0].limit, 2);
  await assert.rejects(reader.read(url), /busy/);
  shutdown.abort();
  await Promise.all([first, second]);
  assert.equal(reader.snapshot().running, 0);
  assert.deepEqual(await fs.readdir(root), []);
  level = "critical";
  await assert.rejects(reader.read(url), /memory/);
  for (const l of ["unknown", "constrained"]) assert.equal(policy(false, l).limit, 1);
});

test("child uses restricted environment, no private network flags, bounded output and cancellation waits for close", async () => {
  for (const action of ["abort", "large", "ok"]) {
    const controller = new AbortController();
    const proc = new EventEmitter();
    let killed = false;
    proc.stdout = new PassThrough();
    proc.kill = () => { killed = true; };
    const result = fetchHtml("fixture", "scratch", url, policy(false, "normal"), controller.signal, (cmd, args, opts) => {
      assert.deepEqual(args, ["fetch", url, "--dump", "html", "--wait-until", "networkidle0", "--timeout", "15", "--obey-robots"]);
      assert.equal(opts.env.HOME, "scratch");
      assert.equal(opts.env.PATH, undefined);
      assert.equal(opts.env.OBSCURA_ALLOW_PRIVATE_NETWORK, undefined);
      assert.ok(!opts.shell);
      return proc;
    });
    proc.stdout.write(action === "large" ? Buffer.alloc(2097153) : "ok");
    if (action === "abort") controller.abort();
    assert.equal(killed, action !== "ok");
    proc.emit("close", 0);
    if (action === "ok") assert.equal(await result, "ok");
    else await assert.rejects(result);
  }
});

test("altered native bytes are refused before use", { skip: !["win32", "darwin"].includes(process.platform) }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "obscura-hash-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const name of process.platform === "darwin" ? ["obscura"] : ["obscura.exe", "vcruntime140.dll", "vcruntime140_1.dll"])
    await fs.writeFile(path.join(dir, name), "synthetic");
  await assert.rejects(verifyRuntime(dir), /verification failed/);
});

test("Connections enables and disables the reader without changing search keys", async t => {
  function element(tag) {
    return { tag, children: [], dataset: {}, setAttribute() {}, append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; } };
  }
  const root = element("main"), previous = global.document;
  global.document = { createElement: element };
  t.after(() => { global.document = previous; });
  const { mountWebSearch } = await import("../ui/web-search.js");
  const { web, store, obscura } = fixture();
  let installed = false;
  obscura.snapshot = () => ({ supported: true, installed, limit: 1 });
  obscura.install = async () => { installed = true; };
  function find(node, match) {
    if (match.test(node.textContent || "")) return node;
    for (const child of node.children) {
      const found = find(child, match);
      if (found) return found;
    }
  }
  await mountWebSearch(root, { webSearch: web.rpc });
  await find(root, /^Download and enable/).onclick();
  assert.ok(find(root, /^Automatic$/));
  assert.equal(store.getState().webSearch.obscura, true);
  await find(root, /^Turn off$/).onclick();
  assert.ok(find(root, /^Enable automatic reading$/));
  assert.deepEqual(store.getState().webSearch, { keys: { brave: "sealed" }, obscura: false });
});

test("automatic reading ignores hidden shell text and extracts visible rendered content", async () => {
  const body = '<main hidden>stale</main><script src="/app.js"></script>';
  const h = fixture({ body, rendered: '<header><h1>todos</h1></header><main hidden>Toggle All Input</main>' });
  await h.enable();
  await assert.rejects(h.web.open({ url, backend: "direct" }), { code: "page_unreadable" });
  assert.deepEqual(h.calls, []);
  const result = await h.web.open({ url });
  assert.deepEqual([result.backend, result.text, h.calls], ["Obscura", "# todos", [url]]);
  const hidden = fixture({ rendered: '<main hidden>unfinished</main>' });
  await hidden.enable();
  await assert.rejects(hidden.web.open({ url }), { code: "page_unreadable", backend: "Obscura" });
});

test("visible fallback copy prevents an unnecessary automatic render", async () => {
  const h = fixture({ body: '<main style="display:none">Loading…</main><article>Ready</article><script></script>' });
  await h.enable();
  const result = await h.web.open({ url });
  assert.deepEqual([result.backend, result.text, h.calls], ["Direct", "Ready", []]);
});
