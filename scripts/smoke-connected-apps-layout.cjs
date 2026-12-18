"use strict";
// Offline renderer check. Run with Node and installed Chrome (or set DESKTOP_TEST_CHROMIUM).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

const ui = path.resolve(__dirname, "../ui");
const origin = "https://desktop.invalid";
const styles = fs.readFileSync(path.join(ui, "index.html"), "utf8").match(/<link rel="stylesheet"[^>]+>/g);
const providers = [
  ["gmail", "Gmail"], ["googlecalendar", "Google Calendar"], ["outlook", "Outlook"],
  ["calendly", "Calendly"], ["microsoft_teams", "Microsoft Teams"], ["slack", "Slack"],
  ["notion", "Notion"], ["github", "GitHub"], ["googledrive", "Google Drive"],
  ["onedrive", "OneDrive"], ["figma", "Figma"], ["fal_ai", "fal.ai"],
].map(([id, label]) => ({ id, label, description: "Search and review selected workspace records" }));

async function check() {
  const browser = await chromium.launch(process.env.DESKTOP_TEST_CHROMIUM
    ? { executablePath: process.env.DESKTOP_TEST_CHROMIUM } : { channel: "chrome" });
  try {
    const page = await browser.newPage({ reducedMotion: "reduce", serviceWorkers: "block" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/") return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html data-theme="light"><head><meta charset="utf-8">' +
          styles.join("") + '</head><body><main class="page"></main></body></html>',
      });
      const name = path.resolve(ui, "." + decodeURIComponent(url.pathname));
      if (!name.startsWith(ui + path.sep) || !/\.(css|js|mjs|woff2)$/.test(name) || !fs.existsSync(name))
        return route.abort();
      return route.fulfill({ path: name });
    });
    await page.goto(origin);
    await page.evaluate(async providers => {
      const { openAppPicker } = await import("./welcome.js");
      const { mountConnectedApps } = await import("./connected-apps.js");
      window.actions = [];
      window.notices = [];
      let failCancel = true;
      const app = {
        notify: message => window.notices.push(message),
        managed: async (action, input) => {
          if (action === "cancel" && failCancel) {
            failCancel = false;
            throw new Error("Synthetic cancel failure");
          }
          if (action !== "snapshot") window.actions.push([action, input.provider]);
          return { configured: true, providers };
        },
        accounts: async (action, { provider }) => {
          if (action !== "status") window.actions.push([action, provider]);
          return { configured: true, connected: provider === "github" || provider === "notion" };
        },
      };
      providers.find(p => p.id === "outlook").status = "pending";
      window.openPicker = () => openAppPicker(app);
      window.openCatalog = () => mountConnectedApps(document.querySelector("main"), app).then(() => {});
      window.openPicker();
    }, providers);
    await page.locator(".managed-provider-card").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    async function layout(width, theme, picker, height = 710) {
      await page.setViewportSize({ width, height });
      const metrics = await page.evaluate(({ theme, picker }) => {
        document.documentElement.dataset.theme = theme;
        const panel = document.querySelector(picker ? "dialog" : "main");
        const cards = [...panel.querySelectorAll(".managed-provider-card")];
        const overflow = selector => [...panel.querySelectorAll(selector)].filter(el =>
          el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className);
        return {
          count: cards.length, horizontal: panel.scrollWidth - panel.clientWidth,
          overflow: overflow(".managed-provider-card, .app-info, .app-actions, .app-actions button, .managed-provider-top, .app-catalog-toolbar"),
          tallestName: Math.max(...cards.map(c => c.querySelector(".app-info h3").offsetHeight)),
          narrowestInfo: Math.min(...cards.map(c => c.querySelector(".app-info").clientWidth)),
          hiddenActions: cards.filter(c => {
            const box = c.getBoundingClientRect();
            const button = c.querySelector(".app-actions button").getBoundingClientRect();
            return button.width < 24 || button.height < 24 || button.left < box.left || button.right > box.right || button.bottom > box.bottom;
          }).length,
        };
      }, { theme, picker });
      console.log({ width, theme, picker, ...metrics });
      if (process.env.DESKTOP_LAYOUT_OUTPUT) {
        const shot = path.join(process.env.DESKTOP_LAYOUT_OUTPUT, (picker ? "picker" : "page") + "-" + theme + "-" + width + ".png");
        await page.screenshot({ path: shot });
      }
      assert.equal(metrics.count, providers.length);
      assert.ok(metrics.horizontal <= 1 && !metrics.hiddenActions);
      assert.deepEqual(metrics.overflow, []);
      assert.ok(metrics.tallestName <= 54 && metrics.narrowestInfo >= 110, "Names must fit in two lines");
    }
    // Effective CSS viewports for 1280x720 at 150% and 200% browser zoom.
    await layout(853, "light", true, 480);
    await layout(640, "light", true, 360);
    for (const width of [1280, 900, 640, 410, 340]) await layout(width, width === 640 ? "dark" : "light", true);
    const category = page.getByRole("combobox", { name: "App categories" });
    const first = page.locator(".app-connect").first();
    await first.scrollIntoViewIfNeeded();
    assert.ok(await first.evaluate(button => {
      const b = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    }), "the footer must not obstruct a connector action");
    await category.selectOption("mail");
    assert.equal(await page.locator(".managed-provider-card").count(), 4);
    await category.selectOption("all");
    const search = page.getByRole("searchbox");
    await search.fill("calendar");
    assert.equal(await page.locator(".managed-provider-card").count(), 1);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await search.fill("");
    const cancel = page.getByRole("button", { name: "Cancel", exact: true });
    await cancel.click();
    assert.ok(await cancel.isEnabled() && await page.evaluate(() => window.notices.includes("Synthetic cancel failure")));
    await cancel.click();
    await page.getByRole("switch").check();
    const manage = name => page.getByRole("button", { name: "Manage " + name });
    assert.equal(await manage("GitHub").getAttribute("aria-haspopup"), "dialog");
    await manage("GitHub").click();
    assert.ok(await page.getByRole("dialog", { name: "Manage GitHub" }).isVisible());
    await manage("Notion").click();
    assert.equal(await manage("GitHub").getAttribute("aria-expanded"), "false");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("dialog[open]").count(), 1);
    assert.equal(await manage("Notion").getAttribute("aria-expanded"), "false");
    assert.deepEqual(await page.evaluate(() => window.actions), [["connect", "google"], ["cancel", "outlook"]]);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.locator("dialog").waitFor({ state: "detached" });
    await page.evaluate(() => window.openCatalog());
    for (const width of [1280, 710, 380]) await layout(width, width === 710 ? "light" : "dark", false);
    // Dialog closed while its first status read is still in flight.
    await page.evaluate(() => { window.openPicker(); document.querySelector("dialog").close(); });
    await page.locator("dialog").waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
