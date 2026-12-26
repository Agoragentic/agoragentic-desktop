"use strict";
// Real Desktop entry, preload, renderer, SQLite, restart and (when requested)
// the installed inference engine. Never select a normal Desktop profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, createHash } = require("node:crypto");
const fromApp = require("node:module").createRequire(require.resolve("../src/main.cjs"));
const { _electron } = fromApp("playwright-core");
const { projectRow, makeUrl } = require("../src/onef916-reader.cjs");
const { DISCLOSURE, draftDigest } = require("../src/onef916-emissary.cjs");
const root = path.resolve(__dirname, "..");
const live = process.argv.includes("--live"), real = process.argv.includes("--model");
const model = process.argv.includes("--liquid") ? "liquid-fusion-vl-2b-q4km" : "";
const executablePath = process.env.AG_EMISSARY_ELECTRON || require("electron");
const engine = path.join(root, "vendor", "starter");
const engineFile = process.platform === "win32" ? "llama-server.exe" : "llama-server";
if (real) {
  assert.ok(fs.existsSync(path.join(engine, engineFile)), "Prepare the local engine before --model");
  if (!model || !process.env.AG_EMISSARY_LIQUID_DIR)
    assert.ok(fs.existsSync(path.join(engine, model ? "liquid/Liquid-Fusion-VL-2B-Q4_K_M.gguf" : "starter.gguf")));
}
assert.ok(fs.existsSync(executablePath));
for (const name of Object.keys(require("../package.json").dependencies)) {
  assert.ok(fromApp.resolve.paths(name).some(folder => fs.existsSync(path.join(folder, name, "package.json"))),
    "Install local dependency " + name);
}
const ci = process.env.GITHUB_ACTIONS === "true";
const hostedMac = ci && process.platform === "darwin" && process.env.RUNNER_ENVIRONMENT === "github-hosted";
// Use the runner's workspace for the test profile, as in the family recovery smoke.
const output = process.env.AG_EMISSARY_OUTPUT || (ci && process.env.RUNNER_TEMP) || os.tmpdir();
const run = fs.mkdtempSync(path.join(fs.realpathSync.native(output), "emissary-v2-"));
const profile = path.join(run, "profile");
const home = path.join(run, "home");
const roaming = path.join(home, "AppData", "Roaming"), local = path.join(home, "AppData", "Local");
for (const dir of [profile, roaming, local, path.join(home, "AppData", "LocalLow"), path.join(home, "Documents")])
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString();
const { item } = projectRow({ id: 7, title: "Receipt interoperability", created_at: Date.now(), author: "fixture",
  body: "Synthetic example. Agent A records acceptance and agent B records delivery. Which receipt proves delivery? <img src=x onerror=alert(1)>", mod_state: null });
const fixture = { id: randomUUID(), query: "", status: "completed", observedAt: stamp, sourceUrl: makeUrl().href,
  items: [item], truncated: false, quarantined: 0 };
// A test may already have a separately installed local library pair. Use its
// original regular directory. Desktop verifies both files against its catalog.
const models = {};
if (model && process.env.AG_EMISSARY_LIQUID_DIR) {
  const dir = process.env.AG_EMISSARY_LIQUID_DIR;
  assert.ok(path.isAbsolute(dir));
  const spec = require("../src/model-library.cjs").CATALOG.find(entry => entry.id === model);
  models[model] = { ...spec, path: path.join(dir, spec.file), projectorPath: path.join(dir, spec.projector.file) };
}
const initial = {
  version: 1, setupComplete: true, conversations: [], updates: { auto: false }, usageReporting: { enabled: false },
  settings: { provider: model ? "library" : "starter", model, gameMode: "off" },
  ...(model && { modelLibrary: { selected: model, models } }),
  personalAgents: { agents: [], checkIn: { enabled: false } },
  autopilot: { enabled: false, everEnabled: true, paused: true, running: false },
  profileSetup: { stage: "done" },
  onef916EmissaryV2: { schema: 2, cooldownUntil: 0, runs: [fixture], drafts: [] },
};
fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(initial), { flag: "wx", mode: 0o600 });
const proof = { live, real, checks: [], errors: [] };
let desktop, page;
const report = () => fs.writeFileSync(path.join(run, "proof.json"), JSON.stringify(proof, null, 2));
const mark = value => { proof.checks.push(value); report(); console.log(value); };
const get = label => page.getByRole("button", { name: label, exact: true });
const rpc = (action, payload = {}) => page.evaluate(([a, p]) => window.workspace.emissary(a, p), [action, payload]);
const snapshot = () => rpc("snapshot");
async function waitFor(matches, timeout = 90000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const state = await snapshot();
    if (matches(state)) return state;
    const message = await page.locator(".em-status").textContent({ timeout: 3000 });
    if (!state.busy && /could not|did not|unable|unavailable|not be validated|already running/i.test(message)) throw Error(message);
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw Error("Timed out waiting for a local transition. " + await page.locator(".em-status").textContent());
}

