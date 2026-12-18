"use strict";

// Manual, read-only verification. Don't count a test run as a download click.
const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");
const { retryDelay } = require("../src/updater.cjs");
const site = "https://agoragentic.com/desktop/";

async function checkLinks(version, links, { request = fetch, sleep = wait, now = Date.now } = {}) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const results = [];
  for (const [platform, suffix] of [["windows", "Windows-Setup.exe"], ["macos", "macos-arm64.dmg"]]) {
    const file = "Agoragentic-Desktop-" + version + "-" + suffix;
    const url = site + "downloads/" + version + "/" + file;
    const asset = "https://github.com/Agoragentic/agoragentic-desktop/releases/download/desktop-v" + version + "/" + file;
    assert.equal(links[platform], url, "Unexpected " + platform + " download link");
    await sleep(20000);
    for (let attempt = 0; ; attempt++) {
      const res = await request(url, {method:"HEAD", redirect:"manual", signal:AbortSignal.timeout(30000)});
      if (res.status === 429) {
        const delay = Math.max(90000, retryDelay(res.headers.get("retry-after"), now()));
        if (attempt >= 2 || delay > 600000) throw Error("Download checks throttled. Retry after " + Math.ceil(delay / 1000) + " seconds.");
        await sleep(delay);
        continue;
      }
      assert.ok([301,302,303,307,308].includes(res.status), platform + " returned HTTP " + res.status);
      assert.equal(res.headers.get("location"), asset);
      results.push({ platform, url, asset, status:res.status });
      break;
    }
  }
  return results;
}

async function verifySite(version) {
  const { chromium } = require("playwright-core");
  const browser = await chromium.launch({channel:"chrome", headless:true, timeout:90000});
  try {
    const page = await browser.newPage();
    const response = await page.goto(site, {waitUntil:"domcontentloaded", timeout:60000});
    assert.equal(response.status(), 200);
    const links = {};
    for (const platform of ["windows", "macos"]) {
      const link = page.locator('[data-platform="' + platform + '"] [data-download-link][href][download]');
      await link.waitFor({ state:"visible", timeout:60000 });
      assert.notEqual(await link.getAttribute("aria-disabled"), "true");
      links[platform] = await link.evaluate(el => el.href);
    }
    return await checkLinks(version, links);
  } finally {
    await browser.close();
  }
}

if (require.main === module) verifySite(require("../package.json").version)
  .then(result => console.log(JSON.stringify(result, null, 2)))
  .catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { checkLinks, verifySite };
