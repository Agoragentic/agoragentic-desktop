"use strict";
// Exercise the actual Lab renderer and evaluator without launching Desktop or a model.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");
const { createLab } = require("../src/lab.cjs");

async function smoke(browser, width) {
  const ui = path.resolve(__dirname, "../ui");
  const origin = "https://desktop.invalid";
  const context = await browser.newContext({
    viewport: { width, height: 820 }, serviceWorkers: "block", reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const styles = fs.readFileSync(path.join(ui, "index.html"), "utf8").match(/<link rel="stylesheet"[^>]+>/g);
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html data-theme="light"><head><meta charset="utf-8">' +
        styles.join("") + '</head><body><main class="page"></main></body></html>',
    });
    const file = path.resolve(ui, "." + url.pathname);
    if (!file.startsWith(ui + path.sep) || !/\.(css|js|woff2)$/.test(file) || !fs.existsSync(file))
      return route.abort();
    return route.fulfill({ path: file });
  });
  let state = {};
  const instruction = "Return only the assigned owner or unknown.";
  const answers = ["miss", instruction, "Sam", "Rae", "Jo", "unknown", width < 600 ? "Pax" : "unknown"];
  const lab = createLab({
    getState: () => structuredClone(state),
    updateState(fn) {
      const next = structuredClone(state);
      const result = fn(next);
      state = next;
      return result;
    },
    getRunner: async () => ({ model: "fixture", complete: async () => answers.shift() }),
  });
  await page.exposeFunction("lab", (action, input) => lab.rpc(action, input));
  await page.goto(origin);
  await page.evaluate(async () => {
    const { mountLab } = await import("./workbench.js");
    await mountLab(document.querySelector("main"), {
      lab: window.lab, notify(message) { throw Error(message); },
    });
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const use = button("Use improved instruction in local chats");
  await button("Add held-out example").press("Enter");
  assert.equal(await page.getByLabel("Held-out request").count(), 2);
  await button("Remove example").press("Enter");
  await button("Run local evaluation").press("Enter");
  await page.getByText(/Protected revision/).waitFor();
  assert.equal(answers.length, 0);
  assert.equal(state.lab.active, null);
  const overflow = await page.locator("main").evaluate(node => node.scrollWidth - node.clientWidth);
  assert.ok(overflow <= 1, "Horizontal overflow at " + width);
  if (width < 600) {
    assert.equal(await use.count(), 0);
    await page.getByText("Protected example 1 failed.", { exact: true }).waitFor();
  } else {
    await use.press("Enter");
    const rollback = button("Roll back guidance");
    await rollback.waitFor();
    assert.equal(state.lab.active.instruction, instruction);
    assert.equal(await page.getByLabel("Current instruction").inputValue(), instruction);
    assert.equal(await use.count(), 0);
    await rollback.press("Enter");
    await rollback.waitFor({ state: "detached" });
    assert.equal(state.lab.active, null);
    assert.equal(await use.count(), 0);
  }
  assert.deepEqual(errors, []);
  await context.close();
  console.log("Lab review controls passed at " + width + "px");
}

async function main() {
  const browser = await chromium.launch(process.env.DESKTOP_TEST_CHROMIUM
    ? { executablePath: process.env.DESKTOP_TEST_CHROMIUM } : { channel: "chrome" });
  try {
    for (const width of [420, 1280]) await smoke(browser, width);
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