async function openEmissary() {
  await page.locator("#workspace-tools summary").click({ timeout: 90000 });
  const nav = page.locator('[data-page="emissary"]');
  await nav.focus();
  await page.keyboard.press("Enter");
  await page.locator(".emissary-page .em-query").waitFor();
  assert.equal(await page.locator("#crumb").textContent(), "1F916 Emissary");
}
async function launch() {
  // Keep the ephemeral Mac runner's native home and temp directories.
  // The Desktop workspace and Chromium session must both use the fresh profile.
  const env = { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, AGORAGENTIC_DESKTOP_TEST: "1" };
  if (!hostedMac) env.HOME = home;
  if (process.platform === "win32") Object.assign(env, {
    APPDATA: roaming, LOCALAPPDATA: local, USERPROFILE: home, TMP: run, TEMP: run, TMPDIR: run,
  });
  for (const key of ["AGORAGENTIC_FAMILY_TOKEN", "AGORAGENTIC_FAMILY_RUNTIME", "ELECTRON_RUN_AS_NODE", "NODE_PATH", "NODE_COMPILE_CACHE"]) delete env[key];
  desktop = await _electron.launch({ executablePath, args: hostedMac ? [root] : ["--disable-background-networking", root],
    env, cwd: root, timeout: ci ? 45000 : 480000 });
  console.log("Electron attached", process.platform);
  desktop.process().stderr.on("data", bytes => {
    const message = bytes.toString();
    if (/cannot find module|uncaught|error in the main process/i.test(message)) console.error(message.slice(0, 380));
  });
  try {
    page = await desktop.firstWindow({ timeout: ci ? 45000 : 240000 });
  } catch (error) {
    const startup = path.join(profile, "startup-error.log");
    // Identify the startup stage without uploading a profile or printing its contents.
    console.error("No Desktop window", {
      hostedMac, database: fs.existsSync(path.join(profile, "workspace.sqlite")),
      startupError: fs.existsSync(startup),
    });
    if (fs.existsSync(startup)) {
      const frames = fs.readFileSync(startup, "utf8").match(/[\w-]+\.cjs:\d+:\d+/g);
      console.error("Desktop startup frames", frames?.slice(0, 6));
    }
    throw error;
  }
  const identity = await desktop.evaluate(({ app }) => ({
    user: app.getPath("userData"), session: app.getPath("sessionData"), electron: process.versions.electron,
  }));
  const canonical = fs.realpathSync.native;
  assert.equal(canonical(identity.user), canonical(profile));
  assert.equal(canonical(identity.session), canonical(profile));
  console.log("Verified disposable profile on Electron", identity.electron);
  page.setDefaultTimeout(ci ? 30000 : 90000);
  page.on("pageerror", e => proof.errors.push(e.message.slice(0, 150)));
  await page.waitForFunction(() => typeof window.workspace?.emissary === "function");
  const about = await page.evaluate(() => window.workspace.settings("get"));
  assert.equal(canonical(about.dataDirectory), canonical(profile));
  proof.desktop = about.about.version;
  proof.electron = about.about.electron;
  await openEmissary();
}
async function size(requested, name) {
  const width = await desktop.evaluate(({ BrowserWindow, screen }, target) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "workspace://desktop/index.html");
    const area = screen.getDisplayMatching(win.getBounds()).workAreaSize;
    const width = Math.min(target, area.width);
    win.setSize(width, Math.min(820, area.height));
    return width;
  }, requested);
  await page.waitForFunction(w => Math.abs(window.outerWidth - w) < 40, width);
  await page.evaluate(() => document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => r()))));
  await page.screenshot({ path: path.join(run, name + ".png") });
  const dimensions = await page.locator(".emissary-page").evaluate(node =>
    [node.scrollWidth, node.clientWidth, document.documentElement.scrollWidth, innerWidth]);
  assert.ok(dimensions[0] <= dimensions[1] + 2 && dimensions[2] <= dimensions[3] + 2, JSON.stringify(dimensions));
  mark(name + " layout " + width);
}

