"use strict";
// Native integration test. Run with the path to an installed Freefall 0.3.0 CLI.
// The only companion is our loopback WebSocket with a generated JPEG. Background
// is deliberate: Freefall refuses that mode before capture on standalone sessions.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { spawn } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");

async function until(check, label, ms = 30000) {
  const end = Date.now() + ms;
  do {
    if (await check()) return;
    await wait(100);
  } while (Date.now() < end);
  throw Error("Timed out waiting for " + label);
}

async function exercise(executable) {
  assert.ok(path.isAbsolute(executable) && fs.statSync(executable).isFile());
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ag-ff-"));
  // Both the installed CLI and the SDK stdio child must use the same empty
  // profile. Never connect to the user's existing companion or config.
  const env = { HOME: home, USERPROFILE: home, TEMP: home, TMP: home, TMPDIR: home,
    XDG_CONFIG_HOME: home, APPDATA: home, LOCALAPPDATA: home };
  if (process.platform === "win32") {
    env.HOMEDRIVE = home.slice(0, 2);
    env.HOMEPATH = home.slice(2);
  }
  Object.assign(process.env, env);
  const { getDefaultEnvironment } = require("@modelcontextprotocol/sdk/client/stdio.js");
  const cliEnv = { ...getDefaultEnvironment(), ...env };
  const { createMcpConnectors } = require("../src/mcp-connectors.cjs");
  const { createPersonalAgents } = require("../src/personal-agents.cjs");
  const { openStore } = require("../src/store.cjs");
  const { _electron } = require("playwright-core");
  const store = openStore(path.join(home, "workspace"));
  const mcp = createMcpConnectors({ ...store, trustCheck: async () => ({ decision: "allow" }) });
  const agents = createPersonalAgents({ ...store, mcpTools: (ids, who) => mcp.toolsFor(ids).map(t => ({
    ...t, execute: args => mcp.call({ ...who, serverId: t.serverId, tool: t.tool, args }),
  })) });
  const prime = (await agents.rpc("snapshot")).agents.find(a => a.primary);
  const chat = await agents.rpc("open", { id: prime.id });
  const transcript = [];
  const script = path.join(home, "fixture.txt");
  fs.writeFileSync(script, 'done "Fixture review finished"\n');
  const control = path.join(home, ".freefall", process.platform === "win32" ? "control-8765.json" : "control-8765.sock");
  if (process.platform !== "win32") assert.ok(Buffer.byteLength(control) < 104, "Choose a shorter temp directory");
  const brain = spawn(executable, ["serve", "--host", "127.0.0.1", "--provider", "fake:fixture", "--decider", "fake", "--stt", "fake:search"],
    { cwd: home, windowsHide: true, env: { ...cliEnv, FREEFALL_EXIT_WITH_APP: "1", FREEFALL_FAKE_SCRIPT_FILE: script }, stdio: ["pipe", "pipe", "pipe"] });
  let app, ws, frameTimer, error;
  brain.on("error", e => { error = e; });
  const log = [];
  for (const stream of [brain.stdout, brain.stderr]) stream.on("data", b => log.push(b.toString()));
  try {
    await until(() => {
      if (error) throw error;
      assert.equal(brain.exitCode, null, log.join("").slice(-1000));
      return fs.existsSync(control);
    }, "isolated Freefall control channel", 120000);
    const root = path.resolve(__dirname, "..");
    const html = path.join(home, "ui.html");
    const moduleURL = pathToFileURL(path.join(root, "ui", "mcp-connectors.js")).href;
    fs.writeFileSync(html, '<main></main><section id="approvals"></section><script type="module">import * as ui from ' +
      JSON.stringify(moduleURL) + ';window.cards=ui;</script>');
    const launcher = path.join(home, "fixture.cjs");
    fs.writeFileSync(launcher, 'const {app,BrowserWindow}=require("electron");app.whenReady().then(()=>{global.win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});win.loadFile(' + JSON.stringify(html) + ');});');
    app = await _electron.launch({ executablePath: require("electron"), args: ["--disable-background-networking", "--user-data-dir=" + path.join(home, "electron"), launcher],
      env: { ...process.env, ...env }, cwd: home, timeout: 90000 });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.cards);
    await page.exposeFunction("connector", async (action, params) => {
      const result = await mcp.rpc(action, params);
      if (action === "approve") transcript.push(result);
      return result;
    });
    await page.evaluate(async platform => {
      window.api = { mcpConnectors: window.connector, platform };
      await window.cards.mountCustomConnectors(document.querySelector("main"), window.api);
    }, process.platform);
    const setup = await page.locator(".mcp-freefall").textContent();
    assert.match(setup, /Screen destination unverified/);
    assert.match(setup, process.platform === "darwin" ? /macOS 14 or later on Apple silicon/ : /support on this platform is in preview/);
    await page.locator(".mcp-freefall summary").press("Enter");
    await page.locator('.mcp-freefall input[type=text]').fill(executable);
    await page.locator('.mcp-freefall input[type=checkbox]').press("Space");
    // Loading the MCP client can block the keyboard acknowledgement on a cold
    // disk. Share the discovery deadline across the key press and the result.
    const deadline = performance.now() + 145000;
    await page.getByRole("button", { name: "Connect Freefall to Prime" }).press("Enter", { timeout: 145000 });
    const remaining = Math.ceil(deadline - performance.now());
    assert.ok(remaining > 0, "Freefall discovery deadline expired");
    await page.waitForFunction(() => document.querySelector(".agents-status")?.textContent?.match(/Prime can request|Couldn't|not found/), undefined, { timeout: remaining });
    assert.equal(await page.locator(".mcp-freefall select").count(), 4, await page.locator(".agents-status").innerText());
    const context = agents.context(store.getState().conversations.find(c => c.id === chat));
    const tool = name => context.extra.find(t => t.wire.endsWith("_freefall_" + name));
    assert.equal(context.extra.filter(t => t.wire.includes("_freefall_")).length, 4);
    const frame = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 128; canvas.height = 96;
      canvas.getContext("2d").fillRect(0, 0, 128, 96);
      return canvas.toDataURL("image/jpeg").split(",")[1];
    }), "base64");
    const events = [];
    ws = new WebSocket("ws://127.0.0.1:8765/v1/session");
    ws.onclose = e => log.push("Socket closed: " + e.code + " " + e.reason);
    ws.onerror = () => { error = Error("Companion socket failed"); };
    ws.onmessage = message => {
      const event = JSON.parse(message.data);
      if (event.type === "error") error = Error("Unexpected error " + event.data.code);
      if (event.type === "computer.commands") {
        // Only acknowledge this fixture's exact completion marker, never issue input.
        const cmds = event.data.cmds;
        const ok = cmds.length === 1 && cmds[0].line === 'done "Fixture review finished"' && cmds[0].mode === "background";
        if (!ok) error = Error("Unexpected command " + cmds[0]?.line?.split(" ")[0]);
        send("computer.command.results", { results: cmds.map(c => ({ cmd_id: c.cmd_id, ok })) });
      }
      if (events.length < 12) log.push(event.type + " " + (event.data?.code || ""));
      events.push(event);
    };
    await until(() => ws.readyState === WebSocket.OPEN, "companion");
    const send = (type, data) => ws.send(JSON.stringify({ type, data }));
    send("session.create", { mode: "dry-run", modes: ["dry-run", "background"], target_app: "FixtureApp", capture: "app", app_notes: false });
    await until(() => events.find(e => e.type === "session.created"), "session");
    const config = events.find(e => e.type === "session.created").data;
    assert.equal(config.provider, "fake:fixture");
    assert.equal(config.decider, "fake");
    let seq = 0;
    const pump = () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const header = Buffer.alloc(13);
      header[0] = 1;
      header.writeDoubleBE(++seq / 5, 1);
      header.writeUInt32BE(seq, 9);
      ws.send(Buffer.concat([header, frame]));
      send("media.frame.meta", { seq, display: 1 });
    };
    pump();
    frameTimer = setInterval(pump, 200);
    async function review(name, args, approve = true) {
      assert.equal(ws.readyState, WebSocket.OPEN, "Companion disconnected");
      assert.ok(fs.existsSync(control), "Lost isolated control channel");
      if (error) throw error;
      const request = await tool(name).execute(args);
      assert.equal(request.needsApproval, true);
      await page.evaluate(async id => {
        const panel = document.querySelector("#approvals");
        panel.replaceChildren();
        await window.cards.appendMcpApprovals(panel, window.api, id, () => { panel.dataset.done = "yes"; });
        delete panel.dataset.done;
      }, chat);
      assert.equal(await page.getByText(/Always allow/).count(), 0);
      if (name === "run_task") {
        assert.equal(await page.getByText(/Background can take/).count(), 1);
        const destination = page.locator("#approvals").getByText(/Screen destination unverified/);
        for (const width of [420, 1100]) {
          await page.setViewportSize({width, height:760});
          assert.ok(await destination.isVisible());
          assert.ok(await destination.evaluate(el => el.scrollWidth <= el.clientWidth));
        }
      }
      await page.getByRole("button", { name: approve ? "Approve once" : "Decline", exact: true }).press("Enter");
      await page.waitForFunction(() => document.querySelector("#approvals").dataset.done === "yes");
      if (!approve) return;
      const last = transcript.at(-1);
      assert.equal(last?.status, "completed", last?.error);
      return last.output;
    }
    const request = { mode: "background", text: "Review the fixture" };
    await review("run_task", request, false);
    assert.match(await review("tasks", {}), /No tasks/);
    const accepted = await review("run_task", request);
    const id = Number(accepted.match(/accepted task (\d+)/)?.[1]);
    assert.ok(Number.isSafeInteger(id) && id > 0, accepted);
    await until(() => {
      if (error) throw error;
      return events.find(e => e.type === "task.updated" && e.data.task_id === id && e.data.state === "done");
    }, "Freefall task");
    const outcome = await review("task_status", { id });
    assert.match(outcome, /completed/);
    assert.match(outcome, /Fixture review finished/);
    assert.ok((await review("tasks", {})).includes(String(id)));
    assert.match(await review("stop", {}), /acknowledged/);
    if (error) throw error;
    const snap = await mcp.rpc("snapshot", { conversationId: chat });
    assert.deepEqual(snap.receipts.map(x => x.status), [...Array(5).fill("completed"), "denied"]);
    page.once("dialog", d => d.accept());
    await page.getByRole("button", { name: "Remove", exact: true }).press("Enter");
    await page.locator("details.mcp-freefall").waitFor({ state: "attached" });
    assert.equal((await mcp.rpc("snapshot")).servers.length, 0);
    return { freefall: "0.3.0", os: process.platform, arch: process.arch, provider: config.provider,
      syntheticDisplay: true, approved: transcript.length, declined: 1, task: "completed", removed: true };
  } catch (err) {
    console.error(log.join("\n").slice(-1600));
    throw err;
  } finally {
    clearInterval(frameTimer);
    ws?.close();
    mcp.close();
    await app?.close().catch(() => {});
    brain.stdin.end();
    if (brain.exitCode === null && !brain.signalCode) {
      await until(() => brain.exitCode !== null || brain.signalCode, "brain shutdown", 10000).catch(() => brain.kill());
    }
    store.close?.();
  }
}
exercise(process.argv[2]).then(result => {
  const json = JSON.stringify(result);
  // Electron may write download progress to stdout on a cold installation.
  if (process.argv[3]) fs.writeFileSync(process.argv[3], json + "\n", { flag: "wx" });
  console.log(json);
}).catch(e => { console.error(e); process.exitCode = 1; });
