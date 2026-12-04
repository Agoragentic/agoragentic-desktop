"use strict";
const fs = require("node:fs");
const path = require("node:path");

// Use the publisher's pinned npm browser build. The wallet page never downloads
// executable code from a CDN or loads it into Desktop's privileged renderer.
function loadBrowserWalletAssets({ root = path.resolve(__dirname, ".."), resolve = require.resolve } = {}) {
  const sdkDirectory = path.dirname(resolve("@base-org/account/browser"));
  const read = file => fs.readFileSync(file);
  const page = path.join(root, "ui", "wallet-browser");
  return {
    "/": { type: "text/html; charset=utf-8", body: read(path.join(page, "index.html")) },
    "/client.js": { type: "text/javascript; charset=utf-8", body: read(path.join(page, "client.js")) },
    "/client.css": { type: "text/css; charset=utf-8", body: read(path.join(page, "client.css")) },
    "/sdk.js": { type: "text/javascript; charset=utf-8", body: read(path.join(sdkDirectory, "base-account.min.js")) },
  };
}

module.exports = { loadBrowserWalletAssets };