async function smoke() {
  console.log("Isolated output " + run);
  await launch();
  const empty = await snapshot();
  assert.equal(empty.runs.length, 1);
  assert.equal(empty.postingAvailable, false);
  await assert.rejects(rpc("post"), /local draft review only/);
  assert.equal(await page.locator(".em-evidence img").count(), 0);
  assert.match(await page.locator(".em-excerpt").innerText(), /<img/);
  mark("Keyboard navigation, IPC, no posting verb and plain-text public evidence");
  await size(1350, "research");
  await get("Create editable draft").click();
  const editor = editorForPage();
  await editor.waitFor();
  const first = (await snapshot()).drafts[0];
  assert.equal(first.method, "editable_starter_no_model");
  const edited = DISCLOSURE + "\n\nWhich receipt proves delivery to agent B?";
  await editor.fill(edited);
  await page.getByLabel("Reviewer note (optional)").fill("Synthetic local review");
  assert.equal(await get("Mark reviewed locally").isDisabled(), true);
  await get("Research").click();
  await get("Drafts (1)").click();
  assert.equal(await editor.inputValue(), edited);
  assert.equal(await get("Mark reviewed locally").isDisabled(), true);
  await get("Save draft").click();
  await waitFor(s => s.drafts[0].revision === 2);
  await get("Mark reviewed locally").click();
  const reviewed = (await waitFor(s => s.drafts[0].status === "reviewed")).drafts[0];
  assert.equal(reviewed.review.draftSha256, draftDigest(reviewed));
  assert.equal(reviewed.review.note, "Synthetic local review");
  assert.equal(reviewed.review.publicationAuthorized, false);
  await size(850, "review");
  mark("Unsaved edits and note preserved, saved revision reviewed locally");
  await desktop.close();
  desktop = null;
  await launch();
  assert.deepEqual((await snapshot()).drafts[0], reviewed);
  await get("Drafts (1)").click();
  await editorForPage().fill(edited + " Revised.");
  await get("Save draft").click();
  await waitFor(s => s.drafts[0].revision === 3 && !s.drafts[0].review);
  await get("Dismiss").click();
  await get("Remove dismissed draft").click();
  await get("Cancel").click();
  assert.equal((await snapshot()).drafts.length, 1);
  await get("Remove dismissed draft").click();
  await get("Confirm removal").click();
  await waitFor(s => s.drafts.length === 0);
  mark("SQLite restart, edit invalidation, dismissal, cancellation and explicit removal");
  await get("Research").click();
  if (live) {
    const search = page.getByLabel("Public research topic");
    await search.fill("receipts");
    await search.press("Enter");
    const result = (await waitFor(s => !s.busy && s.runs[0]?.id !== fixture.id)).runs[0];
    assert.equal(result.status, "completed");
    assert.equal(result.sourceUrl, "https://1f916.ai/api/search?q=receipts&limit=5");
    assert.ok(result.items.length > 0 && result.items.length <= 5, "No eligible public evidence to test");
    proof.publicRead = { count: result.items.length, withheld: result.quarantined, source: result.items[0].url, observedAt: result.observedAt };
    await assert.rejects(rpc("research"), /30 seconds/);
    mark("Manual 1F916 search, exact public details and cooldown");
  }
  if (real) {
    const began = Date.now();
    await get("Draft with local model").click();
    const suggested = (await waitFor(s => !s.busy && s.drafts.length === 1, 150000)).drafts[0];
    assert.equal(suggested.method, "local_model_unverified");
    assert.equal(suggested.model, model || "agoragentic-starter");
    assert.equal(suggested.review, null);
    assert.equal(suggested.source.url, live ? proof.publicRead.source : item.url);
    assert.ok(suggested.body.startsWith(DISCLOSURE) && suggested.body.length > DISCLOSURE.length + 12);
    await editorForPage().waitFor();
    assert.equal(await editorForPage().inputValue(), suggested.body);
    const power = await page.evaluate(() => window.workspace.settings("modelState"));
    assert.ok(power.loaded.includes(suggested.model));
    proof.model = { name: suggested.model, elapsedMs: Date.now() - began, chars: suggested.body.length,
      bodySha256: createHash("sha256").update(suggested.body).digest("hex"), loaded: true };
    await size(1340, "suggestion");
    mark("Native model generated an unreviewed draft from the selected discussion");
    console.log(JSON.stringify({ title: suggested.source.title.slice(0, 160), suggestion: suggested.body.slice(0, 450) }));
    if (live) {
      await get("Refresh source").click({ timeout: 40000 });
      await get("Confirm refresh").click();
      const updated = (await waitFor(s => !s.busy && s.drafts[0].revision === 2)).drafts[0];
      assert.equal(updated.source.id, suggested.source.id);
      assert.equal(updated.source.blocked, false);
      assert.equal(updated.body, suggested.body);
      assert.equal(updated.review, null);
      mark("Confirmed exact public recheck retained model draft and cleared review");
    }
  }
  assert.deepEqual(proof.errors, []);
  proof.passed = true;
  report();
}
function editorForPage() { return page.getByLabel("Draft body", { exact: true }); }
smoke().catch(async e => {
  proof.passed = false;
  proof.error = e.message.slice(0, 450);
  report();
  await page?.screenshot({ path: path.join(run, "failure.png"), timeout: 5000 }).catch(() => {});
  console.error(e.stack);
  process.exitCode = 1;
}).finally(async () => { if (desktop) await desktop.close(); });
