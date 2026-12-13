"use strict";
// Actual application/main/preload qualification. The companion funding smoke
// qualifies pairing with a synthetic peer; this test never contacts a wallet.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const { _electron } = require("playwright-core");
const root = path.resolve(__dirname, "..");
const out = process.env.AG_INSTALLED_WALLET_SMOKE_DIR || fs.mkdtempSync(path.join(root, ".smoke-wallet-installed-"));
if (!path.isAbsolute(out)) throw Error("An absolute isolated evidence directory is required.");
fs.mkdirSync(out, { recursive: true });
const profile = path.join(out, "profile");
if (fs.existsSync(profile)) throw Error("Use a new isolated wallet smoke profile.");
fs.mkdirSync(profile);
// Generic first-run setup has its own native smoke. Start this wallet-settings
// fixture after that boundary, with no wallet state, accounts or model work.
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
  version: 1, setupComplete: true, settings: { provider: "starter", model: "" }, conversations: [],
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false }, usageReporting: { enabled: false },
}));
const executablePath = process.argv[2] ? path.resolve(process.argv[2]) : require("electron");
let desktop;
async function launch() {
  desktop = await _electron.launch({ executablePath, args: process.argv[2] ? [] : [root], timeout: 45000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1" } });
  // Source checkouts can select isolated dependencies via NODE_PATH. Packaged
  // qualification must resolve only the dependencies actually shipped in ASAR.
  await desktop.evaluate(({ app }) => { if (!app.isPackaged) process.getBuiltinModule("module")._initPaths(); });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(20000);
  const settings = await page.evaluate(() => window.workspace.settings("get"));
  assert.equal(settings.setupComplete, true, "Wallet fixture starts after separately qualified generic setup");
  const activateButton = async (locator, label) => {
    await locator.waitFor({ state: "visible" });
    await assert.doesNotReject(async () => locator.isEnabled(), `${label} must be enabled`);
    assert.equal(await locator.isEnabled(), true, `${label} must be enabled`);
    await locator.focus();
    await locator.press("Enter");
  };
  await activateButton(page.getByRole("button", { name: "Settings", exact: true }), "Settings");
  await activateButton(page.getByRole("button", { name: "Wallet & agent funding", exact: true }), "Wallet & agent funding");
  await page.getByRole("button", { name: "Other wallets · QR", exact: true }).waitFor({ state: "visible" });
  return page;
}
(async () => {
  const errors = [];
  let page = await launch(); page.on("pageerror", e => errors.push(e.message));
  const first = await page.evaluate(() => window.workspace.walletFunding("snapshot"));
  assert.equal(first.wallet.connected, false);
  assert.equal(first.wallet.usingDefaultProjectId, true);
  assert.ok(first.wallet.hasProjectId);
  // Exercise the actual main/preload route and durable configuration without
  // opening a relay session or granting an agent spending authority.
  const advanced = page.locator("summary").filter({ hasText: "Advanced: use another WalletConnect project" });
  await advanced.waitFor({ state: "visible" });
  await advanced.focus();
  await advanced.press("Enter");
  await page.getByLabel("WalletConnect project ID override", { exact: true }).fill("0123456789abcdef0123456789abcdef");
  const saveOverride = page.getByRole("button", { name: "Save override", exact: true });
  await saveOverride.waitFor({ state: "visible" });
  assert.equal(await saveOverride.isEnabled(), true, "Save override must be enabled");
  await saveOverride.focus();
  await saveOverride.press("Enter");
  await page.getByText(/A custom WalletConnect project is configured/).waitFor();
  await desktop.close(); desktop = null;
  page = await launch(); page.on("pageerror", e => errors.push(e.message));
  const restored = await page.evaluate(() => window.workspace.walletFunding("snapshot"));
  assert.equal(restored.wallet.usingDefaultProjectId, false);
  assert.equal(restored.wallet.connected, false);
  const restoredAdvanced = page.locator("summary").filter({ hasText: "Advanced: use another WalletConnect project" });
  await restoredAdvanced.waitFor({ state: "visible" });
  await restoredAdvanced.focus();
  await restoredAdvanced.press("Enter");
  const resetDefault = page.getByRole("button", { name: "Use Agoragentic default", exact: true });
  await resetDefault.waitFor({ state: "visible" });
  assert.equal(await resetDefault.isEnabled(), true, "Use Agoragentic default must be enabled");
  await resetDefault.focus();
  await resetDefault.press("Enter");
  await page.getByText(/WalletConnect is ready to use/).waitFor();
  assert.equal((await page.evaluate(() => window.workspace.walletFunding("snapshot"))).wallet.usingDefaultProjectId, true);
  // Exercise the actual Settings -> preload -> facade -> browser asset route.
  // Intercept only the external browser launch; never invoke the wallet provider.
  await desktop.evaluate(({ shell }) => {
    global.__walletSmokeOpen = null;
    global.__walletSmokeOriginalOpen = shell.openExternal;
    shell.openExternal = async url => { global.__walletSmokeOpen = url; };
  });
  await page.getByLabel("Coinbase wallet network", { exact: true }).selectOption("eip155:84532");
  await page.getByRole("button", { name: "Coinbase / Base account", exact: true }).click();
  await page.getByText(/Continue in your browser with Coinbase/).waitFor();
  assert.equal(await page.getByLabel("Coinbase wallet network", { exact: true }).inputValue(), "eip155:84532", "Pending connection must display the selected test network");
  const browserRoute = await desktop.evaluate(async () => {
    for (let i = 0; i < 200 && !global.__walletSmokeOpen; i++) await new Promise(resolve => setTimeout(resolve, 50));
    if (!global.__walletSmokeOpen) throw Error("Browser wallet launch did not complete");
    const url = new URL(global.__walletSmokeOpen);
    if (url.hostname !== "127.0.0.1" || url.protocol !== "http:") throw Error("Expected isolated loopback wallet route");
    const page = await fetch(url.origin + url.pathname, { redirect: "error" });
    const sdk = await fetch(url.origin + "/browser-wallet/sdk.js", { redirect: "error" });
    return { page: page.status, sdk: sdk.status, size: (await sdk.arrayBuffer()).byteLength, chain: new URLSearchParams(url.hash.slice(1)).get("chain") };
  });
  assert.equal(browserRoute.page, 200); assert.equal(browserRoute.sdk, 200);
  assert.ok(browserRoute.size > 100000, "packaged Coinbase SDK must be served");
  assert.equal(browserRoute.chain, "eip155:84532", "Browser request must use the displayed network");
  assert.equal((await page.evaluate(() => window.workspace.walletFunding("snapshot"))).wallet.connected, false);
  await page.getByRole("button", { name: "Cancel connection", exact: true }).click();
  await page.getByRole("button", { name: "Cancel connection", exact: true }).waitFor({ state: "hidden" });
  const canceled = await page.evaluate(() => window.workspace.walletFunding("snapshot"));
  assert.equal(canceled.wallet.pairing, false); assert.equal(canceled.wallet.connected, false);
  assert.equal(await page.getByRole("button", { name: "Coinbase / Base account", exact: true }).isEnabled(), true);
  assert.equal(await page.getByLabel("Coinbase wallet network", { exact: true }).inputValue(), "eip155:84532", "Cancel must keep the selected network for retry");
  // Complete only this isolated loopback handshake with a manufactured public
  // address. No Coinbase SDK method, signature, balance lookup or RPC is called.
  // The production main/preload event must update the already-mounted panel.
  await desktop.evaluate(() => { global.__walletSmokeOpen = null; });
  await page.getByRole("button", { name: "Coinbase / Base account", exact: true }).click();
  await page.getByText(/Continue in your browser with Coinbase/).waitFor();
  const syntheticPairing = await desktop.evaluate(async () => {
    for (let i = 0; i < 200 && !global.__walletSmokeOpen; i++) await new Promise(resolve => setTimeout(resolve, 50));
    if (!global.__walletSmokeOpen) throw Error("Synthetic browser wallet launch did not complete");
    const url = new URL(global.__walletSmokeOpen);
    const params = new URLSearchParams(url.hash.slice(1));
    const response = await fetch(url.origin + "/browser-wallet/connect", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: url.origin, Authorization: "Bearer " + params.get("token") },
      body: JSON.stringify({ address: "0x" + "8".repeat(40), chain: "eip155:84532" }),
    });
    return { status: response.status };
  });
  assert.equal(syntheticPairing.status, 200);
  await page.getByRole("button", { name: "Disconnect", exact: true }).waitFor();
  await page.getByText("Browser wallet · 0x8888…8888", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.getByRole("button", { name: "Other wallets · QR", exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.workspace.walletFunding("snapshot"))).wallet.connected, false);
  // Real Chromium DOM removal must release the subscription, including when a
  // dynamic import resolves after its Settings section has already gone away.
  const lifecycle = await page.evaluate(async () => {
    const { mountWallet } = await import("./wallet.js");
    const host = document.createElement("div"); document.body.append(host);
    const callbacks = new Set(); let release;
    const funding = { wallet: { connected: false, usingDefaultProjectId: true }, agents: [] };
    const payment = { payments: [], reservations: [], spentThisMonth: 0, limits: { perPaymentUsd: 0, monthlyUsd: 0 } };
    const api = { onWallet: fn => { callbacks.add(fn); return () => callbacks.delete(fn); }, walletFunding: async () => funding, payments: async () => payment };
    await mountWallet(host, api);
    api.walletFunding = () => new Promise(resolve => { release = resolve; });
    for (const fn of callbacks) fn();
    host.remove(); await new Promise(resolve => requestAnimationFrame(resolve));
    const afterRemoval = callbacks.size;
    host.replaceChildren(); release(funding); await new Promise(resolve => requestAnimationFrame(resolve));
    const lateChildren = host.childElementCount;
    const detached = document.createElement("div");
    await mountWallet(detached, api);
    return { afterRemoval, lateChildren, afterDetachedMount: callbacks.size };
  });
  assert.deepEqual(lifecycle, { afterRemoval: 0, lateChildren: 0, afterDetachedMount: 0 });
  await desktop.evaluate(({ shell }) => { shell.openExternal = global.__walletSmokeOriginalOpen; delete global.__walletSmokeOriginalOpen; delete global.__walletSmokeOpen; });
  await page.screenshot({ path: path.join(out, "wallet-onboarding.png") });
  assert.deepEqual(errors, []);
  const runtime = await desktop.evaluate(({ app, safeStorage }) => ({ version: app.getVersion(), packaged: app.isPackaged, encryptionAvailable: safeStorage.isEncryptionAvailable() }));
  assert.equal(runtime.encryptionAvailable, true);
  if (process.argv[2]) assert.equal(runtime.packaged, true);
  fs.writeFileSync(path.join(out, "receipt.json"), JSON.stringify({ schema: "agoragentic.wallet-installed-smoke.v1", status: "passed", platform: process.platform, ...runtime,
    checks: ["actual-main-preload", "default-project", "settings-ui", "override-restart", "reset-default", "browser-launch-route", "pending-network-label", "bridge-network-match", "cancel-network-retained", "pinned-sdk-served", "browser-cancel", "synthetic-connect-event-updates-open-panel", "disconnect-updates-open-panel", "real-DOM-detach-releases-listener", "detached-mount-does-not-subscribe", "OS-encryption-available"], walletRelay: false, realWallet: false, realFunds: false, errors }, null, 2));
  console.log("Installed wallet onboarding passed: " + out);
})().catch(async e => {
  console.error(e.stack || e.message); process.exitCode = 1;
  try {
    const page = await desktop.firstWindow();
    fs.writeFileSync(path.join(out, "failure.txt"), await page.locator("body").innerText());
    await page.screenshot({ path: path.join(out, "failure.png"), animations: "disabled", timeout: 5000 });
  } catch {}
}).finally(async () => { await desktop?.close().catch(() => {}); });
