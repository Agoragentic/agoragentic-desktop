"use strict";
// Real renderer/main/preload pagination; synthetic history, no model/provider calls.
const { _electron } = require("playwright-core");
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const root = path.resolve(__dirname, ".."), output = process.env.AG_HISTORY_SMOKE_DIR;
if (!output || !path.isAbsolute(output) || fs.existsSync(output)) throw Error("Set AG_HISTORY_SMOKE_DIR to a new absolute directory.");
fs.mkdirSync(output, { recursive: true });
const profile = path.join(output, "profile"); fs.mkdirSync(profile);
const makeChat = total => ({ id: "history-" + total, title: "History " + total, updated: "2026-12-04T12:00:00.000Z",
  messages: Array.from({ length: total }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `History ${total} message ${i}`, created: new Date(1796385600000 + i * 1000).toISOString() })) });
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({ version: 1, setupComplete: true,
  settings: { provider: "starter", model: "" }, conversations: [makeChat(205), makeChat(101)],
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false } }));
let desktop, page;
const report = { ok: false, checks: [], errors: [] };
async function metrics(label) {
  return page.locator(".thread").evaluate((thread, label) => {
    const node = [...thread.querySelectorAll("p")].find(node => node.textContent === label);
    return { top: thread.scrollTop, height: thread.scrollHeight, client: thread.clientHeight,
      offset: node ? node.getBoundingClientRect().top - thread.getBoundingClientRect().top : null };
  }, label);
}
async function loaded() { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
(async () => {
  try {
    desktop = await _electron.launch({ executablePath: process.argv[2] || require("electron"), args: process.argv[2] ? [] : [root],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1" }, timeout: 45000 });
    page = await desktop.firstWindow(); page.setDefaultTimeout(20000); page.on("pageerror", e => report.errors.push(e.message));
    report.version = await desktop.evaluate(({ app }) => app.getVersion());
    // Packaging runs several native windows in sequence. Activate only this
    // disposable test window before measuring real pointer/scroll behavior.
    report.window = await desktop.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(window => !window.isDestroyed());
      const before = { visible:window.isVisible(), minimized:window.isMinimized(), bounds:window.getBounds() };
      if (window.isMinimized()) window.restore();
      window.show(); window.focus();
      return before;
    });
    await page.bringToFront();
    for (const total of [205, 101]) {
      await page.getByRole("button", { name: "History " + total, exact: true }).click();
      await page.getByRole("log", { name: "Conversation timeline" }).getByText(`History ${total} message ${total - 1}`, { exact: true }).waitFor();
      await loaded();
      const initial = await metrics(); assert.ok(initial.height - initial.client - initial.top < 3, "Ordinary navigation opens the latest message");
      let window = 100;
      while (window < total) {
        await page.locator(".thread").evaluate(thread => { thread.scrollTop = 0; });
        const label = `History ${total} message ${Math.max(0, total - window)}`;
        const before = await metrics(label); assert.notEqual(before.offset, null);
        await page.getByRole("button", { name: "Load earlier messages", exact: true }).click();
        window += 100;
        await page.getByRole("log", { name: "Conversation timeline" }).getByText(`History ${total} message ${Math.max(0, total - window)}`, { exact: true }).waitFor();
        await loaded();
        const after = await metrics(label);
        assert.ok(Math.abs(after.offset - before.offset) < 4, JSON.stringify({ total, window, before, after }));
        assert.ok(after.height - after.client - after.top > 100, "Loading earlier history must not jump to latest");
      }
      assert.equal(await page.getByRole("button", { name: "Load earlier messages", exact: true }).count(), 0);
      report.checks.push(`History ${total}: replacement thread retains anchor across earlier pages; normal open starts at latest`);
    }
    await page.screenshot({ path: path.join(output, "earlier-history.png"), animations: "disabled" });
    assert.deepEqual(report.errors, []); report.ok = true;
  } catch (error) {
    report.error = String(error.stack || error);
    report.windowFailure = await desktop?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => ({ visible:window.isVisible(), minimized:window.isMinimized(), bounds:window.getBounds() }))).catch(e => ({ error:e.message }));
    report.rendererFailure = await page?.evaluate(() => ({ visibility:document.visibilityState, viewport:[innerWidth,innerHeight], row:[...document.querySelectorAll(".history-row")].slice(0,2).map(node => ({ label:node.getAttribute("aria-label"), rect:node.getBoundingClientRect().toJSON(), display:getComputedStyle(node).display, visibility:getComputedStyle(node).visibility })), listToggle:document.querySelector("#list-toggle")?.outerHTML })).catch(e => ({ error:e.message }));
    await page?.screenshot({ path:path.join(output,"failure.png"), animations:"disabled", timeout:5000 }).catch(e => { report.screenshotError=e.message; });
    throw error;
  }
  finally { await desktop?.close().catch(() => {}); fs.writeFileSync(path.join(output, "receipt.json"), JSON.stringify(report, null, 2)); }
  console.log(JSON.stringify({ ok: true, output }));
})().catch(error => { console.error(error); process.exitCode = 1; });
