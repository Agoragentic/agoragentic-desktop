"use strict";
// Mermaid diagrams, rendered the way Linger keeps them away from the app: in a hidden, sandboxed window with no Node,
// no network and no navigation. It returns SVG text, which the page shows as an image, so nothing in a diagram can
// run in the app.
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_CODE = 20000, MAX_SVG = 3 * 1024 * 1024, TIMEOUT = 15000, CACHE = 60;

function createMermaidRenderer({ BrowserWindow, session, dir }) {
  let win = null, ready = null, chain = Promise.resolve();
  const cache = new Map();
  const page = path.join(dir, "sandbox.html");

  function open() {
    if (ready) return ready;
    const ses = session.fromPartition("mermaid-sandbox", { cache: false });
    const root = "file:///" + dir.replace(/\\/g, "/").replace(/^\/+/, "");
    ses.webRequest.onBeforeRequest((details, cb) => {
      const url = decodeURI(details.url).replace(/\\/g, "/");
      cb({ cancel: !(url.startsWith(root + "/") || url.toLowerCase().startsWith(root.toLowerCase() + "/")) });
    });
    ses.setPermissionRequestHandler((_wc, _p, respond) => respond(false));
    win = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, session: ses, spellcheck: false, webgl: false } });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.on("closed", () => { win = null; ready = null; });
    ready = win.loadFile(page).then(() => win);
    return ready;
  }

  async function renderNow(code) {
    const w = await open();
    let timer;
    const out = await Promise.race([
      w.webContents.executeJavaScript("window.renderMermaid(" + JSON.stringify(code) + ")", false),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error("The diagram took too long to draw.")), TIMEOUT); }),
    ]).finally(() => clearTimeout(timer));
    if (out?.error) throw Error("Mermaid couldn't read this diagram: " + out.error);
    const svg = String(out?.svg || "");
    if (!svg.startsWith("<svg") || svg.length > MAX_SVG) throw Error("The diagram couldn't be drawn.");
    return svg;
  }

  function render(input) {
    const code = String(input || "").trim();
    if (!code) return Promise.reject(Error("The diagram is empty."));
    if (code.length > MAX_CODE) return Promise.reject(Error("The diagram is too large to draw."));
    const key = crypto.createHash("sha256").update(code).digest("hex");
    if (cache.has(key)) return Promise.resolve(cache.get(key));
    // One diagram at a time: Mermaid shares one page.
    const job = chain.then(() => renderNow(code)).then((svg) => {
      cache.set(key, svg);
      if (cache.size > CACHE) cache.delete(cache.keys().next().value);
      return svg;
    });
    chain = job.catch(() => {});
    return job;
  }

  return {
    rpc: async (action, p = {}) => {
      if (action === "render") return { svg: await render(p.code) };
      throw Error("Unknown diagram action.");
    },
    close() { if (win && !win.isDestroyed()) win.destroy(); win = null; ready = null; },
  };
}

// Splits ```mermaid fenced blocks out of message text.
function splitMermaid(text) {
  const diagrams = [];
  const rest = String(text || "").replace(/```mermaid[^\n]*\n([\s\S]*?)```/g, (_, code) => { diagrams.push(code.trim()); return ""; });
  return { text: rest.replace(/\n{3,}/g, "\n\n").trim(), diagrams };
}

module.exports = { createMermaidRenderer, splitMermaid };
