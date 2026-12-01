"use strict";
const { BrowserWindow, session } = require("electron");
const { randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
async function isolatedInference({
  role,
  assignment,
  evidence,
  runner,
  signal,
}) {
  const preload = path.join(__dirname, "child-agent.cjs");
  const preloadSha256 = createHash("sha256")
    .update(fs.readFileSync(preload))
    .digest("hex");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
  deadline.throwIfAborted();
  const partition = session.fromPartition("agent-" + randomUUID(), {
    cache: false,
  });
  partition.setPermissionRequestHandler((_wc, _permission, reply) =>
    reply(false),
  );
  partition.setPermissionCheckHandler(() => false);
  partition.on("will-download", (e) => e.preventDefault());
  partition.webRequest.onBeforeRequest((details, reply) =>
    reply({ cancel: details.url !== "about:blank" }),
  );
  const child = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    webPreferences: {
      session: partition,
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      devTools: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });
  const wc = child.webContents;
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (e) => e.preventDefault());
  wc.on("will-attach-webview", (e) => e.preventDefault());
  let abort;
  try {
    await wc.loadURL("about:blank");
    deadline.throwIfAborted();
    const pid = wc.getOSProcessId();
    const answer = await new Promise((resolve, reject) => {
      abort = () => reject(deadline.reason);
      deadline.addEventListener("abort", abort, { once: true });
      wc.once("render-process-gone", () =>
        reject(Error("The isolated agent process exited.")),
      );
      wc.ipc.once("agent:prompt", async (event, request) => {
        try {
          if (
            event.senderFrame !== wc.mainFrame ||
            request?.sandboxed !== true ||
            request.messages?.length !== 2 ||
            request.messages[0].role !== "system" ||
            request.messages[1].role !== "user"
          )
            throw Error("Invalid isolated prompt.");
          const reply = await runner.complete(request.messages, deadline);
          deadline.throwIfAborted();
          if (
            typeof reply !== "string" ||
            !reply.trim() ||
            reply.length > 12000
          )
            throw Error("Local inference returned an invalid result.");
          wc.ipc.once("agent:result", (event, value) => {
            if (
              event.senderFrame === wc.mainFrame &&
              typeof value === "string" &&
              value.trim() &&
              value.length <= 4000
            )
              resolve(value);
            else reject(Error("Invalid isolated agent output."));
          });
          wc.send("agent:answer", reply);
        } catch (error) {
          reject(error);
        }
      });
      wc.send("agent:assign", { role, assignment, evidence });
    });
    return {
      output: answer,
      isolation: {
        kind: "chromium-sandbox",
        pid,
        preloadSha256,
        network: "denied",
        persistentStorage: false,
      },
    };
  } finally {
    if (abort) deadline.removeEventListener("abort", abort);
    if (!child.isDestroyed()) child.destroy();
    partition.webRequest.onBeforeRequest(null);
  }
}
module.exports = { isolatedInference };
