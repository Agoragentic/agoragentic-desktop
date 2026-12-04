"use strict";
const redactFailure = error => String(error?.stack || error?.message || error).replace(/(token=)[A-Za-z0-9_%.-]+/g, "$1<redacted>");

// Native qualification for the browser-wallet boundary. Phase one loads the
// pinned Coinbase SDK but never invokes a wallet method. Phase two swaps only
// the SDK asset for a synthetic EIP-1193 provider; no wallet, provider, funds,
// signing service, or external network is used.
if (process.env.AG_BROWSER_WALLET_SMOKE_CHILD === "1") {
  const { app, BrowserWindow, session } = require("electron");
  const profile = process.env.AG_BROWSER_WALLET_SMOKE_PROFILE;
  if (!profile || !require("node:path").isAbsolute(profile)) throw Error("Browser smoke child requires an isolated absolute profile.");
  app.setPath("userData", profile); app.setPath("sessionData", require("node:path").join(profile, "session"));
  app.whenReady().then(async () => {
    const allowed = new URL(process.env.AG_BROWSER_WALLET_URL).origin;
    session.defaultSession.webRequest.onBeforeRequest({ urls: ["*://*/*"] }, (details, callback) => {
      const allowedRequest = details.url === allowed || details.url.startsWith(allowed + "/");
      if (!allowedRequest && process.env.AG_BROWSER_WALLET_BLOCK_LOG) require("node:fs").appendFileSync(process.env.AG_BROWSER_WALLET_BLOCK_LOG, new URL(details.url).origin + "\n");
      callback({ cancel: !allowedRequest });
    });
    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    await win.loadURL(process.env.AG_BROWSER_WALLET_URL);
  }).catch(error => { console.error(redactFailure(error)); app.exit(1); });
  app.on("window-all-closed", () => app.quit());
} else {
  const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
  const { _electron } = require("playwright-core");
  const { createBrowserWallet } = require("../src/wallet-browser.cjs");
  const root = path.resolve(__dirname, "..");
  const out = process.env.AG_BROWSER_WALLET_SMOKE_DIR;
  if (!out || !path.isAbsolute(out)) throw Error("AG_BROWSER_WALLET_SMOKE_DIR must be an absolute isolated evidence directory.");
  if (fs.existsSync(out)) throw Error("Use a new isolated browser-wallet smoke directory.");
  fs.mkdirSync(out, { recursive: true });
  const shippedAssets = require("../src/wallet-browser-assets.cjs").loadBrowserWalletAssets();
  const sdkBytes = shippedAssets["/sdk.js"].body, client = shippedAssets["/client.js"].body;
  const coreAtStart = fs.readFileSync(path.join(root, "src", "wallet-browser.cjs"));
  const chain = "eip155:84532";
  // Manufactured fixture identity; never a user wallet or payment destination.
  const address = "0x" + "8".repeat(40);
  const syntheticSdk = Buffer.from(`(() => { const address = ${JSON.stringify(address)}; const calls = []; const provider = { calls, on() {}, async request(request) { calls.push(request.method); if (request.method === "eth_requestAccounts" || request.method === "eth_accounts") return [address]; if (request.method === "wallet_switchEthereumChain") return null; if (request.method === "eth_chainId") return "0x14a34"; if (request.method === "eth_signTypedData_v4") { window.__syntheticSignCalls = (window.__syntheticSignCalls || 0) + 1; return "0x${"ab".repeat(65)}"; } throw new Error("unexpected provider method"); } }; window.createBaseAccountSDK = () => ({ getProvider: () => provider }); window.__syntheticProviderCalls = calls; })();`);
  function loadBrowserWalletAssets(synthetic = false) { return synthetic ? { ...shippedAssets, "/sdk.js": { type: "text/javascript; charset=utf-8", body: syntheticSdk } } : shippedAssets; }
  let state = {};
  const activeWallets = [], activeRuns = [];
  const updateState = (fn) => { const next = structuredClone(state); fn(next); state = next; };
  const launch = async (url, phase) => {
    const executable = require("electron");
    const profile = path.join(out, phase + "-electron-profile"), blocked = path.join(out, phase + "-blocked.txt"); fs.mkdirSync(profile, { recursive: true });
    const desktop = await _electron.launch({ executablePath: executable, args: [__filename], timeout: 45000, env: { ...process.env, AG_BROWSER_WALLET_SMOKE_CHILD: "1", AG_BROWSER_WALLET_URL: url, AG_BROWSER_WALLET_SMOKE_PROFILE: profile, AG_BROWSER_WALLET_BLOCK_LOG: blocked, ELECTRON_RUN_AS_NODE: undefined } });
    activeRuns.push({ desktop, profile, blocked }); const page = await desktop.firstWindow(); page.setDefaultTimeout(20000); return { desktop, page, blocked };
  };
  const capture = async (desktop, file) => {
    const png = await desktop.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    fs.writeFileSync(file, Buffer.from(png, "base64"));
  };
  const connectUrl = (opened) => { if (opened.length !== 1) throw Error("Expected exactly one browser launch."); return opened[0]; };
  (async () => {
    const errors = [];
    const actualOpened = [], actual = createBrowserWallet({ getState: () => state, updateState, assets: () => loadBrowserWalletAssets(false), openExternal: async (url) => actualOpened.push(url) }); activeWallets.push(actual);
    await actual.rpc("connect", { chain });
    const actualRun = await launch(connectUrl(actualOpened), "actual"); actualRun.page.on("pageerror", (error) => errors.push(error.message));
    await actualRun.page.getByRole("button", { name: "Continue with Coinbase", exact: true }).waitFor({ state: "visible" });
    assert.equal(await actualRun.page.getByRole("button", { name: "Continue with Coinbase", exact: true }).isEnabled(), true);
    assert.equal(await actualRun.page.locator("#status").innerText(), "Use your Coinbase account or passkey in the wallet window. No browser extension is required.");
    assert.equal(fs.existsSync(actualRun.blocked) ? fs.readFileSync(actualRun.blocked, "utf8") : "", "");
    await capture(actualRun.desktop, path.join(out, "actual-sdk-load.png"));
    assert.deepEqual(errors, []);
    await actualRun.desktop.close(); await actual.dispose();

    const syntheticOpened = [], wallet = createBrowserWallet({ getState: () => state, updateState, assets: () => loadBrowserWalletAssets(true), openExternal: async (url) => syntheticOpened.push(url) }); activeWallets.push(wallet);
    await wallet.rpc("connect", { chain });
    const run = await launch(connectUrl(syntheticOpened), "synthetic"); const page = run.page; page.on("pageerror", (error) => errors.push(error.message));
    await page.getByRole("button", { name: "Continue with Coinbase", exact: true }).click();
    await page.getByText("Connected to Desktop.", { exact: false }).waitFor();
    assert.deepEqual((await wallet.verify()).address, address);
    const rejected = wallet.signTypedData({ domain: { name: "Test", chainId: 84532 }, types: { T: [] }, primaryType: "T", message: {} }, chain); rejected.catch(() => {});
    await page.getByRole("region", { name: "Wallet signature request" }).waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.__syntheticSignCalls || 0), 0);
    await page.getByRole("button", { name: "Reject request", exact: true }).click();
    await assert.rejects(rejected, (error) => error.code === 4001);
    const signed = wallet.signTypedData({ domain: { name: "Test", chainId: 84532 }, types: { T: [] }, primaryType: "T", message: {} }, chain);
    signed.catch(() => {});
    await page.getByRole("region", { name: "Wallet signature request" }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Review in wallet", exact: true }).click();
    assert.match(await signed, /^0x[0-9a-f]{130}$/i);
    assert.equal(await page.evaluate(() => window.__syntheticSignCalls || 0), 1);
    await wallet.rpc("disconnect"); assert.equal((await wallet.rpc("status")).connected, false);
    await capture(run.desktop, path.join(out, "synthetic-wallet.png"));
    await run.desktop.close(); await wallet.dispose();
    const restarted = createBrowserWallet({ getState: () => state, updateState, assets: () => loadBrowserWalletAssets(true), openExternal: async () => {} });
    assert.equal((await restarted.rpc("status")).connected, false); await restarted.dispose();
    assert.deepEqual(errors, []);
    assert.ok(coreAtStart.equals(fs.readFileSync(path.join(root, "src", "wallet-browser.cjs"))), "adapter source changed during qualification");
    const crypto = require("node:crypto"); const digest = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
    fs.writeFileSync(path.join(out, "receipt.json"), JSON.stringify({ schema: "agoragentic.wallet-browser-native-smoke.v1", status: "passed", platform: process.platform, chain, syntheticAddress: address, sourceBinding: { source: path.join(root, "src", "wallet-browser.cjs"), sourceSha256: digest(fs.readFileSync(path.join(root, "src", "wallet-browser.cjs"))), clientSha256: digest(client), actualSdkSha256: digest(sdkBytes), sdkPackage: "@base-org/account@2.6.0" }, checks: ["actual-sdk-load-no-wallet-click", "actual-csp-and-sandbox", "synthetic-loopback-connect", "no-auto-sign", "explicit-user-reject-4001", "explicit-review-signature", "disconnect-revokes", "restart-no-authority"], actualProvider: false, realWallet: false, realFunds: false, network: false, errors }, null, 2));
    console.log("Browser-wallet native smoke passed: " + out);
  })().catch((error) => { console.error(redactFailure(error)); process.exitCode = 1; }).finally(async () => { for (const wallet of activeWallets) await wallet.dispose().catch(() => {}); for (const run of activeRuns) await run.desktop.close().catch(() => {}); });
}
