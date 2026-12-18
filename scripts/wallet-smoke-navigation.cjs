"use strict";
const assert = require("node:assert/strict");

async function openWalletSettings(desktop, page) {
  // A DOM button can be visible before its Electron window is ready for input.
  // Target this launch's own window, including after the override restart.
  const handle = await desktop.browserWindow(page);
  await handle.evaluate(win => {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  await page.bringToFront();
  await page.waitForFunction(() => !document.hidden && document.readyState === "complete" && !!window.workspace,
    null, { polling: 100 });
  const settings = await page.evaluate(() => window.workspace.settings("get"));
  assert.equal(settings.setupComplete, true, "Wallet fixture starts after separately qualified generic setup");

  // Let Playwright check stability and hit testing before sending real input.
  for (const name of ["Settings", "Wallet & agent funding"]) {
    const button = page.getByRole("button", { name, exact: true });
    await button.waitFor({ state: "visible" });
    assert.equal(await button.isEnabled(), true, `${name} must be enabled`);
    await button.click();
  }
  await page.getByRole("button", { name: "Other wallets · QR", exact: true }).waitFor({ state: "visible" });
}

module.exports = { openWalletSettings };
