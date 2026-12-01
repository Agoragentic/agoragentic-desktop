"use strict";

// Test-only source overlay for the disposable native-update candidate. The
// production updater remains HTTPS-only; this permits only the fixed loopback
// HTTP feed used by the isolated lab server.
const LOOPBACK = String.raw`http://127.0.0.1:18443/`;

function patchUpdaterForLoopback(source) {
  const feedAnchor = String.raw`if (!/^https:\/\//.test(url)) throw Error("Update feeds must use https.");`;
  const feedReplacement = String.raw`if (!/^https:\/\//.test(url) && !(process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED === "1" && url.startsWith("${LOOPBACK}"))) throw Error("Update feeds must use https.");`;
  if (source.split(feedAnchor).length !== 2) throw Error("Updater HTTPS feed guard anchor changed; refusing lab overlay.");
  let patched = source.replace(feedAnchor, feedReplacement);

  const packageAnchor = String.raw`/^https:\/\//.test(p.url || "")`;
  const packageReplacement = String.raw`(/^https:\/\//.test(p.url || "") || (process.env.AGORAGENTIC_ALLOW_LOOPBACK_FEED === "1" && (p.url || "").startsWith("${LOOPBACK}")))`;
  if (patched.split(packageAnchor).length !== 2) throw Error("Updater package URL guard anchor changed; refusing lab overlay.");
  patched = patched.replace(packageAnchor, packageReplacement);
  return patched;
}

module.exports = { LOOPBACK, patchUpdaterForLoopback };
