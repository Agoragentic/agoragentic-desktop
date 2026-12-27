"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright-core");

function chromePath() {
  return process.env.DESKTOP_TEST_CHROMIUM || chromium.executablePath();
}

async function pageWithRuntimeApp(t, inferenceStatus, inferenceRpc) {
  const executable = chromePath();
  assert.ok(executable, "Chrome or Edge is required for the rendered UI test");
  const browser = await chromium.launch(process.env.DESKTOP_TEST_CHROMIUM
    ? { headless: true, executablePath: executable }
    : { headless: true, channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent("<main id='root'></main>");
  const source = fs.readFileSync(require.resolve("../ui/desktop-runtimes.js"), "utf8");
  await page.evaluate(async code => {
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    window.mountRuntimes = (await import(url)).mountRuntimes;
    URL.revokeObjectURL(url);
  }, source);
  const calls = [];
  await page.exposeFunction("runtimeRpc", async (action, payload) => {
    calls.push({ action, payload });
    if (action === "inventory") return { mode: "prime", builtins: [], external: [], selectedServer: { reason: "No server selected." } };
    if (action === "shellProjects") return [];
    if (action === "inferenceStatus") return typeof inferenceStatus === "function" ? inferenceStatus() : inferenceStatus;
    return typeof inferenceRpc === "function" ? inferenceRpc(action, payload) : inferenceStatus;
  });
  await page.evaluate(() => { window.modelStateListener = null; window.modelStateUnsubscribed = 0; });
  await page.evaluate(async () => {
    window.runtimeCleanup = await window.mountRuntimes(document.querySelector("#root"), {
      desktopRuntimes: (action, payload) => window.runtimeRpc(action, payload),
      onModelState(listener) {
        window.modelStateListener = listener;
        return () => { window.modelStateUnsubscribed++; window.modelStateListener = null; };
      },
    });
  });
  return { page, calls };
}

test("Inference Manager renders before local servers and uses the bounded RPCs", async t => {
  let state = { mode: "automatic", supported: true, installed: true, enabled: false, model: "Library Mini", game: false };
  const { page, calls } = await pageWithRuntimeApp(t, () => state, (action, payload) => {
    if (action === "inferenceMode") { state = { ...state, mode: payload.mode }; return state; }
    if (action === "compareInference") {
      state = { ...state, enabled: true, comparison: { desktop: { coldMs: 10, medianTotalMs: 4 }, magnitude: { coldMs: 12, medianTotalMs: 3 } } };
      return state;
    }
    return state;
  });
  const headings = await page.locator("h2").allTextContents();
  assert.ok(headings.indexOf("Inference Manager") < headings.indexOf("Local model servers"));
  await page.setViewportSize({ width: 320, height: 900 });
  assert.equal(await page.getByRole("heading", { name: "Inference Manager" }).isVisible(), true);
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await page.getByRole("heading", { name: "Local model servers" }).isVisible(), true);
  await page.getByRole("combobox", { name: "Inference mode" }).selectOption("performance");
  await page.getByText("Compare this library model", { exact: true }).click();
  await page.getByText("Comparison completed using synthetic prompts only.", { exact: true }).waitFor();
  assert.deepEqual(calls.filter(x => x.action).map(x => x.action), ["inventory", "inferenceStatus", "shellProjects", "inferenceMode", "compareInference"]);
  assert.match(await page.getByText(/Last local comparison:/).textContent(), /Desktop 10 ms/);
  assert.match(await page.getByText(/Magnitude: installed/).textContent(), /enabled for automatic selection/);
});

test("setup explains download size and shows launcher details only on the applicable platform", async t => {
  const { page } = await pageWithRuntimeApp(t, { supported: true, windows: false },
    () => ({ supported: true, windows: true, mode: "balanced" }));
  const launcher = page.getByText(/The official launcher/);
  assert.equal(await launcher.isVisible(), false);
  assert.equal(await page.getByText(/183 MB/).isVisible(), true);
  await page.getByRole("combobox", { name: "Inference mode" }).selectOption("balanced");
  await page.getByText(/274 MB/).waitFor();
  assert.equal(await launcher.isVisible(), true);
});

test("Inference Manager keeps optional RPC failure informative and local servers usable", async t => {
  const { page } = await pageWithRuntimeApp(t, () => { throw new Error("Unknown desktop runtime action."); }, () => ({}));
  await page.getByText("Inference Manager is unavailable. You can still use local model servers.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Find local model servers" }).isEnabled(), true);
  assert.equal(await page.getByRole("button", { name: "Download Magnitude from GitHub" }).isEnabled(), false);
});

test("Inference Manager exposes cancel during a pending comparison and ignores the stale result", async t => {
  let state = { mode: "automatic", supported: true, installed: true, enabled: false, model: "Library Mini", game: false };
  let cancelPending;
  const { page, calls } = await pageWithRuntimeApp(t, () => state, (action) => {
    if (action === "compareInference") return new Promise((_resolve, reject) => { cancelPending = () => reject(new Error("comparison cancelled")); });
    if (action === "cancelInferenceTest") {
      cancelPending?.();
      return state;
    }
    return state;
  });
  await page.getByText("Compare this library model", { exact: true }).click();
  await page.getByRole("button", { name: "Cancel inference test" }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Cancel inference test" }).click();
  await page.getByText("Inference test cancelled.", { exact: true }).waitFor();
  assert.equal(calls.filter(x => x.action === "cancelInferenceTest").length, 1);
  assert.equal(await page.getByRole("button", { name: "Compare this library model" }).isEnabled(), true);
});

test("Inference Manager follows live Game Mode transitions and cleans its listener", async t => {
  const state = { mode: "automatic", supported: true, installed: true, enabled: false, model: "Library Mini", game: true };
  const { page } = await pageWithRuntimeApp(t, () => state, () => state);
  const compare = page.getByRole("button", { name: "Compare this library model" });
  assert.equal(await compare.isDisabled(), true, "Game Mode disables managed comparison while active");
  await page.evaluate(() => window.modelStateListener({ gameMode: { active: false } }));
  assert.equal(await compare.isEnabled(), true, "ending Game Mode re-enables comparison from the live event");
  await page.evaluate(() => window.modelStateListener({ gameMode: { active: true } }));
  assert.equal(await compare.isDisabled(), true, "starting Game Mode disables comparison again");
  await page.evaluate(() => { const listener = window.modelStateListener; document.querySelector("#root").remove(); listener?.({ gameMode: { active: false } }); });
  assert.equal(await page.evaluate(() => window.modelStateUnsubscribed), 1, "unmount removes the model-state listener");
});
