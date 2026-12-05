"use strict";
const { spawn } = require("node:child_process");
function sshTarget(input) {
  const host = String(input.host || ""), user = String(input.user || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(host) || (user && !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(user))) throw Error("Enter an SSH host or configured alias and optional username.");
  const port = Number(input.port || 22), workspacePort = Number(input.workspacePort || 18766);
  if (![port, workspacePort].every(p => Number.isInteger(p) && p >= 1 && p <= 65535)) throw Error("Invalid SSH or workspace port.");
  return { host, user, port, workspacePort };
}
// Each read opens one authenticated SSH stdio forward. No remote shell, local
// listener, password capture or modification of known_hosts is performed.
async function sshWorkspaceFetch(targetInput, url, options, { spawnImpl = spawn } = {}) {
  const target = sshTarget(targetInput), route = new URL(url);
  if (route.origin !== "http://127.0.0.1:" + target.workspacePort || !/^\/v1\/workspace\/[a-z]+$/.test(route.pathname) || options.method !== "GET") throw Error("Unsupported SSH workspace read.");
  const token = options.headers.Authorization;
  if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(token)) throw Error("Invalid workspace access key.");
  options.signal?.throwIfAborted();
  const args = ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=10", "-o", "PermitLocalCommand=no", "-o", "RemoteCommand=none", "-o", "ForwardAgent=no", "-o", "ClearAllForwardings=yes", "-p", String(target.port), "-W", "127.0.0.1:" + target.workspacePort, "--", (target.user ? target.user + "@" : "") + target.host];
  return new Promise((resolve, reject) => {
    const child = spawnImpl("ssh", args, { windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
    let settled = false, size = 0; const chunks = [];
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); options.signal?.removeEventListener("abort", abort); child.kill(); error ? reject(error) : resolve(value); };
    const abort = () => finish(Error("SSH workspace read cancelled."));
    const timer = setTimeout(() => finish(Error("SSH workspace read timed out.")), 15000);
    options.signal?.addEventListener("abort", abort, { once: true });
    child.once("error", () => finish(Error("SSH is unavailable. Install OpenSSH and test your existing host/key configuration first.")));
    child.stdin.on("error", () => finish(Error("SSH workspace connection closed.")));
    child.stderr.on("data", () => {}); // SSH diagnostic text can include private local paths.
    child.stdout.on("data", bytes => { size += bytes.length; if (size > 280 * 1024) return finish(Error("SSH response exceeds the preview limit.")); chunks.push(bytes); });
    child.once("close", code => {
      if (settled) return;
      if (code !== 0) return finish(Error("SSH could not verify or reach this host. Verify its known host key and key-based sign-in outside Desktop."));
      try {
        const bytes = Buffer.concat(chunks), split = bytes.indexOf("\r\n\r\n");
        if (split < 0 || split > 16384) throw Error("Invalid SSH HTTP response.");
        const header = bytes.subarray(0, split).toString("ascii"), body = bytes.subarray(split + 4), status = Number(/^HTTP\/1\.[01] (\d{3}) /.exec(header)?.[1]);
        const length = /^content-length:\s*(\d+)\s*$/im.exec(header);
        if (!length || Number(length[1]) !== body.length || /\r\ntransfer-encoding:/i.test(header) || !/^content-type:\s*application\/json\b/im.test(header)) throw Error("Unsupported SSH HTTP framing.");
        finish(null, new Response(body, { status, headers: { "content-type": "application/json" } }));
      } catch { finish(Error("The SSH workspace returned an invalid response.")); }
    });
    if (options.signal?.aborted) return abort();
    child.stdin.end(`GET ${route.pathname}${route.search} HTTP/1.1\r\nHost: 127.0.0.1:${target.workspacePort}\r\nAuthorization: ${token}\r\nAccept: application/json\r\nConnection: close\r\n\r\n`);
  });
}
module.exports = { sshTarget, sshWorkspaceFetch };
