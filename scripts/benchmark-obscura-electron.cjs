"use strict";

const { app, BrowserWindow } = require("electron");

// Accept a port and one of the built-in pages only. Electron on Windows
// treats URLs on its command line as protocol launches.
const [port, route, mode, profile] = process.argv.slice(2);
if (!/^\d+$/.test(port) || +port < 1024 || +port > 65535 || !["/static", "/javascript", "/dynamic", "/todomvc", "/visibility"].includes(route))
  throw Error("A loopback fixture is required.");
if (!profile || !require("node:path").isAbsolute(profile)) throw Error("An isolated profile directory is required.");
const page = "http://127.0.0.1:" + port + route;
const warmUrl = mode === "warm" ? page : null;
const target = warmUrl ? "http://127.0.0.1:" + port + "/static" : page;
const targetUrl = new URL(target);

app.setPath("userData", profile);
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
app.commandLine.appendSwitch("disable-background-networking");


function write(result) {
  process.stdout.write(`OBSCURA_ELECTRON_RESULT ${JSON.stringify(result)}\n`);
}

app.whenReady().then(async () => {
  const started = process.hrtime.bigint();
  const window = new BrowserWindow({ show: false, width: 900, height: 700,
    webPreferences: { partition: "benchmark", sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  try {
    const settle = async () => {
      let last = "";
      let stableSince = Date.now();
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const current = await window.webContents.executeJavaScript("document.documentElement ? document.documentElement.innerText : ''", true);
        if (current !== last) { last = current; stableSince = Date.now(); }
        if (Date.now() - stableSince >= 500) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return window.webContents.executeJavaScript(`({
      title: document.title,
      text: document.body ? document.body.innerText : "",
      ready: document.readyState
      })`, true);
    };
    window.webContents.session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
      const parsed = new URL(details.url);
      callback({ cancel: !(parsed.protocol === "http:" && parsed.origin === targetUrl.origin) });
    });
    await window.loadURL(target, { waitUntil: "load" });
    const value = await settle();
    let warmValue;
    let warmElapsedMs;
    if (warmUrl) {
      const warmTarget = new URL(warmUrl);
      if (warmTarget.hostname !== "127.0.0.1" || warmTarget.protocol !== "http:") throw new Error("Only loopback HTTP fixtures are allowed");
      const warmStarted = process.hrtime.bigint();
      await window.loadURL(warmUrl, { waitUntil: "load" });
      warmValue = await settle();
      warmElapsedMs = Number(process.hrtime.bigint() - warmStarted) / 1e6;
    }
    write({
      ok: true, chromium: process.versions.chrome, electron: process.versions.electron,
      title: String(value.title || ""),
      text: String(value.text || ""),
      ready: value.ready,
      elapsedMs: Number(process.hrtime.bigint() - started) / 1e6,
      warm: warmValue ? { title: String(warmValue.title || ""), text: String(warmValue.text || ""), ready: warmValue.ready, elapsedMs: warmElapsedMs } : null
    });
  } catch (error) {
    write({ ok: false, error: String(error?.message || error) });
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.quit();
  }
});
