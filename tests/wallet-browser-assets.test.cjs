"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const { loadBrowserWalletAssets } = require("../src/wallet-browser-assets.cjs");
test("the browser connection ships the pinned local SDK and exact client assets", () => {
  const assets = loadBrowserWalletAssets();
  assert.deepEqual(Object.keys(assets).sort(), ["/", "/client.css", "/client.js", "/sdk.js"]);
  const sdk = path.join(path.dirname(require.resolve("@base-org/account/browser")), "base-account.min.js");
  assert.ok(assets["/sdk.js"].body.equals(fs.readFileSync(sdk)));
  for (const [key, name] of [["/", "index.html"], ["/client.js", "client.js"], ["/client.css", "client.css"]])
    assert.ok(assets[key].body.equals(fs.readFileSync(path.join(__dirname, "../ui/wallet-browser", name))));
  assert.doesNotMatch(assets["/"].body.toString(), /<script[^>]+https?:/i);
});
