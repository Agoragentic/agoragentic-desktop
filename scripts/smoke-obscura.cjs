"use strict";
// Controlled native smoke. Every request uses generated HTML on this process's
// own random loopback port. The test-only transport is never packaged.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { createWebSearch } = require("../src/web-search.cjs");
const { createGameMode } = require("../src/game-mode.cjs");
const { createObscura, fetchHtml, VERSION } = require("../src/obscura.cjs");

async function smoke(root) {
  const game = createGameMode({});
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === "/robots.txt") return res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /\n");
    if (req.url !== "/news") return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<main>Loading…</main><script>setTimeout(()=>document.querySelector('main').textContent='Test bulletin',120)</script>");
  });
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  try {
    const fixture = "http://127.0.0.1:" + server.address().port + "/news";
    let count = 0;
    const route = "https://public.example/news";
    const reader = createObscura({ root, gameMode: () => game.snapshot().active, memoryLevel: () => "normal",
      run: (binary, dir, url, plan, signal) => fetchHtml(binary, dir, url, plan, signal, (cmd, args, options) => {
        assert.equal(args[1], route);
        assert.equal(plan.limit, count === 0 ? 1 : 2);
        assert.equal(args.includes("--allow-private-network"), false);
        count++;
        return spawn(cmd, [args[0], fixture, ...args.slice(2), "--allow-private-network"], options);
      }) });
    const state = {};
    const web = createWebSearch({ getState: () => state, updateState: f => f(state), obscura: reader,
      lookup: async () => [{ address: "93.184.216.34" }],
      fetchImpl: async () => new Response("<main>Loading…</main><script></script>", { headers: { "content-type": "text/html" } }) });
    // Seed only a brand-new disposable CI directory. Prove repair keeps old bytes.
    const runtime = path.join(root, VERSION + "-" + process.platform + "-" + process.arch);
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(runtime);
    await fs.writeFile(path.join(runtime, "incomplete"), "keep");
    const ready = await web.rpc("obscura", { enabled: true });
    assert.equal(ready.reader.installed, true);
    const previous = (await fs.readdir(root)).find(name => name.startsWith(".previous-"));
    assert.equal(await fs.readFile(path.join(root, previous, "incomplete"), "utf8"), "keep");
    for (const mode of ["on", "off"]) {
      game.setMode(mode);
      const output = await web.open({ url: route });
      assert.equal(output.backend, "Obscura");
      assert.equal(output.text, "Test bulletin");
    }
    assert.equal(count, 2);
    assert.equal(requests.filter(x => x === "/news").length, 2);
    await web.rpc("obscura", { enabled: false });
    assert.equal((await web.open({ url: route })).backend, "Direct");
    assert.equal(reader.snapshot().running, 0);
    assert.equal((await fs.readdir(root)).some(name => name.startsWith(".page-")), false);
    console.log("Native fixture passed: verified download, repair, Game Mode on/off, disabled, cleanup.");
  } finally {
    game.stop();
    server.close();
  }
}

if (!process.argv[2] || !path.isAbsolute(process.argv[2])) throw Error("Provide a fresh absolute scratch path.");
smoke(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
